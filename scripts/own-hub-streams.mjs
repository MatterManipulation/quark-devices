// expo-device-hub 0.21.0 vendors two log readers in each serve-sim entry.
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
for (const { file, patched } of changes) writeFileSync(file, patched);
