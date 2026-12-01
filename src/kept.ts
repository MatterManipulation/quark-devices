// A program Devices keeps for the run and shares: adb's link, the device view,
// agent-device's daemon. It starts when first asked for, everyone who asks
// shares the one, and when it ends, by itself or because it was asked to, the
// next ask starts another, once all the one before held has been let go. What
// it holds lives in a scope of its own, so ending it ends all of it.
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { reported } from "./programs.js";

/** Where the one kept is: `failed` didn't start, `ended` was up and went by
 * itself, `idle` was never asked for or was ended on purpose. */
export type Status<A, E> =
  | { readonly state: "idle" }
  | { readonly state: "starting" }
  | { readonly state: "running"; readonly value: A }
  | { readonly state: "failed"; readonly error: E }
  | { readonly state: "ended" };

export interface Kept<A, E> {
  /** The one running, started first if none is. Asks that arrive while it
   * starts share that start, and its failure. */
  readonly get: Effect.Effect<A, E>;
  /** Ends the one running and what it holds, after a start under way. */
  readonly end: Effect.Effect<void>;
  readonly status: Effect.Effect<Status<A, E>>;
  /** Its status now, then each new one. */
  readonly changes: Stream.Stream<Status<A, E>>;
}

/** A start's outcome for those who joined it: none when whoever began it left
 * before it finished, and they ask again. */
type Start<A, E> = Deferred.Deferred<Option.Option<A>, E>;
type Held<A, E> =
  | Exclude<Status<A, E>, { state: "starting" | "running" }>
  | { readonly state: "starting"; readonly start: Start<A, E> }
  | { readonly state: "running"; readonly value: A; readonly scope: Scope.Closeable }
  /** Letting go of what it held: whoever asks next waits for `gone`, which
   * says how the letting go went. */
  | {
      readonly state: "ending";
      readonly as: "idle" | "ended";
      readonly gone: Deferred.Deferred<void>;
    };

const shown = <A, E>(held: Held<A, E>): Status<A, E> => {
  switch (held.state) {
    case "running":
      return { state: "running", value: held.value };
    case "starting":
      return { state: "starting" };
    case "ending":
      return { state: held.as };
    default:
      return held;
  }
};

/**
 * Keeps what `acquire` makes. `ended` finishes once that has ended by itself.
 * It is acquired with what its maker had, never as the call that happened to
 * ask first.
 */
export const keep = <A, E, R>(options: {
  readonly acquire: Effect.Effect<A, E, R | Scope.Scope>;
  readonly ended: (value: A) => Effect.Effect<unknown>;
}): Effect.Effect<Kept<A, E>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const made = yield* Effect.context<R | Scope.Scope>();
    const owner = Context.get(made, Scope.Scope);
    const held = yield* SubscriptionRef.make<Held<A, E>>({ state: "idle" });
    const set = (next: Held<A, E>) => SubscriptionRef.set(held, next);

    /** Lets go of the one that ran in `scope`, unless another took its place.
     * Begun, it finishes: the next one starts only when this one's programs
     * are gone, so the two never run side by side. A cleanup that breaks
     * still settles it, then breaks this and every End waiting on it. */
    const leave = (scope: Scope.Closeable, as: "idle" | "ended") =>
      Effect.gen(function* () {
        const gone = yield* Deferred.make<void>();
        const mine = yield* SubscriptionRef.modify(held, (now) =>
          now.state === "running" && now.scope === scope
            ? [true, { state: "ending", as, gone } as Held<A, E>]
            : [false, now],
        );
        if (!mine) return;
        yield* Scope.close(scope, Exit.void).pipe(
          Effect.onExit((closed) =>
            Effect.andThen(set({ state: as }), Deferred.done(gone, closed)),
          ),
        );
      }).pipe(Effect.uninterruptible);

    /** Closes the scope of a start that didn't run, then settles it however
     * the closing went: a cleanup that breaks still breaks the asker, after. */
    const unstarted = (
      scope: Scope.Closeable,
      exit: Exit.Exit<unknown, unknown>,
      settle: Effect.Effect<unknown>,
    ) => Scope.close(scope, exit).pipe(Effect.ensuring(settle));
    /** Runs the start this asker claimed, and tells those who joined it how it
     * went. `restore` is the asker's own interruptibility: only the acquiring
     * can be interrupted, never the bookkeeping around it. */
    const begin = (
      start: Start<A, E>,
      restore: <B, F, S>(work: Effect.Effect<B, F, S>) => Effect.Effect<B, F, S>,
    ) =>
      Effect.gen(function* () {
        const scope = yield* Scope.fork(owner);
        const exit = yield* options.acquire.pipe(
          Effect.provideContext(Context.add(made, Scope.Scope, scope)),
          Effect.result,
          restore,
          Effect.exit,
        );
        if (Exit.isFailure(exit)) {
          // Its asker left, or it broke: nothing failed that could be said.
          yield* unstarted(
            scope,
            exit,
            Effect.andThen(set({ state: "idle" }), Deferred.succeed(start, Option.none())),
          );
          return yield* Effect.failCause(exit.cause);
        }
        if (Result.isFailure(exit.value)) {
          const error = exit.value.failure;
          yield* unstarted(
            scope,
            Exit.void,
            Effect.andThen(set({ state: "failed", error }), Deferred.fail(start, error)),
          );
          return yield* Effect.fail(error);
        }
        const value = exit.value.success;
        yield* set({ state: "running", value, scope });
        yield* Deferred.succeed(start, Option.some(value));
        yield* options
          .ended(value)
          .pipe(
            Effect.andThen(leave(scope, "ended")),
            reported("Devices couldn't let go of a program that ended"),
            Effect.forkIn(owner),
          );
        return value;
      });

    // Claiming a start and running it are one uninterruptible step: an asker
    // interrupted between the two would leave a start nobody runs, and every
    // later ask waiting on it.
    const get: Effect.Effect<A, E> = Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const mine: Start<A, E> = yield* Deferred.make<Option.Option<A>, E>();
        const now = yield* SubscriptionRef.modify(held, (now) =>
          now.state === "running" || now.state === "starting" || now.state === "ending"
            ? [now, now]
            : [undefined, { state: "starting", start: mine } as Held<A, E>],
        );
        if (!now) return yield* begin(mine, restore);
        if (now.state === "running") return now.value;
        if (now.state === "ending") {
          // However its letting go went, this ask starts the next one.
          yield* restore(Effect.exit(Deferred.await(now.gone)));
          return yield* restore(get);
        }
        const joined = yield* restore(Deferred.await(now.start));
        return Option.isSome(joined) ? joined.value : yield* restore(get);
      }),
    );
    const end: Effect.Effect<void> = Effect.gen(function* () {
      const now = yield* SubscriptionRef.get(held);
      if (now.state === "running") return yield* leave(now.scope, "idle");
      if (now.state === "ending") return yield* Deferred.await(now.gone);
      if (now.state !== "starting") return;
      yield* Effect.exit(Deferred.await(now.start));
      yield* end;
    });

    return {
      get,
      end,
      status: SubscriptionRef.get(held).pipe(Effect.map(shown)),
      changes: SubscriptionRef.changes(held).pipe(Stream.map(shown)),
    };
  });
