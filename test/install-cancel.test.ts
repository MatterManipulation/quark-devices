// Hold native boundaries over a real zip and real files. Cancellation must
// settle those operations before it releases their streams or staging folder.
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import * as disk from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { afterEach, vi } from "vitest";
import yauzl from "yauzl";
import { listAvds, writeAvd } from "../src/toolchain/avd.js";
import { offered } from "../src/toolchain/host.js";
import { install } from "../src/toolchain/install.js";
import type { Archive } from "../src/toolchain/pins.js";
import { zip } from "./zip.js";

const waiting = <A>() => {
  let resolve!: (value: A | PromiseLike<A>) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<A>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

vi.mock("node:fs/promises", { spy: true });
afterEach(() => vi.restoreAllMocks());
const nativeDisk = await vi.importActual<typeof disk>("node:fs/promises");

// yauzl's real reader owns the file descriptor; its close event means its last
// reference was released, including a stream never given to pipeline.
type OpenZip = yauzl.ZipFile & { reader: yauzl.RandomAccessReader };

const fixture = Effect.gen(function* () {
  const folder = yield* Effect.acquireRelease(
    Effect.promise(() => disk.mkdtemp(join(tmpdir(), "devices-install-cancel-"))),
    (path) => Effect.promise(() => disk.rm(path, { recursive: true, force: true })),
  );
  const bytes = zip([{ name: "platform-tools/adb", data: "the whole program" }]);
  vi.spyOn(globalThis, "fetch").mockImplementation(() =>
    Promise.resolve(new Response(new Uint8Array(bytes))),
  );
  const archive: Archive = {
    kind: "tools",
    url: "https://example.invalid/tools.zip",
    size: bytes.length,
    unpacked: bytes.length * 2,
    sha1: createHash("sha1").update(bytes).digest("hex"),
    license: "android-sdk-license",
    into: "platform-tools",
  };
  const sdk = join(folder, "sdk");
  // Make the cleanup boundary synchronous so the held operation can be released
  // strictly after an early cleanup, without a timer or a filesystem race.
  const remove = nativeDisk.rm;
  vi.spyOn(disk, "rm").mockImplementation((path, options) => {
    if (path === join(sdk, ".staging")) {
      rmSync(path, options);
      return Promise.resolve();
    }
    return remove(path, options);
  });
  return { sdk, archive };
});

const interrupted = (exit: Exit.Exit<unknown, unknown>) =>
  expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);

it.effect("a zip read's late error stays handled while installation is cancelled", () =>
  Effect.gen(function* () {
    const { sdk, archive } = yield* fixture;
    const reading = waiting<() => void>();
    const closed = waiting<void>();
    const readEntry = yauzl.ZipFile.prototype.readEntry;
    vi.spyOn(yauzl.ZipFile.prototype, "readEntry").mockImplementationOnce(function (
      this: yauzl.ZipFile,
    ) {
      const zip = this as OpenZip;
      zip.once("close", closed.resolve);
      vi.spyOn(zip.reader, "read").mockImplementationOnce(
        (_buffer, _offset, _length, _position, done) => {
          let delivered = false;
          reading.resolve(() => {
            if (delivered) return;
            delivered = true;
            done(Object.assign(new Error("entry read failed"), { code: "EIO" }));
          });
        },
      );
      readEntry.call(this);
    });
    const running = yield* install<never, never>(sdk, [archive], {}).pipe(Effect.forkScoped);
    const finishRead = yield* Effect.promise(() => reading.promise);
    try {
      yield* Fiber.interrupt(running).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      expect(finishRead).not.toThrow();
      interrupted(yield* Fiber.await(running));
      yield* Effect.promise(() => closed.promise);
      expect(existsSync(join(sdk, ".staging"))).toBe(false);
    } finally {
      finishRead();
      yield* Fiber.interrupt(running);
    }
  }),
);

