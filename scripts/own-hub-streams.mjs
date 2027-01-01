// expo-device-hub 0.21.0 vendors two log readers in each serve-sim entry, and its
// serve-emu ends the whole hub when it can't tidy up after one device's capture.
// Patch at install, before Matter seals the package; refuse an unfamiliar build.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { logStreamOwner } from "../src/apple/log-stream.ts";

const prefix = '["simctl","spawn",$,';
const owned = `${prefix}${logStreamOwner.map((arg) => JSON.stringify(arg)).join(",")},`;
const launch =
  /function \w+\(\$\)\{return \w+\("xcrun",\["simctl","spawn",\$,"log","stream"[^\n]+?\}\)\}/g;
const directory = join(process.cwd(), "node_modules/expo-device-hub/vendor/serve-sim/dist");
const changes = ["middleware.js", "serve-sim.js"].map((entry) => {
  const file = join(directory, entry);
  const source = readFileSync(file, "utf8");
  if (source.split(owned).length === 3) return { file, patched: source };
  let count = 0;
  const patched = source.replace(launch, (start) => {
    count++;
    return start.replace(prefix, owned).replace('stdio:["ignore",', 'stdio:["pipe",');
  });
  if (count !== 2)
    throw new Error(
      `Devices cannot own ${entry}'s log streams: expected 2 launchers, found ${count}. Check expo-device-hub before installing.`,
    );
  return { file, patched };
});
// A capture that ended is closed with nobody waiting, and adb gets three seconds for it.
// A starting adb server answers no one for as long while a phone isn't online yet, so
// after a restart that fails, and unheard it would end every device's screen.
const closing = "void session.close();";
const heard =
  'void session.close().catch((error)=>console.error("[serve-emu] capture cleanup failed:", error));';
const file = join(
  process.cwd(),
  "node_modules/expo-device-hub/vendor/serve-emu/dist/middleware.js",
);
const source = readFileSync(file, "utf8");
if (!source.includes(heard)) {
  const count = source.split(closing).length - 1;
  if (count !== 1)
    throw new Error(
      `Devices cannot keep the hub up when a capture ends: expected 1 close, found ${count}. Check expo-device-hub before installing.`,
    );
  changes.push({ file, patched: source.replace(closing, heard) });
}
for (const { file, patched } of changes) writeFileSync(file, patched);
