// A swap of real temporary SDK folders: a held rename, a failed publish,
// and a failed restore must never let staging cleanup delete the old copy.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as disk from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { afterEach, vi } from "vitest";
import { install } from "../src/toolchain/install.js";
import type { Archive } from "../src/toolchain/pins.js";
import { zip } from "./zip.js";

vi.mock("node:fs/promises", { spy: true });
afterEach(() => vi.restoreAllMocks());
const native = await vi.importActual<typeof disk>("node:fs/promises");

const fixture = Effect.gen(function* () {
  const sdk = yield* Effect.acquireRelease(
    Effect.promise(() => disk.mkdtemp(join(tmpdir(), "devices-swap-"))),
    (path) => Effect.promise(() => disk.rm(path, { recursive: true, force: true })),
  );
  const into = join(sdk, "platform-tools");
  const before = join(sdk, ".staging", "before");
  const unpacked = join(sdk, ".staging", "unpacked", "platform-tools");
  yield* Effect.promise(() => disk.mkdir(into));
  yield* Effect.promise(() => disk.writeFile(join(into, "adb"), "working adb"));
  yield* Effect.promise(() => disk.writeFile(join(into, "version"), "old"));
  const bytes = zip([
    { name: "platform-tools/adb", data: "working adb" },
    { name: "platform-tools/version", data: "new" },
  ]);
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
  return { sdk, into, before, unpacked, archive };
});
const read = (path: string) => Effect.promise(() => disk.readFile(path, "utf8"));

it.effect("Cancel during the first swap rename leaves a working installation", () =>
  Effect.gen(function* () {
    const { sdk, into, before, archive } = yield* fixture;
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = () => {};
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    vi.spyOn(disk, "rename").mockImplementation((from, to) => {
      if (from !== into || to !== before) return native.rename(from, to);
      reached();
      return released.then(() => native.rename(from, to));
    });
    const running = yield* install<never, never>(sdk, [archive], {}).pipe(Effect.forkScoped);
    yield* Effect.promise(() => started);
    try {
      yield* Fiber.interrupt(running).pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      release();
      const outcome = yield* Fiber.await(running);
      expect(Exit.isFailure(outcome) && Cause.hasInterruptsOnly(outcome.cause)).toBe(true);
      expect(yield* read(join(into, "adb"))).toBe("working adb");
      expect(existsSync(join(sdk, ".staging"))).toBe(false);
    } finally {
      release();
      yield* Fiber.interrupt(running);
    }
  }),
);

it.effect("a failed publish restores the old installation and preserves the publish failure", () =>
  Effect.gen(function* () {
    const { sdk, into, unpacked, archive } = yield* fixture;
    const cause = Object.assign(new Error("publishing the unpacked copy failed"), { code: "EIO" });
    vi.spyOn(disk, "rename").mockImplementation((from, to) =>
      from === unpacked && to === into ? Promise.reject(cause) : native.rename(from, to),
    );
    const failed = yield* Effect.flip(install<never, never>(sdk, [archive], {}));
    expect(yield* read(join(into, "adb"))).toBe("working adb");
    expect(yield* read(join(into, "version"))).toBe("old");
    expect(failed.code).toBe("INSTALL_FAILED");
    expect(failed.cause).toBe(cause);
    expect(failed.message).toContain("put the new copy");
    expect(failed.message).toContain("previous copy");
    expect(existsSync(join(sdk, ".staging"))).toBe(false);
  }),
);

it.effect("a failed restore keeps the previous copy and says where to recover it", () =>
  Effect.gen(function* () {
    const { sdk, into, unpacked, before, archive } = yield* fixture;
    const cause = Object.assign(new Error("publishing the unpacked copy failed"), { code: "EIO" });
    const restoreCause = Object.assign(new Error("putting the previous copy back failed"), {
      code: "EIO",
    });
    vi.spyOn(disk, "rename").mockImplementation((from, to) => {
      if (from === unpacked && to === into) return Promise.reject(cause);
      if (from === before && to === into) return Promise.reject(restoreCause);
      return native.rename(from, to);
    });
    const failed = yield* Effect.flip(install<never, never>(sdk, [archive], {}));
    expect(yield* read(join(before, "adb"))).toBe("working adb");
    expect(yield* read(join(before, "version"))).toBe("old");
    expect(failed).toMatchObject({
      code: "INSTALL_RESTORE_FAILED",
      backup: before,
      cause: { errors: [cause, restoreCause] },
    });
    expect(failed.guidance).toContain(before);
    expect(existsSync(into)).toBe(false);
  }),
);

it.effect("a plain swap publishes the new version and removes the previous copy", () =>
  Effect.gen(function* () {
    const { sdk, into, before, archive } = yield* fixture;
    yield* install<never, never>(sdk, [archive], {});
    expect(yield* read(join(into, "adb"))).toBe("working adb");
    expect(yield* read(join(into, "version"))).toBe("new");
    expect(existsSync(before)).toBe(false);
    expect(existsSync(join(sdk, ".staging"))).toBe(false);
  }),
);
