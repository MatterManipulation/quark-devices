// What `scripts/own-hub-streams.mjs` changes in serve-emu, in the hub as installed here.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { logStreamOwner } from "../src/apple/log-stream.js";

const quark = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(quark, "scripts", "own-hub-streams.mjs");
const VENDOR = "node_modules/expo-device-hub/vendor";
const SERVE_EMU = `${VENDOR}/serve-emu/dist/middleware.js`;
const FILES = [
  SERVE_EMU,
  `${VENDOR}/serve-sim/dist/middleware.js`,
  `${VENDOR}/serve-sim/dist/serve-sim.js`,
];

test("a capture that ends while adb doesn't answer leaves the hub running, and says why", () => {
  // The hub's own app on a capture whose video ends and whose cleanup fails, in a
  // program of its own: an unheard rejection ends a whole program.
  const run = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { createApp } = await import(${JSON.stringify(pathToFileURL(join(quark, SERVE_EMU)).href)});
      const app = await createApp({ serial: "PHONE" }, {
        startSession: async () => ({
          mode: "scrcpy", inputSource: "scrcpy",
          meta: { deviceName: "Phone", codecId: "h264", width: 576, height: 1280 },
          readFrame: async () => null,
          onFatal: () => () => {},
          close: async () => { throw new Error("adb never answered"); },
        }),
      });
      await new Promise((later) => setTimeout(later, 100));
      console.log("still here, streaming:", app.isStreaming());
      process.exit(0);`,
    ],
    { encoding: "utf8" },
  );
  expect(run.stderr).toContain("adb never answered");
  expect(run.stdout).toBe("still here, streaming: false\n");
  expect(run.status).toBe(0);
});

test("installing again changes nothing, and a hub it doesn't know is refused whole", () => {
  const root = mkdtempSync(join(tmpdir(), "devices-hub-"));
  try {
    for (const file of FILES) cpSync(join(quark, file), join(root, file));
    const read = () => FILES.map((file) => readFileSync(join(root, file), "utf8"));
    const installed = read();
    expect(spawnSync(process.execPath, [script], { cwd: root }).status).toBe(0);
    expect(read()).toEqual(installed);

    // As npm brings them, the other two would be changed too: nor are they, now.
    const owner = `${logStreamOwner.map((arg) => JSON.stringify(arg)).join(",")},`;
    for (const file of FILES.slice(1)) {
      const parts = readFileSync(join(root, file), "utf8").split(owner);
      expect(parts.length).toBe(3);
      writeFileSync(join(root, file), parts.join(""));
    }
    writeFileSync(join(root, SERVE_EMU), "export const another = 'build';\n");
    const before = read();
    const run = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Devices cannot keep the hub up");
    expect(read()).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
