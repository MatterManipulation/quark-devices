// Work shared by everyone who asks while it runs, which goes on without them.
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { shared } from "../src/shared.js";

/** Work that says when each run starts, runs until the test finishes it, and
 * counts its interruptions. */
const job = Effect.gen(function* () {
  const started = yield* Queue.unbounded<Deferred.Deferred<string, "broke">>();
  const interrupted = yield* Ref.make(0);
  const work = Effect.gen(function* () {
    const done = yield* Deferred.make<string, "broke">();
    yield* Queue.offer(started, done);
    return yield* Deferred.await(done);
  }).pipe(Effect.onInterrupt(() => Ref.update(interrupted, (count) => count + 1)));
  const download = yield* shared<string, "broke" | "cancelled", never>(work, () => "cancelled");
  return { download, started, interrupted };
});

it.effect(
  "two asks share one run, an asker leaving doesn't end it, and a later ask runs it again",
  () =>
    Effect.gen(function* () {
      const { download, started, interrupted } = yield* job;
      const first = yield* Effect.forkScoped(download.join);
      const second = yield* Effect.forkScoped(download.join);
      const run = yield* Queue.take(started);
      yield* Fiber.interrupt(first);
      expect(yield* Ref.get(interrupted)).toBe(0);
      yield* Deferred.succeed(run, "done");
      expect(yield* Fiber.join(second)).toBe("done");
      expect(yield* Queue.size(started)).toBe(0);
      yield* download.begin;
      yield* Queue.take(started);
    }),
);

it.effect(
  "cancelling ends the run, fails its askers with the cancel, and the next ask starts anew",
  () =>
    Effect.gen(function* () {
      const { download, started, interrupted } = yield* job;
      const asking = yield* Effect.forkScoped(Effect.flip(download.join));
      yield* Queue.take(started);
      yield* download.cancel;
      expect(yield* Fiber.join(asking)).toBe("cancelled");
      expect(yield* Ref.get(interrupted)).toBe(1);
      yield* download.begin;
      yield* Queue.take(started);
    }),
);

it.effect("its failure reaches everyone who asked, and cancelling nothing does nothing", () =>
  Effect.gen(function* () {
    const { download, started } = yield* job;
    yield* download.cancel;
    const asking = yield* Effect.forkScoped(Effect.flip(download.join));
    yield* Deferred.fail(yield* Queue.take(started), "broke");
    expect(yield* Fiber.join(asking)).toBe("broke");
  }),
);
