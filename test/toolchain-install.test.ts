import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archivesLeft,
  install as installEffect,
  type Progress,
  spaceNeeded,
} from "../src/toolchain/install.js";
import type { Archive } from "../src/toolchain/pins.js";
import { zip } from "./zip.js";

const FILE = 0o100000;
const FOLDER = 0o040000;
const LINK = 0o120000;

let folder: string;
let sdk: string;
let server: Server;
let base: string;
const routes = new Map<string, (response: ServerResponse) => void>();

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "devices-install-"));
  sdk = join(folder, "sdk");
  routes.clear();
  server = createServer((request, response) => {
    const route = routes.get(request.url ?? "");
    if (route) route(response);
    else response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(folder, { recursive: true, force: true });
});

/** Serves `body` at `path` and answers the archive that pins it. */
function serve(path: string, body: Buffer, pin: Partial<Archive> = {}): Archive {
  routes.set(`/${path}`, (response) => response.end(body));
  return {
    kind: "tools",
    url: `${base}/${path}`,
    size: body.length,
    unpacked: body.length * 2,
    sha1: createHash("sha1").update(body).digest("hex"),
    license: "android-sdk-license",
    into: "platform-tools",
    ...pin,
  };
}

const TOOLS = zip([
  { name: "platform-tools/", mode: FOLDER | 0o755 },
  { name: "platform-tools/adb", data: "adb program", mode: FILE | 0o755 },
  { name: "platform-tools/lib64/libc++.dylib", data: "library", mode: FILE | 0o755 },
  { name: "platform-tools/NOTICE.txt", data: "notice", mode: FILE | 0o644 },
]);

type Options = {
  signal?: AbortSignal;
  progress?: (progress: Progress) => void;
  installed?: (archive: Archive) => void;
};
const options = (more: Options = {}) => more;
// Test edge: transfers use real loopback HTTP and real temporary files.
const install = (sdk: string, archives: readonly Archive[], options: Options) =>
  Effect.runPromise(
    installEffect(sdk, archives, {
      progress: options.progress,
      installed: options.installed
        ? (archive) => Effect.sync(() => options.installed?.(archive))
        : undefined,
    }),
    { signal: options.signal },
  );

/** Everything left in the SDK root, as paths relative to it. */
async function leftovers(): Promise<string[]> {
  if (!existsSync(sdk)) return [];
  return (await readdir(sdk, { recursive: true })).sort();
}

