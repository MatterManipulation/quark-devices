// Stand-ins for the programs Devices starts, so its owners are tested without
// adb, an emulator or Xcode: each says what the test has it say, and ends when
// the test or its scope ends it.
import { type Command, type CommandOptions, Processes } from "@matter/sdk/backend";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

const encoder = new TextEncoder();
const exited = (code: number) => ({ kind: "exited" as const, code });
const noInput = () => Effect.die(new Error("Devices' test programs don't read stdin."));

/** A program that printed `said` and ended with `code`. */
export const ended = (
  said: { stdout?: string | Uint8Array; stderr?: string; code?: number } = {},
): Command => ({
  // A stand-in has no process of its own: any number does.
  pid: 0,
  write: noInput,
  end: Effect.void,
  stop: Effect.void,
  stdout: Stream.make(
    typeof said.stdout === "object" ? said.stdout : encoder.encode(said.stdout ?? ""),
  ),
  stderr: Stream.make(encoder.encode(said.stderr ?? "")),
  exited: Effect.succeed(exited(said.code ?? 0)),
});

export interface Running {
  readonly command: Effect.Effect<Command, never, Scope.Scope>;
  readonly print: (said: string | Uint8Array) => Effect.Effect<void>;
  readonly exit: (code?: number) => Effect.Effect<void>;
  /** Whether it has ended, by the test or with its scope. */
  readonly ended: Effect.Effect<boolean>;
  /** Once it has ended. */
  readonly gone: Effect.Effect<void>;
}
/** A program that runs until the test has it exit, or the scope it was started
 * in closes, printing what the test sends. */
export const running = Effect.gen(function* (): Effect.fn.Return<Running> {
  const out = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const done = yield* Deferred.make<ReturnType<typeof exited>>();
  const exit = (code = 0) =>
    Effect.andThen(Queue.end(out), Deferred.succeed(done, exited(code))).pipe(Effect.asVoid);
  return {
    command: Effect.acquireRelease(
      Effect.succeed<Command>({
        pid: 0,
        write: noInput,
        end: Effect.void,
        // Ended now, as Matter's stop ends a program.
        stop: exit(137),
        stdout: Stream.fromQueue(out),
        stderr: Stream.empty,
        exited: Deferred.await(done),
      }),
      () => exit(137),
    ),
    print: (said) =>
      Effect.asVoid(Queue.offer(out, typeof said === "object" ? said : encoder.encode(said))),
    exit,
    ended: Deferred.isDone(done),
    gone: Effect.asVoid(Deferred.await(done)),
  };
});

export interface Started {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: CommandOptions | undefined;
}
export type Program = Command | Effect.Effect<Command, never, Scope.Scope>;

/** Matter's `Processes`, answering each start with what `start` gives for it. */
export const programs = (start: (started: Started) => Program) =>
  Layer.succeed(
    Processes,
    Processes.of({
      command: (file, args, options) => {
        const program = start({ file, args, options });
        return Effect.isEffect(program) ? program : Effect.succeed(program);
      },
      pty: () => Effect.die(new Error("No test starts a terminal")),
    }),
  );
