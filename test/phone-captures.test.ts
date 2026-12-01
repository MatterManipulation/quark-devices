// A phone's capture ends a minute after its last use, and only then.
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import { CAPTURE_GRACE, phoneCaptures } from "../src/phone-captures.js";

/** One use of a phone's screen, and how to say it's over. */
const use = (captures: Effect.Success<ReturnType<typeof phoneCaptures>>, serial: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    yield* Scope.provide(captures.use(serial), scope);
    return Scope.close(scope, Exit.void);
  });

it.effect("a phone's capture ends only once its last use has been over for the whole wait", () =>
  Effect.gen(function* () {
    const ended = yield* Ref.make<string[]>([]);
    const captures = yield* phoneCaptures({
      isPhone: (serial) => Effect.succeed(serial === "test-phone"),
      end: (serial) => Ref.update(ended, (held) => [...held, serial]),
    });
    const stream = yield* use(captures, "test-phone");
    const read = yield* use(captures, "test-phone");
    yield* stream;
    yield* TestClock.adjust(CAPTURE_GRACE);
    expect(yield* Ref.get(ended)).toEqual([]);
    yield* read;
    yield* TestClock.adjust("59 seconds");
    expect(yield* Ref.get(ended)).toEqual([]);
    // A use in the last second starts the wait over.
    yield* yield* use(captures, "test-phone");
    yield* TestClock.adjust("59 seconds");
    expect(yield* Ref.get(ended)).toEqual([]);
    yield* TestClock.adjust("1 second");
    expect(yield* Ref.get(ended)).toEqual(["test-phone"]);
  }),
);

it.effect("a use that comes while the capture is ending waits until it has ended", () =>
  Effect.gen(function* () {
    const ending = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const captures = yield* phoneCaptures({
      isPhone: () => Effect.succeed(true),
      end: () => Effect.andThen(Deferred.succeed(ending, undefined), Deferred.await(finish)),
    });
    yield* yield* use(captures, "test-phone");
    yield* TestClock.adjust(CAPTURE_GRACE);
    yield* Deferred.await(ending);
    const next = yield* Effect.forkScoped(use(captures, "test-phone"));
    yield* Effect.yieldNow;
    expect(next.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(finish, undefined);
    yield* Effect.yieldNow;
    expect(next.pollUnsafe()).toBeDefined();
  }),
);

it.effect("an emulator keeps its capture", () =>
  Effect.gen(function* () {
    const ended = yield* Ref.make(0);
    const captures = yield* phoneCaptures({
      isPhone: () => Effect.succeed(false),
      end: () => Ref.update(ended, (count) => count + 1),
    });
    yield* yield* use(captures, "emulator-5560");
    yield* TestClock.adjust(CAPTURE_GRACE);
    expect(yield* Ref.get(ended)).toBe(0);
  }),
);

it.effect("a phone's capture ending holds up no other phone's use", () =>
  Effect.gen(function* () {
    const ending = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const captures = yield* phoneCaptures({
      isPhone: () => Effect.succeed(true),
      end: (serial) =>
        serial === "phone-a"
          ? Effect.andThen(Deferred.succeed(ending, undefined), Deferred.await(finish))
          : Effect.void,
    });
    yield* yield* use(captures, "phone-a");
    yield* TestClock.adjust(CAPTURE_GRACE);
    yield* Deferred.await(ending);
    // phone-a's next use waits on its end; phone-b's goes at once.
    const waiting = yield* Effect.forkScoped(use(captures, "phone-a"), { startImmediately: true });
    const other = yield* Effect.forkScoped(use(captures, "phone-b"), { startImmediately: true });
    const seen = {
      other: other.pollUnsafe() !== undefined,
      waiting: waiting.pollUnsafe() !== undefined,
    };
    // The end finishes either way, so a broken order fails here rather than hangs.
    yield* Deferred.succeed(finish, undefined);
    expect(seen).toEqual({ other: true, waiting: false });
  }),
);