describe("install", () => {
  it("puts the archive's top folder in its SDK folder, programs still executable", async () => {
    const archive = serve("tools.zip", TOOLS);
    await install(sdk, [archive], options());
    expect(await readFile(join(sdk, "platform-tools", "adb"), "utf8")).toBe("adb program");
    expect(await readFile(join(sdk, "platform-tools", "lib64", "libc++.dylib"), "utf8")).toBe(
      "library",
    );
    if (process.platform !== "win32") {
      expect((await stat(join(sdk, "platform-tools", "adb"))).mode & 0o777).toBe(0o755);
      expect((await stat(join(sdk, "platform-tools", "NOTICE.txt"))).mode & 0o111).toBe(0);
    }
    expect(await leftovers()).toEqual([
      "platform-tools",
      join("platform-tools", "NOTICE.txt"),
      join("platform-tools", "adb"),
      join("platform-tools", "lib64"),
      join("platform-tools", "lib64", "libc++.dylib"),
    ]);
  });

  it("unpacks a zip made on Windows, which records no modes", async () => {
    const archive = serve(
      "win.zip",
      zip([{ name: "platform-tools/adb.exe", data: "windows adb" }]),
    );
    await install(sdk, [archive], options());
    expect(await readFile(join(sdk, "platform-tools", "adb.exe"), "utf8")).toBe("windows adb");
  });

  it("unpacks a system image into the nested folder its package names", async () => {
    const into = "system-images/android-37.0/google_apis/arm64-v8a";
    const archive = serve(
      "image.zip",
      zip([{ name: "arm64-v8a/system.img", data: "system", mode: FILE | 0o644 }]),
      { kind: "image", into },
    );
    await install(sdk, [archive], options());
    expect(await readFile(join(sdk, ...into.split("/"), "system.img"), "utf8")).toBe("system");
  });

  it("replaces the version before it whole", async () => {
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "old-adb"), "old");
    await install(sdk, [serve("tools.zip", TOOLS)], options());
    expect(existsSync(join(sdk, "platform-tools", "old-adb"))).toBe(false);
    expect(existsSync(join(sdk, "platform-tools", "adb"))).toBe(true);
  });

  it("tells each archive once it is in place, before the next starts", async () => {
    const tools = serve("tools.zip", TOOLS);
    const emulator = serve(
      "emulator.zip",
      zip([{ name: "emulator/emulator", data: "emulator", mode: FILE | 0o755 }]),
      { kind: "emulator", into: "emulator" },
    );
    const seen: [string, boolean, boolean][] = [];
    await install(sdk, [tools, emulator], {
      ...options(),
      installed: (archive) => {
        seen.push([
          archive.into,
          existsSync(join(sdk, "platform-tools", "adb")),
          existsSync(join(sdk, "emulator", "emulator")),
        ]);
      },
    });
    expect(seen).toEqual([
      ["platform-tools", true, false],
      ["emulator", true, true],
    ]);
  });

  it("reports progress over both archives, downloading and unpacking, to the total", async () => {
    const tools = serve("tools.zip", TOOLS);
    const emulator = serve(
      "emulator.zip",
      // Big enough that the zip's own records are less than one step of progress.
      zip([{ name: "emulator/emulator", data: "e".repeat(200_000), mode: FILE | 0o755 }]),
      { kind: "emulator", into: "emulator" },
    );
    const seen: Progress[] = [];
    await install(sdk, [tools, emulator], { ...options(), progress: (each) => seen.push(each) });
    const total = 2 * (tools.size + emulator.size);
    expect(seen.every((each) => each.total === total)).toBe(true);
    expect(seen.at(-1)?.done).toBe(total);
    expect(seen.map((each) => each.done)).toEqual(
      [...seen.map((each) => each.done)].sort((a, b) => a - b),
    );
    expect(seen.length).toBeLessThanOrEqual(203);
  });

  it("refuses a download that isn't what was pinned, keeping the version before", async () => {
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb"), "the version before");
    const archive = serve("tools.zip", TOOLS, { sha1: "0".repeat(40) });
    await expect(install(sdk, [archive], options())).rejects.toMatchObject({
      code: "DOWNLOAD_MISMATCH",
    });
    expect(await leftovers()).toEqual(["platform-tools", join("platform-tools", "adb")]);
    expect(await readFile(join(sdk, "platform-tools", "adb"), "utf8")).toBe("the version before");
  });

  it("stops a download as soon as it runs past its pinned size", async () => {
    // A body that never ends: only the size bound stops it.
    routes.set("/endless.zip", (response) => {
      response.writeHead(200);
      response.write(Buffer.concat([TOOLS, Buffer.alloc(100)]));
    });
    const archive = { ...serve("tools.zip", TOOLS), url: `${base}/endless.zip` };
    await expect(install(sdk, [archive], options())).rejects.toMatchObject({
      code: "DOWNLOAD_MISMATCH",
    });
    expect(await leftovers()).toEqual([]);
  });

  it("fails as a download when Google doesn't answer with the archive", async () => {
    const archive = { ...serve("tools.zip", TOOLS), url: `${base}/gone.zip` };
    await expect(install(sdk, [archive], options())).rejects.toMatchObject({
      code: "DOWNLOAD_FAILED",
    });
    expect(await leftovers()).toEqual([]);
  });

  it.each([
    [
      "two top folders",
      [
        { name: "platform-tools/adb", data: "a" },
        { name: "other/adb", data: "b" },
      ],
    ],
    ["a file beside the top folder", [{ name: "adb", data: "a" }]],
    [
      "a symbolic link",
      [
        { name: "platform-tools/adb", data: "a" },
        { name: "platform-tools/link", data: "/etc", mode: LINK | 0o777 },
      ],
    ],
    ["a path out of the folder", [{ name: "platform-tools/../../escaped", data: "a" }]],
  ])("refuses an archive with %s, leaving nothing", async (_name, entries) => {
    const archive = serve("bad.zip", zip(entries));
    await expect(install(sdk, [archive], options())).rejects.toMatchObject({
      code: "UNPACK_FAILED",
    });
    expect(await leftovers()).toEqual([]);
    expect(existsSync(join(folder, "escaped"))).toBe(false);
  });

  it("stops when aborted mid-download, leaving only what came of it", async () => {
    routes.set("/slow.zip", (response) => {
      response.writeHead(200, { "content-length": String(TOOLS.length) });
      response.write(TOOLS.subarray(0, 10));
    });
    const archive = { ...serve("tools.zip", TOOLS), url: `${base}/slow.zip` };
    const controller = new AbortController();
    const done = install(sdk, [archive], {
      signal: controller.signal,
      progress: ({ done }) => {
        if (done > 0) controller.abort(new Error("stopped by the person"));
      },
    });
    await expect(done).rejects.toBeDefined();
    expect(await leftovers()).toEqual([`.download-${archive.sha1}.zip`]);
  });

  it("stops when aborted mid-unpack, closes the archive and leaves the installed version", async () => {
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb"), "the version before");
    const archive = serve("tools.zip", TOOLS);
    const controller = new AbortController();
    let unpacking = false;
    const done = install(sdk, [archive], {
      signal: controller.signal,
      progress: ({ done }) => {
        if (done > archive.size && done < 2 * archive.size) {
          unpacking = true;
          controller.abort(new Error("stopped while unpacking"));
        }
      },
    });
    await expect(done).rejects.toBeDefined();
    expect(unpacking).toBe(true);
    // The zip stays too, so the next try downloads nothing.
    expect(await leftovers()).toEqual([
      `.download-${archive.sha1}.zip`,
      "platform-tools",
      join("platform-tools", "adb"),
    ]);
    expect(await readFile(join(sdk, "platform-tools", "adb"), "utf8")).toBe("the version before");
  });
});

