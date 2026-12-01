import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listAvds, writeAvd } from "../src/toolchain/avd.js";
import { offered, type SystemImage } from "../src/toolchain/host.js";

let avd: string;
beforeEach(async () => {
  avd = await mkdtemp(join(tmpdir(), "devices-avd-"));
});
afterEach(async () => {
  await rm(avd, { recursive: true, force: true });
});

const image = (arch: "arm64" | "x64"): SystemImage => {
  const emulator = offered({ os: "macos", arch }).emulator;
  if (!emulator) throw new Error("macOS runs the emulator");
  return emulator.image;
};

/** An ini file's values, as the emulator reads them. */
async function ini(path: string): Promise<Record<string, string>> {
  const text = await readFile(path, "utf8");
  return Object.fromEntries(
    text
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

describe("writeAvd", () => {
  it("points the emulator at a profile booting the pinned image, from the folder it unpacks into", async () => {
    await Effect.runPromise(
      writeAvd(avd, { name: "Pixel_1", displayName: "My phone", image: image("arm64") }),
    );
    const pointer = await ini(join(avd, "Pixel_1.ini"));
    expect(pointer.path).toBe(join(avd, "Pixel_1.avd"));
    const config = await ini(join(pointer.path ?? "", "config.ini"));
    const sysdir = config["image.sysdir.1"] ?? "";
    expect(sysdir.endsWith(sep)).toBe(true);
    expect(sysdir.split(sep).filter(Boolean)).toEqual(image("arm64").archive.into.split("/"));
    expect(config["abi.type"]).toBe("arm64-v8a");
    expect(config["hw.cpu.arch"]).toBe("arm64");
    expect(config["tag.id"]).toBe("google_apis");
    expect(config["hw.keyboard"]).toBe("yes");
    expect(config["PlayStore.enabled"]).toBe("no");
  });

  it("gives an x86_64 image the processor it runs on", async () => {
    await Effect.runPromise(
      writeAvd(avd, { name: "Pixel_1", displayName: "My phone", image: image("x64") }),
    );
    const config = await ini(join(avd, "Pixel_1.avd", "config.ini"));
    expect(config["abi.type"]).toBe("x86_64");
    expect(config["hw.cpu.arch"]).toBe("x86_64");
  });

  it("makes again an emulator an earlier try left half-made", async () => {
    // Its folder without its .ini: the emulator was never listed.
    await mkdir(join(avd, "Pixel_1.avd"), { recursive: true });
    await writeFile(join(avd, "Pixel_1.avd", "config.ini"), "abi.type=stale\n");
    expect(await Effect.runPromise(listAvds(avd))).toEqual([]);
    await Effect.runPromise(
      writeAvd(avd, { name: "Pixel_1", displayName: "First", image: image("arm64") }),
    );
    expect(await Effect.runPromise(listAvds(avd))).toEqual([
      { name: "Pixel_1", displayName: "First" },
    ]);
    expect((await ini(join(avd, "Pixel_1.avd", "config.ini")))["abi.type"]).toBe("arm64-v8a");
  });
});

describe("listAvds", () => {
  it("lists the emulators by name with what the person called them, and nothing else", async () => {
    await Effect.runPromise(
      writeAvd(avd, { name: "b_phone", displayName: "Second phone", image: image("arm64") }),
    );
    await Effect.runPromise(
      writeAvd(avd, { name: "a_phone", displayName: "First phone", image: image("arm64") }),
    );
    await writeFile(join(avd, "notes.txt"), "not an emulator");
    expect(await Effect.runPromise(listAvds(avd))).toEqual([
      { name: "a_phone", displayName: "First phone" },
      { name: "b_phone", displayName: "Second phone" },
    ]);
  });

  it("lists none before Devices made any", async () => {
    expect(await Effect.runPromise(listAvds(join(avd, "missing")))).toEqual([]);
  });
});
