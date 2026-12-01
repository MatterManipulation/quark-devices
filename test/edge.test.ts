// Node's callbacks reach Devices' run only through its edge: what they hand in
// runs in the run's scope and answers them; once the run has stopped, nothing
// handed in runs, and what was running lets go of what it held.
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { EdgeClosed, makeEdge } from "../src/edge.js";
import { proxyCallbacks } from "../src/hub.js";

/** The hub's three callbacks over a real edge, with a capture that counts who holds it. */
const callbacks = Effect.gen(function* () {
  const held = yield* Ref.make(0);
  const released = yield* Queue.unbounded<void>();
  const warned = yield* Queue.unbounded<string>();
  const edge = yield* makeEdge;
  const options = proxyCallbacks(edge, yield* Effect.scope, {
    warn: (what) => Queue.offer(warned, what),
    mayCapture: (udid) => Effect.succeed(udid === "SIM-UP"),
    simulatorChanged: () => Effect.void,
    rate: () => Effect.void,
    capture: () =>
      Effect.acquireRelease(
        Ref.update(held, (n) => n + 1),
        () =>
          Effect.andThen(
            Ref.update(held, (n) => n - 1),
            Queue.offer(released, undefined),
          ),
      ),
  });
  return { options, edge, held, released, warned };
});

/** What a callback's promise came to. */
const settled = <A>(promise: Promise<A>) =>
  Effect.promise(() =>
    promise.then(
      () => "answered",
      (error: unknown) =>
        error instanceof EdgeClosed
          ? "refused"
          : error instanceof Error
            ? error.message
            : String(error),
    ),
  );

it.effect("a capture, mayCapture and a warning answer their callbacks from the run", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { options, edge, held, released, warned } = yield* callbacks;
      expect(yield* Effect.promise(() => edge.ask(options.mayCapture("SIM-UP")))).toBe(true);
      expect(yield* Effect.promise(() => edge.ask(options.mayCapture("SIM-OFF")))).toBe(false);
      const over = yield* Effect.promise(() => edge.ask(options.androidDevice("R3CN90TEST1")));
      expect(yield* Ref.get(held)).toBe(1);
      over();
      yield* Queue.take(released);
      expect(yield* Ref.get(held)).toBe(0);
      options.refused("GET /api/shell");
      expect(yield* Queue.take(warned)).toBe("GET /api/shell");
    }),
  ),
);

it.effect("a callback after the run has stopped is refused, and runs nothing", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { options, edge, held, warned } = yield* Scope.provide(callbacks, scope);
    yield* Scope.close(scope, Exit.void);
    expect(yield* settled(edge.ask(options.androidDevice("R3CN90TEST1")))).toBe("refused");
    expect(yield* settled(edge.ask(options.mayCapture("SIM-UP")))).toBe("refused");
    options.refused("GET /api/shell");
    expect(yield* Ref.get(held)).toBe(0);
    expect(yield* Queue.size(warned)).toBe(0);
  }),
);

it.effect("a capture held when the run stops is let go, and a release after that is a no-op", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { options, edge, held, released } = yield* Scope.provide(callbacks, scope);
    const over = yield* Effect.promise(() => edge.ask(options.androidDevice("R3CN90TEST1")));
    expect(yield* Ref.get(held)).toBe(1);
    yield* Scope.close(scope, Exit.void);
    expect(yield* Ref.get(held)).toBe(0);
    over();
    expect(yield* Ref.get(held)).toBe(0);
    expect(yield* Queue.size(released)).toBe(1);
  }),
);

it.effect("work still running when the run stops is ended, and its callback refused", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const edge = yield* Scope.provide(makeEdge, scope);
    const started = yield* Deferred.make<void>();
    const answer = edge.ask(Effect.andThen(Deferred.succeed(started, undefined), Effect.never));
    yield* Deferred.await(started);
    yield* Scope.close(scope, Exit.void);
    expect(yield* settled(answer)).toBe("refused");
  }),
);

it.effect("a failure in the run rejects its callback with that failure", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const edge = yield* makeEdge;
      expect(yield* settled(edge.ask(Effect.fail(new Error("no capture"))))).toBe("no capture");
    }),
  ),
);
