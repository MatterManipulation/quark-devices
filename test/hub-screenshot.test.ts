import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { readScreenshot } from "../src/hub.js";

it.effect("cancelling a screenshot aborts its request while the body is still arriving", () =>
  Effect.gen(function* () {
    const requested = yield* Deferred.make<AbortSignal>();
    const reading = yield* Deferred.make<void>();
    const request: typeof fetch = (_input, options) => {
      const signal = options?.signal;
      if (!signal) throw new Error("The screenshot request has no cancellation signal");
      Deferred.doneUnsafe(requested, Effect.succeed(signal));
      let first = true;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
        },
        pull(controller) {
          if (first) {
            first = false;
            controller.enqueue(new Uint8Array([137, 80, 78, 71]));
          } else Deferred.doneUnsafe(reading, Effect.void);
        },
      });
      return Promise.resolve(new Response(body));
    };
    const taking = yield* Effect.forkScoped(
      readScreenshot({ port: 1234, token: "tok" }, "SIM", request),
    );
    const signal = yield* Deferred.await(requested);
    yield* Deferred.await(reading);
    yield* Fiber.interrupt(taking);
    expect(signal.aborted).toBe(true);
  }),
);
