// A shown Android screen's questions: answered as before while a look at the
// phone sees nothing changed, and asked of the hub as soon as something has.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { lookCommand, seenIn, stillAnswers } from "../src/still-answers.js";

const PHONE = "R3CN90TEST1";
const POSE = "/vendor/serve-emu/api";
const FRONT = "/vendor/serve-emu/api/foreground";

const window = (app: string, rotation = 0) =>
  `  mCurrentFocus=Window{d1ea59c u0 ${app}/${app}.Main}\n    mRotation=${rotation} mDeferredRotationPauseCount=0\n`;

/** A window that asks as the screen client does, and the phone behind the hub. */
const shown = () => {
  const phone = {
    look: window("com.one") as string | undefined,
    pose: "portrait",
    app: "com.one",
    whole: true,
    looks: 0,
    hub: [] as string[],
  };
  const { ask, changed, carried } = stillAnswers(() =>
    Effect.sync(() => {
      phone.looks++;
      return phone.look;
    }),
  );
  const said = (path: string) =>
    JSON.stringify(
      path === POSE
        ? { status: "streaming", pose: phone.pose }
        : { ok: true, app: { packageName: phone.app, debuggable: phone.whole ? false : null } },
    );
  /** One question; what the window hears. */
  const hear = (path: string, serial = PHONE) =>
    Effect.gen(function* () {
      const asked = yield* ask(serial, path);
      if (asked && "again" in asked) return JSON.parse(String(asked.again.body));
      phone.hub.push(path);
      const body = Buffer.from(said(path));
      asked?.keep({ type: "application/json", body });
      return JSON.parse(String(body));
    });
  /** The client's own rhythm, for `seconds`: `/api` every 1.5 s, the app every 5 s. */
  const watch = (seconds: number) =>
    Effect.gen(function* () {
      for (let half = 0; half < seconds * 2; half++) {
        if (half % 10 === 0) yield* hear(FRONT);
        if (half % 3 === 0) yield* hear(POSE);
        yield* TestClock.adjust("500 millis");
      }
    });
  const count = () => {
    const counted = { looks: phone.looks, hub: phone.hub.length };
    phone.looks = 0;
    phone.hub = [];
    return counted;
  };
  return { phone, ask, changed, carried, hear, watch, count };
};

it.effect("a still minute is twelve looks, and the hub is asked for nothing", () =>
  Effect.gen(function* () {
    const { phone, hear, watch, count } = shown();
    yield* watch(10);
    count();
    yield* watch(60);
    expect(count()).toEqual({ looks: 12, hub: 0 });
    expect(yield* hear(POSE)).toEqual({ status: "streaming", pose: "portrait" });
    expect((yield* hear(FRONT)).app.packageName).toBe("com.one");
    expect(phone.hub).toEqual([]);
  }),
);

it.effect("another app in front is said as it's next asked for", () =>
  Effect.gen(function* () {
    const { phone, hear, watch } = shown();
    yield* watch(10);
    phone.look = window("com.two");
    phone.app = "com.two";
    expect((yield* hear(FRONT)).app.packageName).toBe("com.two");
  }),
);

it.effect("once the screen turned, every pose is the hub's until it has settled", () =>
  Effect.gen(function* () {
    const { phone, changed, hear, watch } = shown();
    yield* watch(10);
    changed(PHONE);
    yield* hear(FRONT);
    // A slow phone: the hub says the pose from before the turn first.
    expect((yield* hear(POSE)).pose).toBe("portrait");
    phone.pose = "landscape_right";
    yield* TestClock.adjust("1500 millis");
    expect((yield* hear(POSE)).pose).toBe("landscape_right");
    yield* watch(10);
    expect((yield* hear(POSE)).pose).toBe("landscape_right");
  }),
);

it.effect(
  "a half turn, which changes no size, is seen as the stream carries it, or by the next look",
  () =>
    Effect.gen(function* () {
      const { phone, carried, hear, watch, count } = shown();
      yield* watch(10);
      count();
      // A still screen's trickle asks for no look.
      carried(PHONE, 34_000);
      yield* hear(POSE);
      expect(count()).toEqual({ looks: 0, hub: 0 });
      phone.look = window("com.one", 2);
      phone.pose = "portrait_upside_down";
      carried(PHONE, 416_000);
      expect((yield* hear(POSE)).pose).toBe("portrait_upside_down");
      yield* watch(10);
      // One the stream hid.
      phone.look = window("com.one");
      phone.pose = "portrait";
      yield* hear(FRONT);
      expect((yield* hear(POSE)).pose).toBe("portrait");
      // Moving without turning is one look a poll, and nothing of the hub.
      yield* watch(10);
      count();
      carried(PHONE, 416_000);
      yield* hear(POSE);
      yield* hear(POSE);
      expect(count()).toEqual({ looks: 1, hub: 0 });
    }),
);

it.effect("an answer from before a change isn't kept", () =>
  Effect.gen(function* () {
    const { ask, changed, hear, watch, count } = shown();
    yield* watch(3);
    yield* TestClock.adjust("1 second");
    const slow = yield* ask(PHONE, POSE);
    changed(PHONE);
    yield* hear(FRONT);
    if (slow && "keep" in slow)
      slow.keep({
        type: "application/json",
        body: Buffer.from('{"status":"streaming","pose":"stale"}'),
      });
    count();
    expect((yield* hear(POSE)).pose).toBe("portrait");
    expect(count().hub).toBe(1);
  }),
);

it.effect("a look that fails or can't tell leaves every question to the hub", () =>
  Effect.gen(function* () {
    const { phone, watch, count } = shown();
    yield* watch(10);
    phone.look = undefined;
    yield* watch(5);
    count();
    yield* watch(60);
    expect(count()).toEqual({ looks: 12, hub: 52 });
  }),
);

it.effect("nothing is said again without a look, for two minutes, or with a part missing", () =>
  Effect.gen(function* () {
    const { phone, hear, watch, count } = shown();
    yield* watch(10);
    yield* TestClock.adjust("7 seconds");
    count();
    yield* hear(POSE);
    expect(count().hub).toBe(1);
    yield* watch(130);
    // Each was asked for once more, not once a poll.
    const { hub } = count();
    expect(hub).toBeGreaterThanOrEqual(2);
    expect(hub).toBeLessThanOrEqual(4);
    phone.whole = false;
    phone.look = window("com.three");
    yield* watch(10);
    count();
    yield* watch(60);
    expect(count().hub).toBe(12);
  }),
);

it.effect("each phone has its own answers, and other questions are the hub's", () =>
  Effect.gen(function* () {
    const { ask, hear, watch, count } = shown();
    yield* watch(10);
    count();
    yield* hear(POSE, "R3CN90TEST2");
    expect(count().hub).toBe(1);
    expect(yield* ask(PHONE, "/vendor/serve-emu/api/apps/icon")).toBeUndefined();
  }),
);

it("a look asks one command, and tells only what names both the window and the rotation", () => {
  expect(lookCommand(PHONE).args.slice(0, 3)).toEqual(["-s", PHONE, "shell"]);
  expect(seenIn(window("com.one"))).toBe(window("com.one"));
  expect(seenIn("  mCurrentFocus=null\n")).toBeUndefined();
  expect(seenIn("    mRotation=0\n")).toBeUndefined();
  expect(seenIn("")).toBeUndefined();
});
