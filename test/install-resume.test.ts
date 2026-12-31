// Downloads that break and go on: a real loopback server that drops, ignores or
// changes, and real files. Waits between reconnects pass on the test's clock.
import { createHash, randomBytes } from "node:crypto";
import * as disk from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dropOldParts, install, type Progress, spaceNeeded } from "../src/toolchain/install.js";
import type { Archive } from "../src/toolchain/pins.js";
import { zip } from "./zip.js";

vi.mock("node:fs/promises", { spy: true });

const BYTES = zip([{ name: "emulator/emulator", data: randomBytes(300_000).toString("hex") }]);
const HALF = Math.floor(BYTES.length / 2);

let sdk: string;
let server: Server;
let archive: Archive;
let part: string;
/** What each request asked for: the first byte it wants, 0 for the whole. */
let asked: number[];
/** How the server answers a request for the bytes from `from` on. */
let answer: (response: ServerResponse, from: number) => void;

/** The bytes from `from` up to `to`; short of the end, the connection breaks
 * once they are on disk. */
const send = (response: ServerResponse, from: number, to = BYTES.length, body = BYTES) => {
  response.writeHead(from ? 206 : 200, { "content-length": body.length - from });
  response.write(body.subarray(from, to), () => {
    if (to === body.length) response.end();
    else
      void vi
        .waitFor(async () => expect((await disk.stat(part)).size).toBe(to), { interval: 2 })
        .finally(() => response.destroy());
  });
};

