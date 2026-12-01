import { stat } from "node:fs/promises";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IoFailed, IosDownloadFailed } from "../errors.js";
import type { Run } from "../programs.js";

/** Where the App Store installs Xcode. */
export const XCODE_APP = "/Applications/Xcode.app";

/** How far this Mac is from showing iPhone simulators. `app` is the Xcode
 * this Mac uses, to open as it is. */
export type XcodeState =
  | { kind: "none" }
  /** Xcode is installed, but this Mac uses only the command line tools. */
  | { kind: "not-selected"; app: string }
  /** Xcode's first launch, which installs its parts, hasn't run. */
  | { kind: "first-launch"; app: string }
  | { kind: "no-runtime"; app: string }
  | { kind: "ready"; app: string }
  /** The simulator list didn't answer: `detail` is what it said, for the log. */
  | { kind: "failed"; app: string; detail: string };

const DEVELOPER = "/Contents/Developer";

/** Reads the state from Apple's tools' exit codes and simctl's JSON. */
export const xcodeState = Effect.fn(function* <R>(
  run: Run<R>,
  isFolder: (path: string) => Effect.Effect<boolean, IoFailed> = folderExists,
) {
  const selected = yield* run("/usr/bin/xcode-select", ["-p"]);
  const developer = selected.stdout.trim();
  if (selected.code !== 0 || !developer.endsWith(DEVELOPER))
    return (yield* isFolder(XCODE_APP))
      ? { kind: "not-selected" as const, app: XCODE_APP }
      : { kind: "none" as const };
  const app = developer.slice(0, -DEVELOPER.length);
  if ((yield* run("/usr/bin/xcodebuild", ["-checkFirstLaunchStatus"])).code !== 0)
    return { kind: "first-launch" as const, app };
  const listed = yield* run("/usr/bin/xcrun", ["simctl", "list", "--json", "runtimes"]);
  const runtimes = listed.code === 0 ? availableIosRuntimes(listed.stdout) : undefined;
  if (!runtimes)
    return { kind: "failed" as const, app, detail: `${listed.stderr}${listed.stdout}`.trim() };
  return runtimes.length > 0
    ? { kind: "ready" as const, app }
    : { kind: "no-runtime" as const, app };
});

const folderExists = (path: string) =>
  Effect.tryPromise({ try: () => stat(path), catch: (cause) => new IoFailed({ cause }) }).pipe(
    Effect.map((info) => info.isDirectory()),
    Effect.catch((error) =>
      (error.cause as NodeJS.ErrnoException).code === "ENOENT"
        ? Effect.succeed(false)
        : Effect.andThen(Effect.logWarning(error.message, error), Effect.fail(error)),
    ),
  );

const runtimesSchema = Schema.Struct({
  runtimes: Schema.Array(
    Schema.Struct({
      identifier: Schema.String,
      name: Schema.String,
      version: Schema.String,
      platform: Schema.optionalKey(Schema.String),
      isAvailable: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(500)),
});
export interface IosRuntime {
  identifier: string;
  name: string;
  version: string;
}

/** The iOS runtimes `xcrun simctl list --json runtimes` lists as usable, or
 * undefined when `json` isn't that list. */
export function availableIosRuntimes(json: string): IosRuntime[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  const parsed = Schema.decodeUnknownOption(runtimesSchema)(value);
  if (parsed._tag === "None") return undefined;
  return parsed.value.runtimes
    .filter((runtime) => runtime.platform === "iOS" && runtime.isAvailable)
    .map(({ identifier, name, version }) => ({ identifier, name, version }));
}

/** Has Xcode download and install the newest iOS runtime, about 8 GB. Xcode
 * records it itself: `xcodeState` reads it next. */
export const downloadIos = Effect.fn(function* <R>(run: Run<R>) {
  const { code, stderr } = yield* run("/usr/bin/xcodebuild", ["-downloadPlatform", "iOS"]);
  if (code !== 0) return yield* new IosDownloadFailed({ said: stderr.trim().slice(-2000) });
});
