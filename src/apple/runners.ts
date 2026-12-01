// agent-device's iOS test runners: xcodebuild in a process group of its own,
// which outlives the daemon Matter ends with Devices. agent-device records each
// in a lease file, in a folder Devices names, so Devices ends them itself. A
// runner is signalled only when two things that don't depend on each other
// say it is the one its lease names.
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IoFailed } from "../errors.js";
import { io, type Run } from "../programs.js";

const LeaseSchema = Schema.Struct({
  runnerPid: Schema.Int.check(Schema.isGreaterThan(1)),
  /** As `startToken` writes it, which is how agent-device records it. */
  runnerStartTime: Schema.String.check(Schema.isMinLength(1)),
  /** The daemon that leased it. */
  ownerPid: Schema.Int,
  createdAtMs: Schema.Finite,
});
export interface Lease extends Schema.Schema.Type<typeof LeaseSchema> {
  readonly file: string;
}

/** The runners leased in `dir`; a file that isn't a lease is left out. */
export const leases = (dir: string) =>
  Effect.gen(function* () {
    const names = yield* Effect.tryPromise({
      try: () => readdir(dir),
      catch: (cause) => new IoFailed({ cause }),
    }).pipe(Effect.orElseSucceed(() => [] as string[]));
    const found: Lease[] = [];
    for (const name of names.filter((each) => each.endsWith(".json"))) {
      const file = join(dir, name);
      const lease = yield* Effect.tryPromise({
        try: () => readFile(file, "utf8"),
        catch: (cause) => new IoFailed({ cause }),
      }).pipe(
        Effect.map((text) => Schema.decodeUnknownOption(Schema.fromJsonString(LeaseSchema))(text)),
        Effect.orElseSucceed(() => undefined),
      );
      if (lease?._tag === "Some") found.push({ ...lease.value, file });
    }
    return found;
  });

/** Sends a signal to a process group. Tests record what it's asked instead:
 * a mistake here reaches the machine's own programs. */
export type Signal = (group: number) => void;
export const killGroup: Signal = (group) => {
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // Gone already.
  }
};

/** `ps` says a start in the caller's words and zone: read in these. */
const PINNED = { env: { LC_ALL: "C", TZ: "UTC" } };
const LSTART = /^[A-Za-z]{3} ([A-Za-z]{3} +\d{1,2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/;
/** A process's start, as agent-device 0.21.42 writes it: `posix:` and its
 * milliseconds. None for anything else `ps` says. */
const startToken = (lstart: string): string | undefined => {
  const [, day, time, year] = LSTART.exec(lstart.trim()) ?? [];
  const at = Date.parse(`${day} ${year} ${time} UTC`);
  return Number.isNaN(at) ? undefined : `posix:${at}`;
};

/** Whether the process `lease` names is still the runner it leased: xcodebuild,
 * started at the moment the lease records. A process ID reused since is not. */
const stillLeased = <R>(lease: Lease, run: Run<R>) =>
  Effect.gen(function* () {
    const pid = String(lease.runnerPid);
    const [started, command] = yield* Effect.all([
      run("/bin/ps", ["-o", "lstart=", "-p", pid], PINNED),
      run("/bin/ps", ["-o", "command=", "-p", pid]),
    ]);
    return (
      started.code === 0 &&
      startToken(started.stdout) === lease.runnerStartTime &&
      command.stdout.includes("xcodebuild")
    );
  });

/** Before the daemon starts: ends the runners an earlier run left, each only
 * while it is still xcodebuild started at the moment its lease says, and
 * clears their leases. */
export const reapRunners = <R>(dir: string, run: Run<R>, signal: Signal = killGroup) =>
  Effect.gen(function* () {
    for (const lease of yield* leases(dir)) {
      if (yield* stillLeased(lease, run)) signal(lease.runnerPid);
      yield* io(() => rm(lease.file, { force: true }));
    }
  });

/** As the daemon ends: ends the runners it leased in this run, those whose
 * lease names it and was written after it started, each only while it is
 * still the runner its lease names. A runner keeps nothing worth a gentler end. */
export const endRunners = <R>(
  dir: string,
  daemon: { readonly pid: number; readonly since: number },
  run: Run<R>,
  signal: Signal = killGroup,
) =>
  Effect.gen(function* () {
    for (const lease of yield* leases(dir))
      if (
        lease.ownerPid === daemon.pid &&
        lease.createdAtMs >= daemon.since &&
        (yield* stillLeased(lease, run))
      )
        signal(lease.runnerPid);
  });
