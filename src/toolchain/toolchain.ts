// Google's Android tools in Devices' data folder: what is installed, the one
// download under way, the emulator Devices makes, and whether this computer
// can run it. Nothing downloads before the person accepts Google's licenses.
import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { MatterFailure } from "@matter/sdk";
import { type Call, Person, Processes, Quark, State } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  DownloadCancelled,
  type downloadErrors,
  type Failing,
  type IoFailed,
  NotOnThisComputer,
} from "../errors.js";
import { KIND_TITLES } from "../kind-titles.js";
import { logged, run } from "../programs.js";
import { devicesService } from "../service.js";
import { type Shared, shared } from "../shared.js";
import { type Avd, listAvds, writeAvd } from "./avd.js";
import {
  type Accel,
  ADB_DEFAULT_PORT,
  accelCheck,
  parseWindowsVirtualization,
  WINDOWS_VIRTUALIZATION_SCRIPT,
} from "./checks.js";
import type { Install } from "./guidance.js";
import { Computer, type Offer, offered, type SystemImage } from "./host.js";
import { archivesLeft, dropOldParts, install, type Progress, totalOf } from "./install.js";
import { licenseCard, licensesFor } from "./licenses.js";
import { androidEnv, type ToolchainPaths, toolchainPaths } from "./paths.js";
import type { Archive } from "./pins.js";
import { EMPTY_TOOLCHAIN, isInstalled, unaccepted, withAccepted, withInstalled } from "./stored.js";

/** The emulator Devices makes the first time, listed before it exists so a
 * Start gets everything it needs. */
const FIRST_EMULATOR: Avd = { name: "phone", displayName: "Android phone" };

export type Part = "tools" | "emulator";
export type GetFailure = Failing<typeof downloadErrors> | MatterFailure;

export interface ToolchainFacts {
  readonly tools: Install;
  /** The adb Devices runs: Google's in its data folder, or where Google makes
   * none, the system's from PATH by its real path, once it has answered. */
  readonly adb: string | undefined;
  /** The emulator and its system image, got together. */
  readonly emulator: Install;
  readonly accel: Accel;
  /** Devices' emulators, the first one before it's made too. */
  readonly profiles: readonly Avd[];
}

export class Toolchain extends Context.Service<
  Toolchain,
  {
    readonly offer: Offer;
    readonly paths: ToolchainPaths;
    /** The environment of every Android program Devices starts. */
    readonly env: Readonly<Record<string, string>>;
    readonly record: Effect.Success<ReturnType<typeof stored>>;
    readonly facts: Effect.Effect<ToolchainFacts>;
    /** The facts now, then each change. */
    readonly changes: Stream.Stream<ToolchainFacts>;
    /** Reads the emulators on disk, and checks once whether they can run here. */
    readonly refresh: Effect.Effect<void, IoFailed | MatterFailure>;
    /** The download that puts `part` in place, which every asker shares. It is
     * reached only this way: for a part still to download, the person accepts
     * Google's licenses first, in the call that asks. */
    readonly get: (
      part: Part,
    ) => Effect.Effect<Shared<void, GetFailure>, NotOnThisComputer | MatterFailure, Call | Person>;
    /** Ends the download under way, keeping what came of it. */
    readonly cancel: Effect.Effect<void>;
  }
>()("@matter/devices/Toolchain") {
  static readonly layer = Layer.effect(Toolchain, make());
}

const stored = () =>
  State.stored(devicesService.toolchain, { file: "toolchain.json", initial: EMPTY_TOOLCHAIN });

