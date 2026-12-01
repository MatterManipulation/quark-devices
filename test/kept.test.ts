// A program kept for the run: one start for everyone who asks, and another
// only once that one has gone.
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { keep } from "../src/kept.js";

/** A resource whose acquisitions and releases are counted, and which the test ends. */
const resource = Effect.gen(function* () {
  const acquired = yield* Ref.make(0);
  const released = yield* Ref.make(0);
  const gone = yield* Ref.make(yield* Deferred.make<void>());
  const kept = yield* keep({
    acquire: Effect.acquireRelease(
      Effect.gen(function* () {
        yield* Effect.yieldNow;
        yield* Ref.set(gone, yield* Deferred.make<void>());
        return yield* Ref.updateAndGet(acquired, (count) => count + 1);
      }),
      () => Ref.update(released, (count) => count + 1),
    ),
    ended: () => Effect.flatMap(Ref.get(gone), Deferred.await),
  });
  const endItself = Effect.flatMap(Ref.get(gone), (now) => Deferred.succeed(now, undefined));
  return { kept, acquired, released, endItself };
});

it.effect("asks that arrive together share one start, and it is started again once it ended", () =>
  Effect.gen(function* () {
    const { kept, released, endItself } = yield* resource;
    expect(yield* Effect.all([kept.get, kept.get, kept.get], { concurrency: 3 })).toEqual([
      1, 1, 1,
    ]);
    expect(yield* kept.status).toEqual({ state: "running", value: 1 });
    yield* endItself;
    yield* Effect.yieldNow;
    expect(yield* kept.status).toEqual({ state: "ended" });
    expect(yield* Ref.get(released)).toBe(1);
    expect(yield* kept.get).toBe(2);
  }),
);

it.effect("ending it releases what it holds, and the next ask starts another", () =>
  Effect.gen(function* () {
    const { kept, released } = yield* resource;
    yield* kept.get;
    yield* kept.end;
    expect(yield* kept.status).toEqual({ state: "idle" });
    expect(yield* Ref.get(released)).toBe(1);
    expect(yield* kept.get).toBe(2);
    expect(yield* Ref.get(released)).toBe(1);
  }),
);

it.effect(
  "a start that fails says why, once, to everyone who asked during it, and holds nothing",
  () =>
    Effect.gen(function* () {
      const tries = yield* Ref.make(0);
      const released = yield* Ref.make(0);
      const fail = yield* Deferred.make<void>();
      const kept = yield* keep({
        acquire: Effect.addFinalizer(() => Ref.update(released, (count) => count + 1)).pipe(
          Effect.andThen(Ref.update(tries, (count) => count + 1)),
          Effect.andThen(Deferred.await(fail)),
          Effect.andThen(Effect.fail("no port" as const)),
        ),
        ended: () => Effect.never,
      });
      const asking = yield* Effect.forkScoped(
        Effect.all([Effect.flip(kept.get), Effect.flip(kept.get)], { concurrency: 2 }),
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(fail, undefined);
      expect(yield* Fiber.join(asking)).toEqual(["no port", "no port"]);
      // The second asker heard the first start's failure: it didn't try again.
      expect(yield* Ref.get(tries)).toBe(1);
      expect(yield* kept.status).toEqual({ state: "failed", error: "no port" });
      expect(yield* Ref.get(released)).toBe(1);
    }),
);

it.effect(
  "an asker that leaves while it starts holds nothing, and whoever joined starts it again",
  () =>
    Effect.gen(function* () {
      const released = yield* Ref.make(0);
      const started = yield* Deferred.make<void>();
      const kept = yield* keep({
        acquire: Effect.addFinalizer(() => Ref.update(released, (count) => count + 1)).pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Effect.never),
        ),
        ended: () => Effect.never,
      });
      const asking = yield* Effect.forkScoped(kept.get);
      yield* Deferred.await(started);
      expect(yield* kept.status).toEqual({ state: "starting" });
      // Another who joined that start asks again once its asker has left.
      const joined = yield* Effect.forkScoped(kept.get);
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(asking);
      expect(yield* Ref.get(released)).toBe(1);
      yield* Effect.yieldNow;
      expect(yield* kept.status).toEqual({ state: "starting" });
      yield* Fiber.interrupt(joined);
      expect(yield* kept.status).toEqual({ state: "idle" });
      expect(yield* Ref.get(released)).toBe(2);
    }),
);

it.effect("the next one starts only once the one before has let go of all it held", () =>
  Effect.gen(function* () {
    const acquired = yield* Ref.make(0);
    const letGo = yield* Deferred.make<void>();
    const kept = yield* keep({
      acquire: Effect.acquireRelease(
        Ref.updateAndGet(acquired, (count) => count + 1),
        () => Deferred.await(letGo),
      ),
      ended: () => Effect.void,
    });
    // It ends by itself at once, and is slow to let go.
    expect(yield* kept.get).toBe(1);
    yield* Effect.yieldNow;
    expect(yield* kept.status).toEqual({ state: "ended" });
    const next = yield* Effect.forkScoped(kept.get);
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    const before = yield* Ref.get(acquired);
    // Let go whatever was found, so a broken order fails here instead of hanging.
    yield* Deferred.succeed(letGo, undefined);
    expect(before).toBe(1);
    expect(yield* Fiber.join(next)).toBe(2);
  }),
);

