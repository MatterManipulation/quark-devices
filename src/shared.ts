// Work that runs once for everyone who asks while it runs, in the run's scope:
// a download goes on when the window that began it closes, and a second ask
// joins it rather than starting another.
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

export interface Shared<A, E> {
  /** Starts it unless it runs, without waiting for it. */
  readonly begin: Effect.Effect<void>;
  /** Its outcome: of the run under way, or of one started now. */
  readonly join: Effect.Effect<A, E>;
  /** Ends the run under way, whose askers fail with `cancelled`, and waits
   * until it has settled. */
  readonly cancel: Effect.Effect<void>;
}

interface Going<A, E> {
  readonly done: Deferred.Deferred<A, E>;
  readonly stop: Deferred.Deferred<void>;
}

export const shared = <A, E, R>(
  work: Effect.Effect<A, E, R>,
  cancelled: () => E,
): Effect.Effect<Shared<A, E>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const made = yield* Effect.context<R | Scope.Scope>();
    const going = yield* Ref.make<Going<A, E> | undefined>(undefined);
    const started = Effect.gen(function* () {
      const mine: Going<A, E> = {
        done: yield* Deferred.make<A, E>(),
        stop: yield* Deferred.make<void>(),
      };
      const run = yield* Ref.modify(going, (now) => [now ?? mine, now ?? mine] as const);
      if (run !== mine) return run;
      yield* Effect.raceFirst(
        work,
        Deferred.await(mine.stop).pipe(
          Effect.andThen(Effect.suspend(() => Effect.fail(cancelled()))),
        ),
      ).pipe(
        Effect.onExit((exit) =>
          Ref.set(going, undefined).pipe(Effect.andThen(Deferred.done(mine.done, exit))),
        ),
        Effect.provideContext(made),
        Effect.forkIn(Context.get(made, Scope.Scope)),
      );
      return mine;
    }).pipe(Effect.uninterruptible);
    return {
      begin: Effect.asVoid(started),
      join: Effect.flatMap(started, (run) => Deferred.await(run.done)),
      cancel: Effect.gen(function* () {
        const run = yield* Ref.get(going);
        if (!run) return;
        yield* Deferred.succeed(run.stop, undefined);
        yield* Effect.exit(Deferred.await(run.done));
      }),
    };
  });