beforeEach(async () => {
  sdk = await disk.mkdtemp(join(tmpdir(), "devices-resume-"));
  asked = [];
  answer = send;
  server = createServer((request, response) => {
    const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
    asked.push(from);
    answer(response, from);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const sha1 = createHash("sha1").update(BYTES).digest("hex");
  archive = {
    kind: "emulator",
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/emulator.zip`,
    size: BYTES.length,
    unpacked: BYTES.length,
    sha1,
    license: "android-sdk-license",
    into: "emulator",
  };
  part = join(sdk, `.download-${sha1}.zip`);
});
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await disk.rm(sdk, { recursive: true, force: true });
});

/** Installs with the waits passing at once, or never when `stuck`. */
const run = (
  options: { signal?: AbortSignal; progress?: (each: Progress) => void; stuck?: boolean } = {},
) => {
  const passing = Effect.forever(
    Effect.andThen(
      TestClock.adjust("1 minute"),
      Effect.promise(() => new Promise((resolve) => setImmediate(resolve))),
    ),
  );
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        if (!options.stuck) yield* Effect.forkScoped(passing);
        yield* install<never, never>(sdk, [archive], { progress: options.progress });
      }),
    ).pipe(Effect.provide(TestClock.layer())),
    { signal: options.signal },
  );
};
const expectInstalled = async () => {
  expect(await disk.readdir(sdk)).toEqual(["emulator"]);
  expect((await disk.readFile(join(sdk, "emulator", "emulator"))).length).toBe(600_000);
};

it("goes on by itself from where the connection broke", async () => {
  answer = (response, from) => send(response, from, asked.length === 1 ? HALF : BYTES.length);
  await run();
  expect(asked).toEqual([0, HALF]);
  await expectInstalled();
});

it("gives up after five reconnects, and the next try goes on from what came", async () => {
  answer = (response, from) => send(response, from, from + 1000);
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  expect(asked).toEqual([0, 1000, 2000, 3000, 4000, 5000]);
  expect(await disk.readdir(sdk)).toEqual([`.download-${archive.sha1}.zip`]);
  answer = send;
  const seen: number[] = [];
  await run({ progress: ({ done }) => seen.push(done) });
  expect(asked.at(-1)).toBe(6000);
  expect(seen[0]).toBe(6000);
  await expectInstalled();
});

it("fails at once when no byte came, keeping an earlier part", async () => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  answer = (response) => response.destroy();
  await expect(run({ stuck: true })).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  expect(asked).toEqual([HALF]);
  expect((await disk.stat(part)).size).toBe(HALF);
});

it("fails once, keeping what came, when the connection goes silent for fetch's five minutes", async () => {
  const silent = Object.assign(new Error("Body Timeout Error"), { code: "UND_ERR_BODY_TIMEOUT" });
  const body = new ReadableStream<Uint8Array>({
    start: (stream) => stream.enqueue(BYTES.subarray(0, HALF)),
    pull: async (stream) => {
      await vi.waitFor(async () => expect((await disk.stat(part)).size).toBe(HALF));
      stream.error(new TypeError("terminated", { cause: silent }));
    },
  });
  const fetching = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(body));
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  expect(fetching).toHaveBeenCalledOnce();
  expect((await disk.stat(part)).size).toBe(HALF);
});

it("Cancel ends the wait for a reconnect and keeps what came", async () => {
  const stop = new AbortController();
  answer = (response, from) => {
    send(response, from, HALF);
    response.once("close", () => setTimeout(() => stop.abort(), 50));
  };
  await expect(run({ stuck: true, signal: stop.signal })).rejects.toBeDefined();
  expect(asked).toEqual([0]);
  expect((await disk.stat(part)).size).toBe(HALF);
});

it("throws a wrong part away and downloads the whole once", async () => {
  await disk.writeFile(part, randomBytes(HALF));
  const seen: number[] = [];
  await run({ progress: ({ done }) => seen.push(done) });
  expect(asked).toEqual([HALF, 0]);
  // The bar goes back with it, instead of standing still until the bytes catch up.
  expect(seen.lastIndexOf(Math.min(...seen.slice(1)))).toBeGreaterThan(0);
  expect(Math.min(...seen.slice(1))).toBeLessThan(HALF);
  await expectInstalled();
});

it("never installs a file that changed on the server, and leaves none of it", async () => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  const changed = Buffer.from(BYTES);
  changed.writeUInt8(changed.readUInt8(HALF + 5) ^ 1, HALF + 5);
  answer = (response, from) => send(response, from, changed.length, changed);
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_MISMATCH" });
  expect(asked).toEqual([HALF, 0]);
  expect(await disk.readdir(sdk)).toEqual([]);
});

it("asks once for a file that isn't what was pinned when it had no part", async () => {
  answer = (response) => send(response, 0, BYTES.length, randomBytes(BYTES.length));
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_MISMATCH" });
  expect(asked).toEqual([0]);
});

it("starts over with a server that answers a range with the whole archive", async () => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  answer = (response) => send(response, 0);
  await run();
  expect(asked).toEqual([HALF]);
  await expectInstalled();
});

it("asks for nothing when the whole archive came before", async () => {
  await disk.writeFile(part, BYTES);
  await run();
  expect(asked).toEqual([]);
  await expectInstalled();
});

it("leaves another version's part alone", async () => {
  const other = `.download-${"0".repeat(40)}.zip`;
  await disk.writeFile(join(sdk, other), BYTES.subarray(0, HALF));
  await run();
  expect(asked).toEqual([0]);
  expect(await disk.readdir(sdk)).toEqual([other, "emulator"]);
});

it("needs only the room its part doesn't take already", async () => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  const free = (bavail: number) =>
    vi.mocked(disk.statfs).mockResolvedValueOnce({ bavail, bsize: 1 } as never);
  free(spaceNeeded([archive]) - HALF - 1);
  await expect(run()).rejects.toMatchObject({ code: "NOT_ENOUGH_SPACE" });
  free(spaceNeeded([archive]) - HALF);
  await run();
  await expectInstalled();
});

it.runIf(process.platform === "linux")("gives a full disk its space back", async () => {
  await disk.symlink("/dev/full", part);
  await expect(run()).rejects.toMatchObject({ code: "NO_SPACE" });
  expect(await disk.readdir(sdk)).toEqual([]);
});

it("removes a part nobody came back to for a week, and nothing else", async () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3_600_000);
  const recent = join(sdk, ".download-recent.zip");
  for (const [path, days] of [
    [part, 8],
    [recent, 6],
    [join(sdk, "other"), 8],
  ] as const) {
    await disk.writeFile(path, "part");
    await disk.utimes(path, daysAgo(days), daysAgo(days));
  }
  await Effect.runPromise(dropOldParts(sdk));
  expect(await disk.readdir(sdk)).toEqual([".download-recent.zip", "other"]);
  await Effect.runPromise(dropOldParts(join(sdk, "none")));
});