it.effect("cancelling a pending zip stream acquisition closes its stream and archive", () =>
  Effect.gen(function* () {
    const { sdk, archive } = yield* fixture;
    const opening = waiting<{ stream: Readable; deliver: () => void }>();
    const closed = waiting<void>();
    const open = yauzl.ZipFile.prototype.openReadStream;
    vi.spyOn(yauzl.ZipFile.prototype, "openReadStream").mockImplementationOnce(function (
      this: yauzl.ZipFile,
      entry,
      callback,
    ) {
      this.once("close", closed.resolve);
      open.call(this, entry, (error, stream) => {
        let delivered = false;
        opening.resolve({
          stream,
          deliver: () => {
            if (delivered) return;
            delivered = true;
            callback(error, stream);
          },
        });
      });
    });
    const running = yield* install<never, never>(sdk, [archive], {}).pipe(Effect.forkScoped);
    const held = yield* Effect.promise(() => opening.promise);
    try {
      yield* Fiber.interrupt(running).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      held.deliver();
      interrupted(yield* Fiber.await(running));
      expect(held.stream.destroyed).toBe(true);
      yield* Effect.promise(() => closed.promise);
      expect(existsSync(join(sdk, ".staging"))).toBe(false);
    } finally {
      held.deliver();
      held.stream.destroy();
      yield* Fiber.interrupt(running);
      yield* Effect.promise(() => closed.promise);
    }
  }),
);

it.effect("cancellation waits for unpack's started mkdir before removing staging", () =>
  Effect.gen(function* () {
    const { sdk, archive } = yield* fixture;
    const creating = waiting<() => Promise<unknown>>();
    const mkdir = nativeDisk.mkdir;
    const unpacked = join(sdk, ".staging", "unpacked", "platform-tools");
    vi.spyOn(disk, "mkdir").mockImplementation((path, options) => {
      if (path !== unpacked) return mkdir(path, options);
      const result = waiting<string | undefined>();
      let finished: Promise<unknown> | undefined;
      creating.resolve(
        () => (finished ??= mkdir(path, options).then(result.resolve, result.reject)),
      );
      return result.promise;
    });
    const running = yield* install<never, never>(sdk, [archive], {}).pipe(Effect.forkScoped);
    const finishMkdir = yield* Effect.promise(() => creating.promise);
    try {
      yield* Fiber.interrupt(running).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      yield* Effect.promise(finishMkdir);
      interrupted(yield* Fiber.await(running));
      expect(existsSync(join(sdk, ".staging"))).toBe(false);
      expect(existsSync(join(sdk, "platform-tools"))).toBe(false);
    } finally {
      yield* Effect.promise(finishMkdir);
      yield* Fiber.interrupt(running);
    }
  }),
);

it.effect(
  "a started profile write finishes its config and publishes its pointer before cancellation ends",
  () =>
    Effect.gen(function* () {
      const { sdk } = yield* fixture;
      const avds = join(sdk, "avd");
      yield* Effect.promise(() => disk.mkdir(avds, { recursive: true }));
      const image = offered({ os: "macos", arch: "arm64" }).emulator?.image;
      if (!image) return yield* Effect.die("Missing fixture image");
      const writing = waiting<() => Promise<void>>();
      const config = join(avds, "Phone.avd", "config.ini");
      vi.spyOn(disk, "writeFile").mockImplementation((...args) => {
        if (args[0] !== config) return nativeDisk.writeFile(...args);
        const result = waiting<void>();
        let finished: Promise<void> | undefined;
        writing.resolve(
          () => (finished ??= nativeDisk.writeFile(...args).then(result.resolve, result.reject)),
        );
        return result.promise;
      });
      const running = yield* writeAvd(avds, { name: "Phone", displayName: "My phone", image }).pipe(
        Effect.forkScoped,
      );
      const finishWrite = yield* Effect.promise(() => writing.promise);
      try {
        yield* Fiber.interrupt(running).pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        yield* Effect.promise(finishWrite);
        interrupted(yield* Fiber.await(running));
        expect(yield* listAvds(avds)).toEqual([{ name: "Phone", displayName: "My phone" }]);
        expect(yield* Effect.promise(() => disk.readFile(config, "utf8"))).toContain(
          "abi.type=arm64-v8a\n",
        );
      } finally {
        yield* Effect.promise(finishWrite);
        yield* Fiber.interrupt(running);
      }
    }),
);