it("an install needs room for every archive unpacked, plus the largest zip beside its files", () => {
  const archive = (size: number, unpacked: number) =>
    ({
      kind: "image",
      url: "",
      size,
      unpacked,
      sha1: "",
      license: "android-sdk-license",
      into: "x",
    }) as const;
  expect(spaceNeeded([archive(400, 1300), archive(2100, 5700)])).toBe(1300 + 5700 + 2100);
  expect(spaceNeeded([archive(9, 22)])).toBe(31);
});

describe("what's left to download", () => {
  const a = { into: "emulator" } as Archive;
  const b = { into: "system-images/x" } as Archive;
  const disk = (inPlace: readonly Archive[], files: readonly string[]) => ({
    inPlace: (archive: Archive) => inPlace.includes(archive),
    exists: (path: string) => files.includes(path),
    folderOf: (archive: Archive) => `/sdk/${archive.into}`,
  });
  const file = "/sdk/emulator/emulator";

  it("is what isn't in place, while the file they put there is", () => {
    expect(archivesLeft([a, b], file, disk([a, b], [file]))).toEqual([]);
    expect(archivesLeft([a, b], file, disk([a], [file]))).toEqual([b]);
  });

  it("brings back the archive whose file went while its folder stayed", () => {
    expect(archivesLeft([a, b], file, disk([a], []))).toEqual([a, b]);
    expect(archivesLeft([a, b], file, disk([a, b], []))).toEqual([a]);
  });

  it("brings back every archive when the file is in none of their folders", () => {
    expect(archivesLeft([a, b], "/elsewhere/adb", disk([a, b], []))).toEqual([a, b]);
  });
});