function make() {
  return Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    const host = yield* Computer;
    const processes = yield* Processes;
    const offer = offered(host);
    const paths = toolchainPaths(dataDir, host.os);
    const env = androidEnv(paths, ADB_DEFAULT_PORT);
    const record = yield* stored();
    yield* dropOldParts(paths.sdk);
    const folderOf = (archive: Archive) => join(paths.sdk, ...archive.into.split("/"));

    /** Those of `archives` still to download: `file` is what they put there. A
     * record that says installed counts only while the files are there. */
    const leftOf = (archives: readonly Archive[], file: string) =>
      Effect.map(record.get, (saved) =>
        archivesLeft(archives, file, {
          inPlace: (archive) => isInstalled(saved, archive) && existsSync(folderOf(archive)),
          exists: existsSync,
          folderOf,
        }),
      );
    const parts = {
      tools: { archives: offer.tools ? [offer.tools] : [], file: paths.adb },
      emulator: {
        archives: offer.emulator ? [offer.emulator.program, offer.emulator.image.archive] : [],
        file: paths.emulator,
      },
    } satisfies Record<Part, { archives: readonly Archive[]; file: string }>;
    const installedNow = (part: Part): Effect.Effect<Install> =>
      Effect.map(leftOf(parts[part].archives, parts[part].file), (left) =>
        parts[part].archives.length > 0 && left.length === 0
          ? { state: "ready" }
          : { state: "missing", left },
      );

    const profiles = yield* listAvds(paths.avd);
    const facts = yield* SubscriptionRef.make<ToolchainFacts>({
      tools: yield* installedNow("tools"),
      adb: offer.systemAdb ? undefined : paths.adb,
      emulator: yield* installedNow("emulator"),
      accel: { state: "pending" },
      profiles: profiles.length > 0 ? profiles : offer.emulator ? [FIRST_EMULATOR] : [],
    });
    const change = (next: Partial<ToolchainFacts>) =>
      SubscriptionRef.update(facts, (now) => ({ ...now, ...next }));

    const readProfiles = Effect.gen(function* () {
      const made = yield* listAvds(paths.avd);
      yield* change({
        profiles: made.length > 0 ? made : offer.emulator ? [FIRST_EMULATOR] : [],
      });
      return made;
    });
    const checkAccel = Effect.gen(function* () {
      const now = yield* SubscriptionRef.get(facts);
      if (now.emulator.state !== "ready" || now.accel.state !== "pending") return;
      const checked = yield* accelCheck(run, paths.emulator, env);
      if (checked.state === "ok" || host.os !== "windows") return yield* change({ accel: checked });
      // Windows' emulator reports its driver missing whatever is off: Windows says which.
      const said = yield* run(windowsPowerShell(), [
        "-NoProfile",
        "-Command",
        WINDOWS_VIRTUALIZATION_SCRIPT,
      ]);
      yield* change({
        accel: {
          ...checked,
          windows: parseWindowsVirtualization(said.code === 0 ? said.stdout : ""),
        },
      });
    }).pipe(Effect.provideService(Processes, processes));

    /** Where Google makes no adb: the system's, found again until it answers
     * `adb version`, so one installed meanwhile needs no restart. */
    const findSystemAdb = Effect.gen(function* () {
      if (!offer.systemAdb || (yield* SubscriptionRef.get(facts)).tools.state === "ready") return;
      const adb = onPath("adb");
      if (!adb) return yield* change({ tools: { state: "missing", left: [] }, adb: undefined });
      const answered = yield* run(adb, ["version"]).pipe(
        Effect.map((said) => said.code === 0),
        Effect.catch((error) => Effect.as(Effect.logWarning("adb didn't start", error), false)),
        // Devices' start waits on it: one that hangs is one that didn't answer.
        Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }),
      );
      yield* change({
        adb,
        tools: answered
          ? { state: "ready" }
          : {
              state: "failed",
              message: `The adb at ${adb} didn't answer \`adb version\`.`,
              guidance: "Reinstall adb, then check again.",
            },
      });
    }).pipe(Effect.provideService(Processes, processes));
    // Looked for before anything reads the facts: until then its adb would read
    // as missing, and Matter would offer "Install adb" where adb is installed.
    // `adb version` starts no server: the link still waits for a window or a list.
    yield* findSystemAdb;

    /** A part's failure shows on its guidance line, whichever step of getting it failed. */
    const shownOn =
      (part: Part) =>
      <A, E extends GetFailure, R>(work: Effect.Effect<A, E, R>) =>
        Effect.tapError(work, (error) =>
          change({
            [part]: {
              state: "failed",
              message: error.message,
              ...(error.guidance ? { guidance: error.guidance } : {}),
            },
          }),
        );

    /** Downloads what `part` still lacks, its progress in the facts. Cancelled,
     * it keeps what came and offers the rest again. */
    const download = (part: Part) =>
      Effect.gen(function* () {
        const left = yield* leftOf(parts[part].archives, parts[part].file);
        const installing = (progress: Progress) =>
          change({ [part]: { state: "installing", left, progress } });
        // Cancel shows at once, before Google has answered.
        yield* installing({ done: 0, total: totalOf(left) });
        yield* Effect.scoped(
          Effect.gen(function* () {
            // The transfer reports from Node's streams: the newest count is all that's shown.
            const ticks = yield* Queue.sliding<Progress>(1);
            yield* Stream.fromQueue(ticks).pipe(Stream.runForEach(installing), Effect.forkScoped);
            yield* install(paths.sdk, left, {
              progress: (progress) => Queue.offerUnsafe(ticks, progress),
              installed: (archive) =>
                Effect.flatMap(record.get, (saved) => record.set(withInstalled(saved, archive))),
            });
          }),
        );
        yield* change({ [part]: { state: "ready" } });
      }).pipe(
        shownOn(part),
        Effect.onInterrupt(() =>
          Effect.flatMap(installedNow(part), (now) => change({ [part]: now })),
        ),
      );

    /** Makes Devices' first emulator from `image` unless one is there, and
     * checks that this computer can run it. */
    const firstProfile = (image: SystemImage) =>
      Effect.gen(function* () {
        if ((yield* readProfiles).length === 0) {
          yield* logged(writeAvd(paths.avd, { ...FIRST_EMULATOR, image }));
          yield* readProfiles;
        }
        // Checked again only after a check that failed: the person may have
        // turned virtualization on since.
        if ((yield* SubscriptionRef.get(facts)).accel.state === "failed")
          yield* change({ accel: { state: "pending" } });
        yield* checkAccel;
      });

    const cancelled = () => new DownloadCancelled();
    const tools = yield* shared<void, GetFailure, never>(
      Effect.gen(function* () {
        if ((yield* SubscriptionRef.get(facts)).tools.state !== "ready") yield* download("tools");
      }),
      cancelled,
    );
    const emulator = yield* shared<void, GetFailure, never>(
      Effect.gen(function* () {
        const image = offer.emulator?.image;
        if (!image) return;
        yield* tools.join;
        if ((yield* SubscriptionRef.get(facts)).emulator.state !== "ready")
          yield* download("emulator");
        yield* firstProfile(image).pipe(shownOn("emulator"));
      }),
      cancelled,
    );
    const jobs = { tools, emulator };

    /** The person accepts each of Google's licenses once, and again when its
     * text changes. Two who need it at once are asked once: the second waits
     * for the first's answer. */
    const asking = Semaphore.makeUnsafe(1);
    const accept = asking.withPermit(
      Effect.gen(function* () {
        const ids = unaccepted(yield* record.get, licensesFor(offer));
        if (ids.length === 0) return;
        yield* Person.confirm(licenseCard(ids));
        yield* record.set(withAccepted(yield* record.get, ids));
      }),
    );

    return Toolchain.of({
      offer,
      paths,
      env,
      record,
      facts: SubscriptionRef.get(facts),
      changes: SubscriptionRef.changes(facts),
      refresh: findSystemAdb.pipe(Effect.andThen(readProfiles), Effect.andThen(checkAccel)),
      get: Effect.fn(function* (part) {
        if (parts[part].archives.length === 0)
          return yield* new NotOnThisComputer({
            what: part === "tools" ? "Google's Android tools" : KIND_TITLES.emulator,
          });
        if ((yield* SubscriptionRef.get(facts))[part].state !== "ready") yield* accept;
        return jobs[part];
      }),
      cancel: Effect.all([emulator.cancel, tools.cancel], { discard: true }),
    });
  });
}

/** The first program `name` on PATH, by its real path. */
function onPath(name: string): string | undefined {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!folder) continue;
    try {
      const file = realpathSync(join(folder, name));
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // Not in this folder, or not a program: the next folder is looked in.
    }
  }
  return undefined;
}

const windowsPowerShell = () =>
  join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
