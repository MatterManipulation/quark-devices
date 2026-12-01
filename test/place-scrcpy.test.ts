// The scrcpy server goes into serve-emu's folder at install, never while Devices runs.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";

const quark = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(quark, "scripts", "place-scrcpy.mjs");

let folders: string[] = [];
afterEach(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  folders = [];
});

/** A quark folder whose serve-emu asks for scrcpy `version`, carrying `carried`. */
function folderWith(version: string, carried: string) {
  const root = mkdtempSync(join(tmpdir(), "devices-scrcpy-"));
  folders.push(root);
  const target = join(
    root,
    "node_modules/expo-device-hub/vendor/serve-emu/vendor",
    `server-${version}`,
  );
  const module = join(root, "node_modules/expo-device-hub/vendor/serve-emu/dist/scrcpy-server.js");
  mkdirSync(dirname(module), { recursive: true });
  writeFileSync(
    module,
    `export const SCRCPY_VERSION = ${JSON.stringify(version)};\nexport const SCRCPY_SERVER_PATH = ${JSON.stringify(target)};\n`,
  );
  mkdirSync(join(root, "vendor"));
  writeFileSync(join(root, "vendor", `scrcpy-server-v${carried}`), `the server, ${carried}`);
  return { root, target };
}

test("it puts the carried server where serve-emu says it looks, and nothing beside it", () => {
  const { root, target } = folderWith("9.9", "9.9");
  const run = spawnSync(process.execPath, [script], { cwd: root });
  expect(run.status).toBe(0);
  expect(readFileSync(target, "utf8")).toBe("the server, 9.9");
  expect(readdirSync(dirname(target))).toEqual(["server-9.9"]);
});

test("a serve-emu asking for a version Devices doesn't carry fails the install", () => {
  const { root, target } = folderWith("9.9", "4.0");
  const run = spawnSync(process.execPath, [script], { cwd: root });
  expect(run.status).toBe(1);
  expect(run.stderr.toString()).toContain("9.9");
  expect(existsSync(target)).toBe(false);
});

test("the server Devices carries is the version the pinned hub asks for, as scrcpy published it", async () => {
  const { SCRCPY_VERSION } = (await import(
    pathToFileURL(
      join(quark, "node_modules/expo-device-hub/vendor/serve-emu/dist/scrcpy-server.js"),
    ).href
  )) as { SCRCPY_VERSION: string };
  const carried = readFileSync(join(quark, "vendor", `scrcpy-server-v${SCRCPY_VERSION}`));
  expect(createHash("sha256").update(carried).digest("hex")).toBe(
    "84924bd564a1eb6089c872c7521f968058977f91f5ff02514a8c74aff3210f3a",
  );
});
