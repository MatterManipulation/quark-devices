#!/usr/bin/env node
// Runs after npm installs Devices' packages (`postinstall`): puts the scrcpy server
// Devices carries where serve-emu looks for it, so the build carries it with the hub.
// Nothing may put it there later: Matter refuses an installed package that changed,
// and serve-emu, finding none, would download one unverified into that package.
import { copyFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const serveEmu = join(root, "node_modules/expo-device-hub/vendor/serve-emu/dist/scrcpy-server.js");
const { SCRCPY_SERVER_PATH, SCRCPY_VERSION } = await import(pathToFileURL(serveEmu).href);
const carried = join(root, "vendor", `scrcpy-server-v${SCRCPY_VERSION}`);
if (!existsSync(carried)) {
  console.error(
    `Devices' vendor folder has no scrcpy server ${SCRCPY_VERSION}, the version this expo-device-hub asks for: see vendor/README.md.`,
  );
  process.exit(1);
}
mkdirSync(dirname(SCRCPY_SERVER_PATH), { recursive: true });
const partial = `${SCRCPY_SERVER_PATH}.${process.pid}.partial`;
copyFileSync(carried, partial);
renameSync(partial, SCRCPY_SERVER_PATH);