it.effect("an asker interrupted the moment it claims a start leaves no start behind", () =>
  Effect.gen(function* () {
    // Small budgets between yields, and a varying run-up, put the interrupt at
    // every step of an ask.
    for (const budget of [64, 128])
      for (let runUp = 0; runUp < 64; runUp++)
        yield* Effect.scoped(
          Effect.gen(function* () {
            const kept = yield* keep({ acquire: Effect.never, ended: () => Effect.never });
            const asker = yield* Deferred.make<Fiber.Fiber<never>>();
            const interrupting = yield* Effect.forkScoped(
              kept.changes.pipe(
                Stream.filter((status) => status.state === "starting"),
                Stream.runHead,
                Effect.andThen(Deferred.await(asker)),
                Effect.flatMap(Fiber.interrupt),
              ),
            );
            const asking = yield* Effect.forkScoped(
              Effect.gen(function* () {
                for (let step = 0; step < runUp; step++) yield* Effect.sync(() => undefined);
                return yield* kept.get;
              }),
            );
            yield* Deferred.succeed(asker, asking);
            yield* Fiber.join(interrupting);
            expect(yield* kept.status, `budget ${budget}, run-up ${runUp}`).toEqual({
              state: "idle",
            });
          }).pipe(Effect.provideService(References.MaxOpsBeforeYield, budget)),
        );
  }),
);

it.effect("a cleanup that breaks while it ends still tells those waiting on it", () =>
  Effect.gen(function* () {
    const acquired = yield* Ref.make(0);
    const letGo = yield* Deferred.make<void>();
    const kept = yield* keep({
      acquire: Effect.acquireRelease(
        Ref.updateAndGet(acquired, (count) => count + 1),
        (count) =>
          count === 1 ? Effect.andThen(Deferred.await(letGo), Effect.die("it broke")) : Effect.void,
      ),
      ended: () => Effect.never,
    });
    expect(yield* kept.get).toBe(1);
    const now = { startImmediately: true };
    const ending = yield* Effect.forkScoped(Effect.exit(kept.end), now);
    // While it lets go, another End and an ask wait on it.
    const alsoEnding = yield* Effect.forkScoped(Effect.exit(kept.end), now);
    const asking = yield* Effect.forkScoped(kept.get, now);
    yield* Deferred.succeed(letGo, undefined);
    const ended = yield* Fiber.join(ending);
    expect(Exit.isFailure(ended) && Cause.squash(ended.cause)).toBe("it broke");
    // Told as it was let go, before its End answered: both hear how it went.
    const told = alsoEnding.pollUnsafe();
    expect(told && Exit.isSuccess(told) && Exit.isFailure(told.value)).toBe(true);
    expect(yield* Fiber.join(asking)).toBe(2);
  }),
);

it.effect("a cleanup that breaks after a failed start still settles that start", () =>
  Effect.gen(function* () {
    const go = yield* Deferred.make<void>();
    const kept = yield* keep({
      acquire: Effect.acquireRelease(Effect.void, () => Effect.die("it broke")).pipe(
        Effect.andThen(Deferred.await(go)),
        Effect.andThen(Effect.fail("no device")),
      ),
      ended: () => Effect.never,
    });
    const now = { startImmediately: true };
    const asking = yield* Effect.forkScoped(Effect.exit(kept.get), now);
    const joined = yield* Effect.forkScoped(Effect.flip(kept.get), now);
    yield* Deferred.succeed(go, undefined);
    const asked = yield* Fiber.join(asking);
    expect(Exit.isFailure(asked) && Cause.hasDies(asked.cause)).toBe(true);
    expect(yield* kept.status).toEqual({ state: "failed", error: "no device" });
    expect(yield* Fiber.join(joined)).toBe("no device");
  }),
);

it.effect("ending the run lets go of what the one running holds", () =>
  Effect.gen(function* () {
    const released = yield* Ref.make(0);
    const run = yield* Scope.make();
    const kept = yield* keep({
      acquire: Effect.acquireRelease(Effect.succeed(1), () =>
        Ref.update(released, (count) => count + 1),
      ),
      ended: () => Effect.never,
    }).pipe(Scope.provide(run));
    yield* kept.get;
    yield* Scope.close(run, Exit.void);
    expect(yield* Ref.get(released)).toBe(1);
  }),
);

it.effect("a cleanup that breaks as it ends by itself is in the Log", () =>
  Effect.gen(function* () {
    const logged: Cause.Cause<unknown>[] = [];
    yield* Effect.gen(function* () {
      // It ends by itself a second on; letting it go then breaks.
      const kept = yield* keep({
        acquire: Effect.acquireRelease(Effect.succeed(1), () => Effect.die("it broke")),
        ended: () => Effect.sleep("1 second"),
      });
      yield* kept.get;
      yield* TestClock.adjust("1 second");
      expect(yield* kept.status).toEqual({ state: "ended" });
      expect(logged.map((cause) => Cause.squash(cause))).toContain("it broke");
    }).pipe(Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])));
  }),
);
