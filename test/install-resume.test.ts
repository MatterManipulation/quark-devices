// Downloads that break and go on: a real loopback server that drops, ignores or
// changes, and real files. Waits between reconnects pass on the test's clock.
import { createHash, randomBytes } from "node:crypto";
import * as disk from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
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
/** What the installer wrote to the Log. */
let logged: string[];
/** How the server answers a request for the bytes from `from` on. */
let answer: (response: ServerResponse, from: number) => void;

/** The bytes from `from` up to `to`; short of the end, the connection breaks
 * once they are on disk. */
const send = (response: ServerResponse, from: number, to = BYTES.length, body = BYTES) => {
  response.writeHead(from ? 206 : 200, {
    "content-length": body.length - from,
    ...(from ? { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` } : {}),
  });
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
  logged = [];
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
    ).pipe(
      Effect.provide(TestClock.layer()),
      Effect.provide(Logger.layer([Logger.make(({ message }) => void logged.push(`${message}`))])),
    ),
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
  expect(logged).toEqual([
    expect.stringMatching(/^The download of the Android emulator broke off at .+: on again in 1 s/),
  ]);
  await expectInstalled();
});

it("goes on from an answer that ends before the archive does", async () => {
  const third = Math.ceil(BYTES.length / 3);
  answer = (response, from) => {
    const to = Math.min(from + third, BYTES.length);
    const range = { "content-range": `bytes ${from}-${to - 1}/${BYTES.length}` };
    response.writeHead(from ? 206 : 200, from ? range : {});
    response.end(BYTES.subarray(from, to));
  };
  await run();
  expect(asked).toEqual([0, third, 2 * third]);
  await expectInstalled();
});

const PAGE = "<html>Sign in to the hotel's Wi-Fi</html>";
it.each([
  ["a page", { "content-type": "text/html", "content-length": PAGE.length }, PAGE],
  ["a page of no stated length", { "content-type": "TEXT/HTML; charset=utf-8" }, PAGE],
  ["a page of no stated type", {}, PAGE],
  [
    "a compressed text",
    { "content-type": "text/plain", "content-encoding": "gzip" },
    gzipSync(PAGE),
  ],
  ["nothing", {}, ""],
])("keeps its part from %s that answers in Google's place", async (_, headers, body) => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  answer = (response) => response.writeHead(200, headers).end(body);
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  expect(asked).toEqual([HALF]);
  expect(await disk.readFile(part)).toEqual(BYTES.subarray(0, HALF));
  answer = send;
  await run();
  expect(asked).toEqual([HALF, HALF]);
  await expectInstalled();
});

it.each([
  ["a page whose first bytes come alone, as a zip's do", 200, "PK", "roxy error"],
  ["an answer shorter than a zip's first bytes", 200, "P", "K"],
  ["an error with a zip in it", 503, "PK\x03\x04", "error"],
])("keeps its part from %s", async (_, status, first, rest) => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  answer = (response) => {
    response.writeHead(status).write(first);
    setTimeout(() => response.end(rest), 50);
  };
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  expect(asked).toEqual([HALF]);
  expect(await disk.readFile(part)).toEqual(BYTES.subarray(0, HALF));
});

it.each([
  ["refuses the range", 416, `bytes */${BYTES.length}`],
  ["sends another range", 206, `bytes 0-${BYTES.length - 1}/${BYTES.length}`],
  ["has a file of another size", 206, `bytes ${HALF}-${BYTES.length}/${BYTES.length + 1}`],
  ["doesn't say the file's size", 206, `bytes ${HALF}-${BYTES.length - 1}/*`],
])("asks for the whole when the server %s, its part kept until that comes", async (...given) => {
  const [, status, range] = given;
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  let whole = (response: ServerResponse): void => {
    response.writeHead(503).end();
  };
  answer = (response, from) => {
    if (from) response.writeHead(status, { "content-range": range }).end(BYTES);
    else whole(response);
  };
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_FAILED" });
  expect(await disk.readFile(part)).toEqual(BYTES.subarray(0, HALF));
  whole = (response) => send(response, 0);
  await run();
  expect(asked).toEqual([HALF, 0, HALF, 0]);
  await expectInstalled();
});

it("takes an archive Google or a proxy compressed, and goes on where that broke", async () => {
  const packed = gzipSync(BYTES);
  let breaks = true;
  answer = (response, from) => {
    if (from) return send(response, from);
    response.writeHead(200, { "content-encoding": "gzip", "content-length": packed.length });
    if (!breaks) return void response.end(packed);
    response.write(packed.subarray(0, packed.length / 2), () => {
      void vi
        .waitFor(async () => expect((await disk.stat(part)).size).toBeGreaterThan(0))
        .finally(() => response.destroy());
    });
  };
  await run();
  expect(asked).toEqual([0, expect.any(Number)]);
  expect(asked[1]).toBeGreaterThan(0);
  await expectInstalled();
  await disk.rm(join(sdk, "emulator"), { recursive: true });
  breaks = false;
  await run();
  expect(asked.slice(2)).toEqual([0]);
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

it("Cancel ends the wait for an answer's first bytes and keeps the part", async () => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  const stop = new AbortController();
  answer = (response) => {
    response.writeHead(200).flushHeaders();
    setTimeout(() => stop.abort(), 50);
  };
  await expect(run({ signal: stop.signal })).rejects.toBeDefined();
  expect(await disk.readFile(part)).toEqual(BYTES.subarray(0, HALF));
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
  const other = Buffer.concat([BYTES.subarray(0, 4), randomBytes(BYTES.length - 4)]);
  answer = (response) => send(response, 0, BYTES.length, other);
  await expect(run()).rejects.toMatchObject({ code: "DOWNLOAD_MISMATCH" });
  expect(asked).toEqual([0]);
});

it("starts over with a server that answers a range with the whole archive", async () => {
  await disk.writeFile(part, BYTES.subarray(0, HALF));
  // Its first byte alone, as a slow line may bring it.
  answer = (response) => {
    response.write(BYTES.subarray(0, 1));
    setTimeout(() => response.end(BYTES.subarray(1)), 20);
  };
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

it("counts no more room for a part than its archive takes", async () => {
  await disk.writeFile(part, Buffer.alloc(3 * BYTES.length));
  vi.mocked(disk.statfs).mockResolvedValueOnce({
    bavail: spaceNeeded([archive]) - BYTES.length - 1,
    bsize: 1,
  } as never);
  await expect(run()).rejects.toMatchObject({ code: "NOT_ENOUGH_SPACE" });
  await run();
  expect(asked).toEqual([0]);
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
  // One that can't be removed keeps none of the others.
  const stuck = join(sdk, ".download-");
  await disk.mkdir(stuck);
  await disk.utimes(stuck, daysAgo(8), daysAgo(8));
  await Effect.runPromise(dropOldParts(sdk));
  expect((await disk.readdir(sdk)).sort()).toEqual([".download-", ".download-recent.zip", "other"]);
  await Effect.runPromise(dropOldParts(join(sdk, "none")));
});
