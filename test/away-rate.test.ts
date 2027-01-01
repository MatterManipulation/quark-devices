// The rate a device's screen is sent at while only other computers show it.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { AWAY_BITRATE, streamRates } from "../src/away-rate.js";

const PHONE = "R3CN90TEST1";
const FULL = 8_000_000;

/** The rates over a hub's stand-in, which keeps one for each device and what
 * was asked of it; `refuses` says whether it answers. */
const rates = Effect.gen(function* () {
  const hub = { asked: [] as string[], kept: new Map<string, number>(), refuses: false };
  const answer = <A>(value: () => A) =>
    Effect.suspend(() => (hub.refuses ? Effect.fail(new Error("503")) : Effect.sync(value)));
  const use = yield* streamRates({
    read: (serial) =>
      answer(() => {
        hub.asked.push(`read ${serial}`);
        return hub.kept.get(serial) ?? FULL;
      }),
    write: (serial, rate) =>
      answer(() => {
        hub.asked.push(`write ${serial} ${rate}`);
        hub.kept.set(serial, rate);
      }),
  });
  /** A viewer's stream of `serial`, until the answer is run. */
  const stream = (viewer: "here" | "away", serial = PHONE) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* Scope.provide(use(serial, viewer), scope);
      return { over: Scope.close(scope, Exit.void) };
    });
  return { hub, stream };
});

it.effect("a screen only another computer shows is sent at less, from its stream's start", () =>
  Effect.gen(function* () {
    const { hub, stream } = yield* rates;
    const shown = yield* stream("away");
    expect(AWAY_BITRATE).toBeGreaterThanOrEqual(2_000_000);
    expect(AWAY_BITRATE).toBeLessThanOrEqual(3_000_000);
    expect(hub.asked).toEqual([`read ${PHONE}`, `write ${PHONE} ${AWAY_BITRATE}`]);
    // Nobody left to see it: nothing is asked of a hub that may be ending.
    yield* shown.over;
    expect(hub.asked).toHaveLength(2);
  }),
);

it.effect("a screen its own computer shows is sent as the hub sends it, and nothing is asked", () =>
  Effect.gen(function* () {
    const { hub, stream } = yield* rates;
    yield* (yield* stream("here")).over;
    expect(hub.asked).toEqual([]);
  }),
);

it.effect("its own computer's picture is the hub's own while it shows, whoever else does", () =>
  Effect.gen(function* () {
    const { hub, stream } = yield* rates;
    yield* stream("away");
    const here = yield* stream("here");
    expect(hub.kept.get(PHONE)).toBe(FULL);
    // A second viewer elsewhere changes nothing while it shows.
    const asked = hub.asked.length;
    const second = yield* stream("away");
    yield* second.over;
    expect(hub.asked).toHaveLength(asked);
    yield* here.over;
    expect(hub.kept.get(PHONE)).toBe(AWAY_BITRATE);
    // Opened here once nobody else shows it, it is whole again.
    const { hub: later, stream: stream2 } = yield* rates;
    yield* (yield* stream2("away")).over;
    yield* stream2("here");
    expect(later.kept.get(PHONE)).toBe(FULL);
  }),
);

it.effect(
  "a hub that won't change it sends as it does, and is asked again for the next viewer",
  () =>
    Effect.gen(function* () {
      const { hub, stream } = yield* rates;
      hub.refuses = true;
      yield* stream("away");
      expect(hub.kept.get(PHONE)).toBeUndefined();
      hub.refuses = false;
      yield* stream("away");
      expect(hub.kept.get(PHONE)).toBe(AWAY_BITRATE);
    }),
);

it.effect("a capture that ended while nobody saw it is lowered again for who comes back", () =>
  Effect.gen(function* () {
    const { hub, stream } = yield* rates;
    yield* (yield* stream("away")).over;
    // The hub begins another at its own rate.
    hub.kept.delete(PHONE);
    yield* stream("away");
    expect(hub.kept.get(PHONE)).toBe(AWAY_BITRATE);
    // A second one finds it lowered, and its picture isn't begun again.
    const writes = () => hub.asked.filter((each) => each.startsWith("write")).length;
    const before = writes();
    yield* stream("away");
    expect(writes()).toBe(before);
    yield* stream("here");
    expect(hub.kept.get(PHONE)).toBe(FULL);
  }),
);

it.effect("each device has its own", () =>
  Effect.gen(function* () {
    const { hub, stream } = yield* rates;
    yield* stream("away");
    yield* stream("here", "emulator-5554");
    expect([...hub.kept]).toEqual([[PHONE, AWAY_BITRATE]]);
  }),
);
