// The rate an Android device's screen is sent at: the hub encodes a device once,
// for everyone who sees it, at 8 Mbit/s, more than a connection between the
// person's computers may carry. While only other computers show it, it is sent
// at less; its own computer's picture is the hub's own, whoever else sees it.
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

/** What a screen only other computers show is sent at. */
export const AWAY_BITRATE = 2_500_000;
/** How long the hub may take to change it: it starts the capture again. */
const CHANGE = "5 seconds";

/** Where a stream's viewer is: at the device's own computer, or another. */
export type Viewer = "here" | "away";

interface Seen {
  readonly here: number;
  readonly away: number;
  /** What the hub sent it at before it was lowered, while it is. */
  readonly full?: number;
}
const UNSEEN: Seen = { here: 0, away: 0 };

/** Holds each device's rate as its viewers need: `use` is one viewer's stream,
 * for the scope it is taken in, begun once the hub sends at its rate. */
export const streamRates = Effect.fn(function* <E>(hub: {
  readonly read: (serial: string) => Effect.Effect<number, E>;
  readonly write: (serial: string, rate: number) => Effect.Effect<void, E>;
}) {
  const seen = yield* Ref.make<ReadonlyMap<string, Seen>>(new Map());
  const turns = new Map<string, Semaphore.Semaphore>();
  const turnOf = (serial: string) => {
    const turn = turns.get(serial) ?? Semaphore.makeUnsafe(1);
    turns.set(serial, turn);
    return turn;
  };
  const of = (serial: string) => Effect.map(Ref.get(seen), (all) => all.get(serial) ?? UNSEEN);
  const put = (serial: string, change: (now: Seen) => Seen) =>
    Ref.update(seen, (all) => new Map(all).set(serial, change(all.get(serial) ?? UNSEEN)));

  /** Has the hub send `serial` at what its viewers now need. A hub that won't
   * sends as it does, and is asked again as they next change. */
  const settle = (serial: string) =>
    Effect.gen(function* () {
      const { here, away, full } = yield* of(serial);
      if (here > 0 && full !== undefined) {
        yield* hub.write(serial, full);
        yield* put(serial, (now) => ({ here: now.here, away: now.away }));
      } else if (here === 0 && away > 0) {
        // Asked each time: a capture that ended and began again is back at its own rate.
        const before = yield* hub.read(serial);
        if (before === AWAY_BITRATE) return;
        yield* hub.write(serial, AWAY_BITRATE);
        yield* put(serial, (now) => ({ ...now, full: before }));
      }
    }).pipe(
      Effect.timeout(CHANGE),
      Effect.catch((error) =>
        Effect.logWarning("The device view kept the rate it sends a screen at", error),
      ),
      turnOf(serial).withPermit,
    );
  const counted = (serial: string, viewer: Viewer, by: 1 | -1) =>
    Effect.andThen(
      put(serial, (now) => ({ ...now, [viewer]: now[viewer] + by })),
      settle(serial),
    );
  return (serial: string, viewer: Viewer) =>
    Effect.asVoid(
      Effect.acquireRelease(counted(serial, viewer, 1), () => counted(serial, viewer, -1)),
    );
});
