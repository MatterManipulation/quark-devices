// Programs Devices runs, each under Matter's `Processes`, which ends a program's
// whole group with the scope it was started in.
import type { MatterFailure } from "@matter/sdk";
import { type Command, type CommandOptions, Processes } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { IoFailed } from "./errors.js";

const inLog = (error: { readonly message: string }) => Effect.logWarning(error.message, error);

/** Puts a failure in Devices' Log with what caused it: its guidance sends the
 * person there, and Matter logs no failure a call answers. Each failure is
 * logged once: one of `io`'s is already there. */
export const logged = <A, E extends { readonly message: string }, R>(
  work: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.tapError(work, (error) => (error instanceof IoFailed ? Effect.void : inLog(error)));

/** Work forked for the run that nobody joins: how it broke, a defect
 * included, goes in Devices' Log before it ends, since nothing else hears it.
 * It ends as it would have. */
export const reported =
  (description: string) =>
  <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.tapCause(work, (cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(description, cause),
    );

/** Work on Devices' own files, for a failure the person hears of. */
export const io = <A>(work: (signal: AbortSignal) => Promise<A>) =>
  Effect.tapError(
    Effect.tryPromise({ try: work, catch: (cause) => new IoFailed({ cause }) }),
    inLog,
  );

/** What a finished program said is kept up to this much; the rest is read and dropped. */
const OUTPUT_MAX = 2_000_000;

/** A program's whole output as bytes, or none when it says more than `max`. */
export const collectBytes = <E>(stream: Stream.Stream<Uint8Array, E>, max: number) =>
  Stream.runFold(
    stream,
    () => ({ chunks: [] as Uint8Array[], size: 0 }),
    (held, chunk) => {
      held.size += chunk.length;
      if (held.size <= max) held.chunks.push(chunk);
      return held;
    },
  ).pipe(Effect.map(({ chunks, size }) => (size <= max ? Buffer.concat(chunks) : undefined)));

export const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.runFold(
    stream,
    () => ({ chunks: [] as Uint8Array[], size: 0 }),
    (held, chunk) => {
      if (held.size < OUTPUT_MAX) held.chunks.push(chunk);
      held.size += chunk.length;
      return held;
    },
  ).pipe(
    Effect.map(({ chunks }) => Buffer.concat(chunks).subarray(0, OUTPUT_MAX).toString("utf8")),
  );

/** How a program that ran to its end went: `code` is none when a signal ended it. */
export interface Ran {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a program to its end, its input closed, and answers what it said. */
export const run = Effect.fn(function* (
  file: string,
  args: readonly string[],
  options?: CommandOptions,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const command = yield* Processes.command(file, args, options);
      // One that has already ended has no input left to close.
      yield* Effect.ignore(command.end);
      const [stdout, stderr, exit] = yield* Effect.all(
        [collect(command.stdout), collect(command.stderr), command.exited],
        { concurrency: 3 },
      );
      return { code: exit.kind === "exited" ? exit.code : null, stdout, stderr } satisfies Ran;
    }),
  );
});

/** `run`, or what stands in for it where the programs themselves aren't the test. */
export type Run<R = Processes> = (
  file: string,
  args: readonly string[],
  options?: CommandOptions,
) => Effect.Effect<Ran, MatterFailure, R>;

/** What a program just started says it is ready with: the first of its lines
 * `read` takes. It fails with `failed` when the program ends first, or doesn't
 * say it `within` that long. Its output is read on in the scope. */
export const announced = <A, E>(
  command: Command,
  read: (line: string) => A | undefined,
  within: Duration.Input,
  failed: (why: string) => E,
) =>
  Effect.gen(function* () {
    const said = yield* Deferred.make<A>();
    yield* command.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => {
        const found = read(line);
        return found === undefined ? Effect.void : Deferred.succeed(said, found);
      }),
      Effect.ignore,
      Effect.forkScoped,
    );
    return yield* Deferred.await(said).pipe(
      Effect.raceFirst(
        Effect.andThen(
          Effect.exit(command.exited),
          Effect.suspend(() => Effect.fail(failed("It stopped as it started."))),
        ),
      ),
      Effect.timeoutOrElse({
        duration: within,
        orElse: () => Effect.fail(failed("It didn't say it was ready in time.")),
      }),
    );
  });

/** The environment variable that holds PATH here: Windows spells it Path, and
 * two spellings in one environment would leave the choice to Node. */
export function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
}
