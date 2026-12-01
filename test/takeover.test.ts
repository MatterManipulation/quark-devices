// The person takes a device over from an agent: the agent's command there
// stops, its next ones wait for Resume, and other devices go on.
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { devicesService as Devices, type DevicesState } from "../src/service.js";
import { agentDevice, frame, LINUX, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const PHONE = "R3CN90TEST1";
const TABLET = "R5CT10TEST2";

/** Two phones adb lists, and agent-device standing in: each command an agent
 * runs is handed to the test, and the tracker too. */
const twoPhones = Effect.gen(function* () {
  const commands = yield* Queue.unbounded<Running>();
  const trackers = yield* Queue.unbounded<Running>();
  const stand = agentDevice(commands);
  const started = yield* startDevices(
    {
      host: LINUX,
      installed: ["tools"],
      protocol: ADB_PROTOCOL,
      start: (each) => {
        if (named(each, "adb") && each.args.includes("track-devices"))
          return Effect.flatMap(running, (program) =>
            Effect.andThen(Queue.offer(trackers, program), program.command),
          );
        return stand(each) ?? (named(each, "adb") ? ended() : undefined);
      },
    },
    { permissions: { use: true } },
  );
  const tracker = yield* Queue.take(trackers);
  const both = frame(`${PHONE}\tdevice model:Pixel_9`, `${TABLET}\tdevice model:Galaxy_Tab`);
  yield* tracker.print(both);
  yield* started.quark.until(Devices.state, (state) => state.devices.length >= 3);
  return { ...started, commands, tracker, both };
});

const holds = (id: string) => (state: DevicesState) => state.drivers[id] === "person";
const agentsOn = (id: string) => (state: DevicesState) => state.drivers[id] === "agents";
/** An agent's command on `id` refused, or "ran" when it started a program instead. */
const refusedOrRan = (
  quark: Effect.Success<typeof twoPhones>["quark"],
  commands: Queue.Queue<Running>,
  id: string,
) =>
  Effect.raceFirst(
    Effect.map(
      Effect.flip(quark.agent.call(Devices.use, { id, args: ["snapshot"] })),
      (e) => e._tag,
    ),
    Effect.as(Queue.take(commands), "ran"),
  );
/** An agent's command on `id` that runs and ends. */
const used = (
  quark: Effect.Success<typeof twoPhones>["quark"],
  commands: Queue.Queue<Running>,
  id: string,
) =>
  Effect.gen(function* () {
    const using = yield* Effect.forkScoped(
      quark.agent.call(Devices.use, { id, args: ["snapshot"] }),
    );
    yield* (yield* Queue.take(commands)).exit(0);
    yield* Fiber.join(using);
  });

it.effect(
  "the person's first input stops the agent's command there; its next waits for Resume",
  () =>
    Effect.gen(function* () {
      const { quark, commands } = yield* twoPhones;
      const pressing = yield* Effect.forkScoped(
        Effect.flip(quark.agent.call(Devices.use, { id: PHONE, args: ["press", "@e3"] })),
      );
      const press = yield* Queue.take(commands);
      yield* quark.until(Devices.state, agentsOn(PHONE));
      yield* quark.call(Devices.takeOver, { id: PHONE });
      // Had it not been ended, it would answer now.
      yield* press.exit(0);
      expect(yield* Fiber.join(pressing)).toMatchObject({
        _tag: "PERSON_TOOK_OVER",
        message: "The person took over Pixel 9.",
      });
      // That command, and only it, was ended on the device.
      expect(yield* press.ended).toBe(true);
      expect(yield* refusedOrRan(quark, commands, PHONE)).toBe("PERSON_USING");
      yield* quark.until(Devices.state, holds(PHONE));
      expect(
        yield* Effect.flip(quark.agent.call(Devices.use, { id: PHONE, args: ["snapshot"] })),
      ).toMatchObject({ message: "The person is using Pixel 9." });

      yield* quark.call(Devices.resume, { id: PHONE });
      const next = yield* Effect.forkScoped(
        Effect.exit(quark.agent.call(Devices.use, { id: PHONE, args: ["snapshot"] })),
      );
      // Its command runs, rather than answer at once.
      const snapshot = yield* Effect.raceFirst(
        Effect.asSome(Queue.take(commands)),
        Effect.as(Fiber.await(next), Option.none()),
      );
      expect(Option.isSome(snapshot)).toBe(true);
      if (Option.isNone(snapshot)) return;
      yield* snapshot.value.print("@e1 [button] Start\n");
      yield* snapshot.value.exit(0);
      expect(yield* Fiber.join(next)).toMatchObject({
        _tag: "Success",
        value: "@e1 [button] Start\n",
      });
      yield* quark.until(Devices.state, (state) => !holds(PHONE)(state));
    }),
);

it.effect("taking one device over leaves an agent's command on another running", () =>
  Effect.gen(function* () {
    const { quark, commands } = yield* twoPhones;
    const onPhone = yield* Effect.forkScoped(
      Effect.exit(quark.agent.call(Devices.use, { id: PHONE, args: ["press", "@e3"] })),
    );
    const press = yield* Queue.take(commands);
    const onTablet = yield* Effect.forkScoped(
      quark.agent.call(Devices.use, { id: TABLET, args: ["swipe", "up"] }),
    );
    const swipe = yield* Queue.take(commands);
    yield* quark.call(Devices.takeOver, { id: PHONE });
    yield* press.exit(0);
    const phone = yield* Fiber.join(onPhone);
    expect(Exit.isFailure(phone) && Cause.squash(phone.cause)).toMatchObject({
      _tag: "PERSON_TOOK_OVER",
    });
    expect(yield* swipe.ended).toBe(false);
    yield* swipe.print("swiped\n");
    yield* swipe.exit(0);
    expect(yield* Fiber.join(onTablet)).toBe("swiped\n");
    expect(yield* refusedOrRan(quark, commands, PHONE)).toBe("PERSON_USING");
    expect((yield* quark.until(Devices.state, holds(PHONE))).drivers).toEqual({
      [PHONE]: "person",
      [TABLET]: "agents",
    });
  }),
);

it.effect("an agent's command that ends by itself lets go of only what it held", () =>
  Effect.gen(function* () {
    const { quark, commands } = yield* twoPhones;
    // The person took the tablet from an agent; two of its commands run on the phone.
    yield* used(quark, commands, TABLET);
    yield* quark.call(Devices.takeOver, { id: TABLET });
    yield* quark.until(Devices.state, holds(TABLET));
    const first = yield* Effect.forkScoped(
      quark.agent.call(Devices.use, { id: PHONE, args: ["snapshot"] }),
    );
    const one = yield* Queue.take(commands);
    const second = yield* Effect.flip(
      quark.agent.call(Devices.use, { id: PHONE, args: ["get", "text", "@e1"] }),
    ).pipe(Effect.forkScoped);
    const two = yield* Queue.take(commands);
    yield* one.exit(0);
    yield* Fiber.join(first);
    // The other still drives the phone: taking it over ends that one.
    yield* quark.call(Devices.takeOver, { id: PHONE });
    yield* two.exit(0);
    expect(yield* Effect.exit(Fiber.join(second))).toMatchObject({
      _tag: "Success",
      value: expect.objectContaining({ _tag: "PERSON_TOOK_OVER" }),
    });
    // Both are now the person's: the commands' ends let go of neither.
    expect(yield* refusedOrRan(quark, commands, PHONE)).toBe("PERSON_USING");
    expect(yield* refusedOrRan(quark, commands, TABLET)).toBe("PERSON_USING");
    const now = yield* quark.until(Devices.state, holds(PHONE));
    expect(now.drivers).toEqual({ [PHONE]: "person", [TABLET]: "person" });
  }),
);

it.effect("a device that leaves is no longer held: back, it takes an agent's command", () =>
  Effect.gen(function* () {
    const { quark, commands, tracker, both } = yield* twoPhones;
    yield* used(quark, commands, PHONE);
    yield* quark.call(Devices.takeOver, { id: PHONE });
    yield* quark.until(Devices.state, holds(PHONE));
    // Unplugged, then plugged in again.
    yield* tracker.print(frame(`${TABLET}\tdevice model:Galaxy_Tab`));
    yield* quark.until(Devices.state, (state) => !holds(PHONE)(state));
    yield* tracker.print(both);
    yield* quark.until(Devices.state, (state) => state.devices.some((d) => d.id === PHONE));
    expect(yield* refusedOrRan(quark, commands, PHONE)).toBe("ran");
    expect((yield* quark.read(Devices.state)).drivers[PHONE]).not.toBe("person");
  }),
);

it.effect(
  "a device is the agents' until a minute after their last command, and the person's input takes it then",
  () =>
    Effect.gen(function* () {
      const { quark, commands } = yield* twoPhones;
      yield* used(quark, commands, PHONE);
      // Between two of its commands the device is still the agents'.
      expect((yield* quark.read(Devices.state)).drivers[PHONE]).toBe("agents");
      yield* quark.call(Devices.takeOver, { id: PHONE });
      expect(yield* refusedOrRan(quark, commands, PHONE)).toBe("PERSON_USING");
      yield* quark.call(Devices.resume, { id: PHONE });
      yield* used(quark, commands, PHONE);
      yield* TestClock.adjust("59 seconds");
      expect((yield* quark.read(Devices.state)).drivers[PHONE]).toBe("agents");
      yield* TestClock.adjust("1 second");
      // A minute on, the person's input takes nothing: an agent's next command runs.
      yield* quark.call(Devices.takeOver, { id: PHONE });
      expect(yield* refusedOrRan(quark, commands, PHONE)).toBe("ran");
    }),
);

it.effect("the person's input on a device nobody drives takes nothing", () =>
  Effect.gen(function* () {
    const { quark, commands } = yield* twoPhones;
    yield* quark.call(Devices.takeOver, { id: TABLET });
    expect(yield* refusedOrRan(quark, commands, TABLET)).toBe("ran");
  }),
);

it.effect("two devices an agent works on each have their own driver", () =>
  Effect.gen(function* () {
    const { quark, commands } = yield* twoPhones;
    yield* used(quark, commands, PHONE);
    yield* used(quark, commands, TABLET);
    expect((yield* quark.until(Devices.state, agentsOn(TABLET))).drivers).toEqual({
      [PHONE]: "agents",
      [TABLET]: "agents",
    });
  }),
);

it.effect("an agent can't stop or start a device the person holds", () =>
  Effect.gen(function* () {
    const { quark, commands } = yield* twoPhones;
    yield* used(quark, commands, PHONE);
    yield* quark.call(Devices.takeOver, { id: PHONE });
    expect((yield* Effect.flip(quark.agent.call(Devices.stop, { id: PHONE })))._tag).toBe(
      "PERSON_USING",
    );
    expect((yield* Effect.flip(quark.agent.call(Devices.start, { id: PHONE })))._tag).toBe(
      "PERSON_USING",
    );
    // One nobody holds goes on to the device's own answer.
    expect((yield* Effect.flip(quark.agent.call(Devices.stop, { id: TABLET })))._tag).toBe(
      "NOT_STARTABLE",
    );
  }),
);
