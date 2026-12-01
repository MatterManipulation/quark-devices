// The hub's screen capture on a real phone. The hub starts one for any request
// about the phone and keeps it running until it quits, encoding the phone's
// screen while nobody sees it. So each request and stream is a use, and once a
// phone has had none for a while its capture is ended; the hub starts another
// the next time something asks.
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

/** A phone counts as shown this long after its last request or stream ends. The
 * window drops its streams while Matter is hidden or covered, so a quick switch to
 * an editor keeps the capture; a longer one costs about a second on return. */
export const CAPTURE_GRACE: Duration.Input = "1 minute";

interface Shown {
  readonly uses: number;
  /** After the last use: the wait, then the end of the capture. */
  readonly closing?: Fiber.Fiber<void>;
}

export const phoneCaptures = Effect.fn(function* (options: {
  /** Whether `serial` is a real phone that's ready now: emulators keep theirs. */
  readonly isPhone: (serial: string) => Effect.Effect<boolean>;
  /** Ends the hub's capture on the phone. */
  readonly end: (serial: string) => Effect.Effect<void>;
}) {
  const owner = yield* Scope.Scope;
  const turn = yield* Semaphore.make(1);
  const shown = yield* Ref.make<ReadonlyMap<string, Shown>>(new Map());
  const put = (serial: string, next: Shown) =>
    Ref.update(shown, (now) => new Map(now).set(serial, next));
  // Interrupted while it waits, it ends nothing; once it has begun to end the
  // capture it finishes, and whoever interrupts it waits for that.
  const close = (serial: string) =>
    Effect.sleep(CAPTURE_GRACE).pipe(
      Effect.andThen(
        Effect.uninterruptible(
          Effect.flatMap(options.isPhone(serial), (phone) =>
            phone ? options.end(serial) : Effect.void,
          ),
        ),
      ),
    );
  return {
    /** A request or stream about `serial`, for as long as the scope it is
     * taken in: it begins once an end under way has finished, which it waits
     * for holding nothing another phone's use needs. */
    use: (serial: string) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const closing = yield* Effect.gen(function* () {
            const now = (yield* Ref.get(shown)).get(serial);
            yield* put(serial, { uses: (now?.uses ?? 0) + 1 });
            return now?.closing;
          }).pipe(turn.withPermit);
          if (closing) yield* Fiber.interrupt(closing);
        }),
        () =>
          Effect.gen(function* () {
            const uses = ((yield* Ref.get(shown)).get(serial)?.uses ?? 1) - 1;
            yield* put(
              serial,
              uses > 0 ? { uses } : { uses, closing: yield* Effect.forkIn(close(serial), owner) },
            );
          }).pipe(turn.withPermit),
      ),
  };
});
