// The log the window follows, and the end of one an agent reads.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { LOGCAT_END } from "../src/device-actions.js";
import { devicesService as Devices } from "../src/service.js";
import { frame, LINUX, named, startDevices, type World } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const PHONE = "R3CN90TEST1";
const TABLET = "R3CN90TEST2";
const line = (seconds: number, text: string, level = "I") =>
  `${seconds}.000  1234  1234 ${level} MyApp: ${text}\n`;
const messages = (lines: readonly { message: string }[]) => lines.map((each) => each.message);

const HELD = { stdout: `${line(100, "started")}${line(101, "ready")}${LOGCAT_END}\n` };
/** Two phones, whose log holds two lines: each program that follows a log is handed to the test. */
const phones = Effect.fn(function* (dumped: Parameters<typeof ended>[0] = HELD) {
  const follows = yield* Queue.unbounded<Running>();
  const trackers = yield* Queue.unbounded<Running>();
  const hand = (to: Queue.Queue<Running>) =>
    Effect.flatMap(running, (program) => Effect.andThen(Queue.offer(to, program), program.command));
  const world: World = {
    host: LINUX,
    installed: ["tools"],
    protocol: ADB_PROTOCOL,
    start: (started) => {
      if (!named(started, "adb")) return undefined;
      if (started.args.includes("track-devices")) return hand(trackers);
      if (started.args.some((arg) => arg.includes("logcat -d"))) return ended(dumped);
      if (started.args.includes("logcat")) return hand(follows);
      if (started.args.some((arg) => arg.startsWith("pm list packages")))
        return ended({ stdout: "package:com.example.mine uid:10123\n" });
      return ended();
    },
  };
  const started = yield* startDevices(world, { permissions: { use: true } });
  const tracker = yield* Queue.take(trackers);
  yield* tracker.print(
    frame(`${PHONE}\tdevice model:Pixel_9`, `${TABLET}\tdevice model:Pixel_Tablet`),
  );
  yield* started.quark.until(Devices.state, (state) => state.devices.length >= 3);
  return { ...started, follows, tracker };
});

const whole = (id: string) => ({ id, app: null });

it.effect(
  "a followed log holds what the log held, then each new line once, for as long as it's read",
  () =>
    Effect.gen(function* () {
      const { quark, follows } = yield* phones();
      const log = yield* quark.follow(Devices.logFollow, whole(PHONE));
      const stream = yield* Queue.take(follows);
      const { follow } = yield* log.until((now) => now.seq === 2);
      // The stream repeats what the read already held, then goes on.
      yield* stream.print(line(101, "ready") + line(102, "tapped"));
      yield* TestClock.adjust("250 millis");
      yield* log.until((now) => now.seq === 3);
      yield* TestClock.adjust("2 hours");
      yield* stream.print(line(7300, "still here"));
      yield* TestClock.adjust("250 millis");
      yield* log.until((now) => now.seq === 4);
      const read = yield* quark.call(Devices.logLines, { follow, after: 0 });
      expect(messages(read.lines)).toEqual(["started", "ready", "tapped", "still here"]);
      expect(messages((yield* quark.call(Devices.logLines, { follow, after: 3 })).lines)).toEqual([
        "still here",
      ]);
      // A follow that isn't open has no lines to give, and says so.
      expect(
        (yield* Effect.flip(quark.call(Devices.logLines, { follow: "f-gone", after: 0 })))._tag,
      ).toBe("LOG_CLOSED");
    }),
);

it.effect("two readers of one log share one follow, and the last to leave ends it", () =>
  Effect.gen(function* () {
    const { quark, follows } = yield* phones();
    const { stream, first } = yield* Effect.scoped(
      Effect.gen(function* () {
        const one = yield* quark.follow(Devices.logFollow, whole(PHONE));
        const stream = yield* Queue.take(follows);
        const first = (yield* one.until((now) => now.seq === 2)).follow;
        yield* Effect.scoped(
          Effect.flatMap(quark.follow(Devices.logFollow, whole(PHONE)), (two) =>
            Effect.map(
              two.until((now) => now.seq === 2),
              (now) => expect(now.follow).toBe(first),
            ),
          ),
        );
        // The second leaving leaves the first's reading as it was.
        expect(yield* stream.ended).toBe(false);
        expect(yield* Queue.size(follows)).toBe(0);
        return { stream, first };
      }),
    );
    // With the last reader gone, the next is a new follow on a new stream.
    const again = yield* quark.follow(Devices.logFollow, whole(PHONE));
    yield* Queue.take(follows);
    expect((yield* again.until((now) => now.seq === 2)).follow).not.toBe(first);
    expect(yield* stream.ended).toBe(true);
    // The one let go has no lines to give.
    expect(
      (yield* Effect.flip(quark.call(Devices.logLines, { follow: first, after: 0 })))._tag,
    ).toBe("LOG_CLOSED");
  }),
);

