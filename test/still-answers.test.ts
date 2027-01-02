// A shown Android screen's questions: answered as before while a look at the
// phone sees nothing changed, and asked of the hub as soon as something has.
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
    /** Holds a look until it's let go. */
    slow: undefined as Deferred.Deferred<void> | undefined,
    hub: [] as string[],
  };
  const { ask, forget, carried } = stillAnswers(() =>
    Effect.gen(function* () {
      phone.looks++;
      const { look, slow } = phone;
      if (slow) yield* Deferred.await(slow);
      return look;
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
  return { phone, ask, forget, carried, hear, watch, count };
};

it.effect("a still minute is twelve looks, and the hub is asked for each answer once", () =>
  Effect.gen(function* () {
    const { phone, hear, watch, count } = shown();
    yield* watch(10);
    count();
    yield* watch(60);
    expect(count()).toEqual({ looks: 12, hub: 2 });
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
    const { phone, forget, hear, watch } = shown();
    yield* watch(10);
    forget(PHONE);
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
      // What a still home screen sends between two polls asks for no look.
      carried(PHONE, 250_000);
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
    const { ask, forget, hear, watch, count } = shown();
    yield* watch(3);
    yield* TestClock.adjust("1 second");
    const slow = yield* ask(PHONE, POSE);
    forget(PHONE);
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

it.effect("nothing is said again without a look, for over a minute, or with a part missing", () =>
  Effect.gen(function* () {
    const { phone, hear, watch, count } = shown();
    yield* watch(10);
    yield* TestClock.adjust("7 seconds");
    count();
    yield* hear(POSE);
    expect(count().hub).toBe(1);
    yield* watch(65);
    // Each was asked for once more, not once a poll.
    const { hub } = count();
    expect(hub).toBeGreaterThanOrEqual(2);
    expect(hub).toBeLessThanOrEqual(4);
    phone.whole = false;
    phone.look = window("com.three");
    yield* watch(10);
    count();
    yield* watch(60);
    expect(phone.hub.filter((path) => path === FRONT)).toHaveLength(12);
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

it.effect("a turn, Rotate or a stream's end wins over a look under way", () =>
  Effect.gen(function* () {
    const { phone, forget, hear, watch, count } = shown();
    yield* watch(10);
    const slow = yield* Deferred.make<void>();
    phone.slow = slow;
    const looking = yield* Effect.forkChild(hear(FRONT));
    yield* TestClock.adjust("1500 millis");
    forget(PHONE);
    phone.slow = undefined;
    yield* Deferred.succeed(slow, undefined);
    yield* Fiber.join(looking);
    // The look from before the turn left nothing: three seconds count from the next.
    yield* hear(FRONT);
    yield* TestClock.adjust("1500 millis");
    expect((yield* hear(POSE)).pose).toBe("portrait");
    phone.pose = "landscape_right";
    yield* TestClock.adjust("1 second");
    count();
    expect((yield* hear(POSE)).pose).toBe("landscape_right");
    expect(count().hub).toBe(1);
  }),
);

it.effect("a look that another phone's change set aside answers nothing again", () =>
  Effect.gen(function* () {
    const { phone, forget, hear, watch } = shown();
    yield* watch(10);
    const slow = yield* Deferred.make<void>();
    phone.slow = slow;
    phone.look = window("com.two");
    phone.app = "com.two";
    const looking = yield* Effect.forkChild(hear(FRONT));
    yield* TestClock.adjust("1 second");
    forget("R3CN90TEST2");
    yield* Deferred.succeed(slow, undefined);
    expect((yield* Fiber.join(looking)).app.packageName).toBe("com.two");
  }),
);

it.effect("of two looks at once, the later one stands", () =>
  Effect.gen(function* () {
    const { phone, hear, watch } = shown();
    yield* watch(10);
    const slow = yield* Deferred.make<void>();
    phone.slow = slow;
    const first = yield* Effect.forkChild(hear(FRONT));
    yield* TestClock.adjust("1 second");
    phone.slow = undefined;
    phone.look = window("com.two");
    phone.app = "com.two";
    yield* hear(FRONT);
    yield* TestClock.adjust("4 seconds");
    yield* hear(POSE);
    yield* Deferred.succeed(slow, undefined);
    yield* Fiber.join(first);
    phone.hub = [];
    yield* hear(POSE);
    expect(phone.hub).toEqual([]);
  }),
);

it("a look asks one command, and tells only what names both the window and the rotation", () => {
  expect(lookCommand(PHONE).args.slice(0, 3)).toEqual(["-s", PHONE, "shell"]);
  expect(seenIn(window("com.one"))).toBe(window("com.one"));
  // Behind a lock screen the app can change with nothing here changing.
  expect(seenIn("  mCurrentFocus=null\n  mFocusedApp=null\n    mRotation=0\n")).toBeUndefined();
  const shade = "  mCurrentFocus=Window{33d80d8 u0 NotificationShade}\n";
  expect(seenIn(`${shade}  mFocusedApp=null\n    mRotation=0\n`)).toBeUndefined();
  const under = `${shade}  mFocusedApp=ActivityRecord{b2158be u0 com.one/.Main} t227}\n    mRotation=0\n`;
  expect(seenIn(under)).toBe(under);
  expect(seenIn("    mRotation=0\n")).toBeUndefined();
  expect(seenIn("")).toBeUndefined();
});
