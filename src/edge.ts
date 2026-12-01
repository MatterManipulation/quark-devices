// Node's callbacks (the proxy's HTTP server) reach Devices' run only through an
// edge. A callback hands its work in and is answered through a promise; a fiber
// in the run's scope runs the work and settles it. No Effect is run outside
// Matter's runtime. Once the run's scope closes, work still waiting or running
// is refused, and anything handed in later is refused at once.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";

/** What a callback is told once Devices has stopped. */
export class EdgeClosed extends Error {
  constructor() {
    super("Devices has stopped");
  }
}

export interface Edge {
  /** Runs `work` in the run and answers with its value or its failure. */
  readonly ask: <A, E>(work: Effect.Effect<A, E>) => Promise<A>;
  /** Hands `work` to the run with no answer: what it does is its own to say. */
  readonly tell: (work: Effect.Effect<void>) => void;
}

interface Handed {
  readonly work: Effect.Effect<unknown, unknown>;
  readonly settle: (exit: Exit.Exit<unknown, unknown>) => void;
}

const closed = (handed: Handed) => handed.settle(Exit.interrupt());

/** The run's edge, for as long as the scope it is made in. */
export const makeEdge: Effect.Effect<Edge, never, Scope.Scope> = Effect.gen(function* () {
  const handed = yield* Queue.unbounded<Handed, Cause.Done>();
  const scope = yield* Effect.scope;
  // Each piece of work runs in the run's scope, so closing it ends what's running.
  yield* Queue.take(handed).pipe(
    Effect.flatMap((each) =>
      Effect.forkIn(
        Effect.onExit(each.work, (exit) => Effect.sync(() => each.settle(exit))),
        scope,
      ),
    ),
    Effect.forever,
    Effect.ignore,
    Effect.forkScoped,
  );
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* Queue.end(handed);
      for (const left of yield* Queue.clear(handed)) closed(left);
    }),
  );
  const hand = (each: Handed) => {
    if (!Queue.offerUnsafe(handed, each)) closed(each);
  };
  return {
    ask: <A, E>(work: Effect.Effect<A, E>) =>
      new Promise<A>((resolve, reject) =>
        hand({
          work,
          settle: (exit) => {
            if (Exit.isSuccess(exit)) return resolve(exit.value as A);
            reject(
              Cause.hasInterruptsOnly(exit.cause) ? new EdgeClosed() : Cause.squash(exit.cause),
            );
          },
        }),
      ),
    tell: (work) => hand({ work, settle: () => {} }),
  };
});