it.effect("one device's log goes on when another's is let go, and the run's end ends both", () =>
  Effect.gen(function* () {
    const { quark, follows } = yield* phones();
    const phone = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* (yield* quark.follow(Devices.logFollow, whole(PHONE))).until((now) => now.seq === 2);
        return yield* Queue.take(follows);
      }),
    );
    const tablet = yield* quark.follow(Devices.logFollow, whole(TABLET));
    const stream = yield* Queue.take(follows);
    yield* tablet.until((now) => now.seq === 2);
    yield* phone.gone;
    expect(yield* stream.ended).toBe(false);
    yield* quark.stop;
    expect(yield* stream.ended).toBe(true);
  }),
);

it.effect("a log that stops, or an app that isn't there, fails every reader as it is", () =>
  Effect.gen(function* () {
    const { quark, follows } = yield* phones();
    const one = yield* quark.follow(Devices.logFollow, whole(PHONE));
    const two = yield* quark.follow(Devices.logFollow, whole(PHONE));
    yield* one.until((now) => now.seq === 2);
    yield* (yield* Queue.take(follows)).exit(1);
    for (const reader of [one, two])
      expect(yield* Effect.flip(reader.until(() => false))).toMatchObject({
        _tag: "LOG_STOPPED",
        message: "The device's log stopped.",
      });
    const app = { id: PHONE, app: "com.example.other" };
    const three = yield* quark.follow(Devices.logFollow, app);
    const four = yield* quark.follow(Devices.logFollow, app);
    for (const reader of [three, four])
      expect((yield* Effect.flip(reader.until(() => false)))._tag).toBe("APP_NOT_FOUND");
    const gone = yield* quark.follow(Devices.logFollow, whole("gone"));
    expect((yield* Effect.flip(gone.until(() => false)))._tag).toBe("DEVICE_NOT_FOUND");
  }),
);

it.effect(
  "an agent reads the end of a log, narrowed as it asks, and hears of an app that isn't there",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* phones();
      const whole = yield* quark.agent.call(Devices.logs, { id: PHONE });
      expect(whole.split("\n").map((each) => each.slice(9))).toEqual([
        "I MyApp: started",
        "I MyApp: ready",
      ]);
      expect(
        yield* quark.agent.call(Devices.logs, { id: PHONE, search: "READY", limit: 1 }),
      ).toMatch(/I MyApp: ready$/);
      expect(yield* quark.agent.call(Devices.logs, { id: PHONE, errors: true })).toBe(
        "No lines match.",
      );
      expect(
        yield* Effect.flip(quark.agent.call(Devices.logs, { id: PHONE, app: "com.example.other" })),
      ).toMatchObject({
        _tag: "APP_NOT_FOUND",
        message: "com.example.other isn't on this device.",
      });
    }),
);

it.effect("a log the phone couldn't read, or not to its end, is a failure and never a log", () =>
  Effect.gen(function* () {
    const refused = { stderr: "logcat: no log device", code: 1 };
    // adb exits 0 when its connection drops in the middle, and for an old Android's failure.
    const dropped = { stdout: line(100, "started") };
    const refusedOld = { stdout: "logcat: no log device\r\n" };
    const failedAfter = { ...HELD, code: 1 };
    for (const dumped of [refused, dropped, refusedOld, failedAfter]) {
      const { quark } = yield* phones(dumped);
      for (const narrowed of [{}, { errors: true }, { search: "started" }])
        expect(
          yield* Effect.flip(quark.agent.call(Devices.logs, { id: PHONE, ...narrowed })),
        ).toMatchObject({ _tag: "LOG_UNREADABLE" });
    }
  }),
);

it.effect("an old Android's shell, which ends its lines as a terminal does, is read whole", () =>
  Effect.gen(function* () {
    const { quark } = yield* phones({ stdout: HELD.stdout.replaceAll("\n", "\r\n") });
    const read = yield* quark.agent.call(Devices.logs, { id: PHONE });
    expect(read.split("\n").map((each) => each.slice(9))).toEqual([
      "I MyApp: started",
      "I MyApp: ready",
    ]);
  }),
);
