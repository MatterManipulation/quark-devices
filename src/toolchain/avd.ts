import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import * as Effect from "effect/Effect";
import { EmulatorProfileFailed, IoFailed } from "../errors.js";
import { io } from "../programs.js";
import type { Abi, SystemImage } from "./host.js";

/** An emulator profile (AVD): `name` names its files and the emulator's
 * `-avd`, `displayName` is what the person reads. */
export interface AvdSpec {
  name: string;
  displayName: string;
  image: SystemImage;
}
export interface Avd {
  name: string;
  displayName: string;
}

const CPU: Record<Abi, string> = { "arm64-v8a": "arm64", x86_64: "x86_64" };

const ini = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");

/** The AVD's two files, as Android Studio would write them for a Pixel-sized
 * phone: `<name>.ini` in `avdDir` points the emulator at `<name>.avd`, whose
 * config.ini holds the device. The image's folder is relative to the SDK root.
 * Devices writes them itself rather than running `avdmanager`, which needs a
 * Java runtime. */
export function avdFiles(avdDir: string, spec: AvdSpec): { ini: string; config: string } {
  const { image } = spec;
  return {
    ini: ini({
      "avd.ini.encoding": "UTF-8",
      path: join(avdDir, `${spec.name}.avd`),
      target: `android-${image.api}`,
    }),
    config: ini({
      AvdId: spec.name,
      "avd.ini.displayname": spec.displayName,
      "avd.ini.encoding": "UTF-8",
      "image.sysdir.1": `${join(...image.archive.into.split("/"))}${sep}`,
      "abi.type": image.abi,
      "hw.cpu.arch": CPU[image.abi],
      "tag.id": image.tagId,
      "tag.display": image.tagDisplay,
      "hw.lcd.width": "1080",
      "hw.lcd.height": "2400",
      "hw.lcd.density": "420",
      "hw.initialOrientation": "portrait",
      "hw.ramSize": "2048",
      "hw.cpu.ncore": "4",
      "disk.dataPartition.size": "6G",
      "hw.keyboard": "yes",
      "hw.mainKeys": "no",
      "hw.gpu.enabled": "yes",
      "hw.gpu.mode": "auto",
      "PlayStore.enabled": "no",
    }),
  };
}

const profileFile = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new EmulatorProfileFailed({ cause }) });

/** Writes a new AVD into `avdDir`, its `.ini` last, so `listAvds` never sees it
 * half-made; a folder an earlier try left goes first. Not for replacing one
 * that is listed: its `.ini` would name a folder that is gone meanwhile.
 * Once begun, all writes finish before cancellation releases the caller. */
export const writeAvd = Effect.fn(function* (avdDir: string, spec: AvdSpec) {
  const files = avdFiles(avdDir, spec);
  const folder = join(avdDir, `${spec.name}.avd`);
  yield* profileFile(() => rm(folder, { recursive: true, force: true }));
  yield* profileFile(() => mkdir(folder, { recursive: true }));
  yield* profileFile(() => writeFile(join(folder, "config.ini"), files.config));
  yield* profileFile(() => writeFile(join(avdDir, `${spec.name}.ini`), files.ini));
}, Effect.uninterruptible);

/** The AVDs in `avdDir`, which only Devices writes, by name. */
export const listAvds = Effect.fn(function* (avdDir: string) {
  const files = yield* Effect.tryPromise({
    try: () => readdir(avdDir),
    catch: (cause) => new IoFailed({ cause }),
  }).pipe(
    Effect.catch((error) =>
      (error.cause as NodeJS.ErrnoException).code === "ENOENT"
        ? Effect.succeed([] as string[])
        : Effect.andThen(Effect.logWarning(error.message, error), Effect.fail(error)),
    ),
  );
  const avds: Avd[] = [];
  for (const file of files.sort()) {
    if (!file.endsWith(".ini")) continue;
    const name = file.slice(0, -".ini".length);
    const config = yield* io(() => readFile(join(avdDir, `${name}.avd`, "config.ini"), "utf8"));
    const line = config.split(/\r?\n/).find((each) => each.startsWith("avd.ini.displayname="));
    avds.push({ name, displayName: line?.slice("avd.ini.displayname=".length) ?? name });
  }
  return avds;
});
