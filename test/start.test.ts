// Starting and stopping an emulator, and what the person and an agent hear.
import { createServer } from "node:net";
import { expect, it } from "@effect/vitest";
import { Call, Person, Processes } from "@matter/sdk/backend";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { FIRST_PORT } from "../src/android/emulators.js";
import { ADB_PROTOCOL, Adb } from "../src/android/link.js";
import { Emulators } from "../src/android/running.js";
import { Simulators } from "../src/apple/simulators.js";
import { Roster } from "../src/roster.js";
import { devicesService as Devices, type DevicesState } from "../src/service.js";
import { Toolchain } from "../src/toolchain/toolchain.js";
import { startStage } from "../ui/start-stage.js";
import { frame, LINUX, named, startDevices, type World } from "./harness.js";
import { ended, programs, type Running, running } from "./programs.js";

const ID = "avd:phone";
const emulator = (state: DevicesState) => state.devices.find((device) => device.id === ID);
const is = (wanted: string) => (state: DevicesState) => emulator(state)?.state === wanted;

/** A computer with Google's tools and emulator in place and adb answering:
 * each emulator, each boot wait and adb's tracker are handed to the test, and
 * with `holdQuits` each request that an emulator quit, which runs until the test
 * ends it (otherwise it answers at once). */
const computer = ({ accel = 0, holdQuits = false, holdSyncs = false } = {}) =>
  Effect.gen(function* () {
    const emulators = yield* Queue.unbounded<Running & { serial: string }>();
    const boots = yield* Queue.unbounded<Running>();
    const trackers = yield* Queue.unbounded<Running>();
    const quits = yield* Queue.unbounded<Running>();
    const syncs = yield* Queue.unbounded<Running>();
    const hand = <A extends Running>(to: Queue.Queue<A>, more: (program: Running) => A) =>
      Effect.flatMap(running, (program) =>
        Effect.andThen(Queue.offer(to, more(program)), program.command),
      );
    const world: World = {
      host: LINUX,
      installed: ["tools", "emulator"],
      protocol: ADB_PROTOCOL,
      start: (started) => {
        if (named(started, "emulator")) {
          if (started.args.includes("-accel-check")) return ended({ code: accel });
          const port = started.args[started.args.indexOf("-port") + 1];
          return hand(emulators, (program) => ({ ...program, serial: `emulator-${port}` }));
        }
        if (!named(started, "adb")) return undefined;
        if (started.args.includes("track-devices")) return hand(trackers, (program) => program);
        if (started.args.includes("wait-for-device")) return hand(boots, (program) => program);
        if (holdQuits && started.args.join(" ").endsWith("emu kill"))
          return hand(quits, (program) => program);
        if (holdSyncs && started.args.at(-1) === "sync") return hand(syncs, (program) => program);
        return ended();
      },
    };
    return { world, emulators, boots, trackers, quits, syncs };
  });

it.effect(
  "an emulator is ready once it has booted and adb lists it; Stop asks it to quit, then ends it",
  () =>
    Effect.gen(function* () {
      const { world, emulators, boots, trackers } = yield* computer();
      const { quark, started } = yield* startDevices(world, { permissions: { use: true } });
      const tracker = yield* Queue.take(trackers);
      const starting = yield* Effect.forkScoped(quark.agent.call(Devices.start, { id: ID }));
      const own = yield* Queue.take(emulators);
      yield* quark.until(Devices.state, is("starting"));
      yield* tracker.print(frame(`${own.serial}\tdevice model:sdk_gphone64`));
      // adb lists it before Android has finished starting: not ready yet.
      expect(emulator(yield* quark.read(Devices.state))?.state).toBe("starting");
      yield* (yield* Queue.take(boots)).exit(0);
      expect(yield* Fiber.join(starting)).toEqual({ ready: "Android phone" });
      expect(emulator(yield* quark.until(Devices.state, is("ready")))).toMatchObject({
        screen: { platform: "android", serial: own.serial },
      });

      const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
      yield* quark.until(Devices.state, is("stopping"));
      expect(
        (yield* started).some((each) => each.args.join(" ").endsWith(`-s ${own.serial} emu kill`)),
      ).toBe(true);
      yield* own.exit(0);
      yield* Fiber.join(stopping);
      yield* quark.until(Devices.state, is("off"));
    }),
);

it.effect("an agent's Start, as the card under its call follows it: starting, then ready", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers } = yield* computer();
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const stage = (state: DevicesState) => startStage(emulator(state), state.guidance);
    const starting = yield* Effect.forkScoped(quark.agent.call(Devices.start, { id: ID }));
    const own = yield* Queue.take(emulators);
    expect(stage(yield* quark.until(Devices.state, is("starting")))).toEqual({
      kind: "starting",
      name: "Android phone",
    });
    yield* tracker.print(frame(`${own.serial}\tdevice model:sdk_gphone64`));
    yield* (yield* Queue.take(boots)).exit(0);
    expect(yield* Fiber.join(starting)).toEqual({ ready: "Android phone" });
    expect(stage(yield* quark.until(Devices.state, is("ready")))).toEqual({
      kind: "ready",
      name: "Android phone",
    });
  }),
);

it.effect("a booted emulator's Start answers only once adb's list has it too", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers } = yield* computer();
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const answered = yield* Deferred.make<{ ready: string }>();
    yield* Effect.forkScoped(
      Effect.flatMap(quark.agent.call(Devices.start, { id: ID }), (said) =>
        Deferred.succeed(answered, said),
      ),
    );
    const own = yield* Queue.take(emulators);
    yield* (yield* Queue.take(boots)).exit(0);
    // A phone's arrival runs the whole list through after the boot: still no answer.
    yield* tracker.print(frame("R3CN90TEST1\tdevice model:Pixel_9"));
    yield* quark.until(Devices.state, (state) => state.devices.some((d) => d.kind === "phone"));
    expect(yield* Deferred.isDone(answered)).toBe(false);
    yield* tracker.print(
      frame("R3CN90TEST1\tdevice model:Pixel_9", `${own.serial}\tdevice model:sdk_gphone64`),
    );
    expect(yield* Deferred.await(answered)).toEqual({ ready: "Android phone" });
    expect(emulator(yield* quark.read(Devices.state))?.state).toBe("ready");
  }),
);

it.effect("Stop after the boot, before adb lists it, still ends its Start as stopped", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers } = yield* computer();
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const starting = yield* Effect.forkScoped(
      Effect.flip(quark.agent.call(Devices.start, { id: ID })),
    );
    const own = yield* Queue.take(emulators);
    yield* (yield* Queue.take(boots)).exit(0);
    // The list has run through after the boot, so the Start waits on it by now.
    yield* tracker.print(frame("R3CN90TEST1\tdevice model:Pixel_9"));
    yield* quark.until(Devices.state, (state) => state.devices.some((d) => d.kind === "phone"));
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    yield* own.exit(0);
    yield* Fiber.join(stopping);
    yield* quark.until(Devices.state, is("off"));
    // Thirty seconds on, a Start the Stop missed would blame adb instead.
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(starting))._tag).toBe("START_STOPPED");
  }),
);

it.effect(
  "a booted emulator adb never lists, though it lists the rest, fails its Start as unreachable",
  () =>
    Effect.gen(function* () {
      const { world, emulators, boots, trackers } = yield* computer();
      const { quark } = yield* startDevices(world, { permissions: { use: true } });
      const tracker = yield* Queue.take(trackers);
      const starting = yield* Effect.forkScoped(
        Effect.flip(quark.agent.call(Devices.start, { id: ID })),
      );
      yield* Queue.take(emulators);
      yield* (yield* Queue.take(boots)).exit(0);
      // The list has run through after the boot, so the Start waits on it by now.
      yield* tracker.print(frame("R3CN90TEST1\tdevice model:Pixel_9"));
      yield* quark.until(Devices.state, (state) => state.devices.some((d) => d.kind === "phone"));
      yield* TestClock.adjust("29 seconds");
      expect(starting.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(starting)).toMatchObject({
        _tag: "EMULATOR_UNREACHABLE",
        message: "Android phone started, but Devices can't reach it.",
      });
    }),
);

it.effect("a booted emulator adb never lists, with adb lost meanwhile, blames adb", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers } = yield* computer();
    const { quark, answer } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const starting = yield* Effect.forkScoped(
      Effect.flip(quark.agent.call(Devices.start, { id: ID })),
    );
    yield* Queue.take(emulators);
    yield* (yield* Queue.take(boots)).exit(0);
    // adb goes, and its rejoin a second later finds none it can keep.
    yield* answer(undefined);
    yield* tracker.exit();
    yield* TestClock.adjust("1 second");
    yield* quark.until(
      Devices.state,
      (state) => state.guidance.kind === "sections" && state.guidance.phones.state === "needs",
    );
    yield* TestClock.adjust("29 seconds");
    expect(yield* Fiber.join(starting)).toMatchObject({
      _tag: "ADB_UNAVAILABLE",
      message: "Devices can't reach your Android devices now.",
    });
  }),
);

it.effect("an emulator that doesn't boot in five minutes is ended, and its Start says so", () =>
  Effect.gen(function* () {
    const { world, emulators, boots } = yield* computer();
    const { quark } = yield* startDevices(world);
    const starting = yield* Effect.forkScoped(
      Effect.flip(quark.call(Devices.power, { id: ID, on: true })),
    );
    const own = yield* Queue.take(emulators);
    yield* Queue.take(boots);
    yield* TestClock.adjust("5 minutes");
    expect((yield* Fiber.join(starting))._tag).toBe("EMULATOR_DIDNT_START");
    expect(yield* own.ended).toBe(true);
    yield* quark.until(Devices.state, is("off"));
  }),
);

it.effect("Stop while it boots ends it, and its Start hears it was stopped", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, quits } = yield* computer({ holdQuits: true });
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    const starting = yield* Effect.forkScoped(
      Effect.flip(quark.agent.call(Devices.start, { id: ID })),
    );
    const own = yield* Queue.take(emulators);
    const boot = yield* Queue.take(boots);
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    // Android says it booted just after.
    yield* boot.exit(0);
    // Asked to quit, this one doesn't: after fifteen seconds it is ended.
    yield* (yield* Queue.take(quits)).exit(0);
    expect(yield* own.ended).toBe(false);
    yield* TestClock.adjust("15 seconds");
    yield* Fiber.join(stopping);
    expect(yield* own.ended).toBe(true);
    // Its Start heard the Stop: thirty seconds on, one the Stop missed would blame adb.
    yield* TestClock.adjust("30 seconds");
    expect(yield* Fiber.join(starting)).toMatchObject({
      _tag: "START_STOPPED",
      message: "Android phone was stopped before it finished starting.",
    });
    yield* quark.until(Devices.state, is("off"));
    // Stopped, it starts again: another emulator, not the one that was ended.
    yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
    yield* Queue.take(emulators);
  }),
);

it.effect(
  "a computer that won't let the emulator use its processor says so, and starts nothing",
  () =>
    Effect.gen(function* () {
      const { world, emulators } = yield* computer({ accel: 6 });
      const { quark } = yield* startDevices(world);
      expect((yield* Effect.flip(quark.call(Devices.power, { id: ID, on: true })))._tag).toBe(
        "NO_ACCELERATION",
      );
      expect(yield* Queue.size(emulators)).toBe(0);
      const { guidance } = yield* quark.read(Devices.state);
      expect(guidance.kind === "sections" && guidance.emulators).toMatchObject({
        state: "needs",
        line: "Emulators need access to this computer's virtualization.",
      });
    }),
);

it.effect("a phone is turned on and off on the phone itself", () =>
  Effect.gen(function* () {
    const { world, trackers } = yield* computer();
    const { quark } = yield* startDevices(world);
    yield* (yield* Queue.take(trackers)).print(frame("R3CN90TEST1\tdevice model:Pixel_9"));
    yield* quark.until(Devices.state, (state) => state.devices.some((d) => d.kind === "phone"));
    for (const on of [true, false])
      expect(
        yield* Effect.flip(quark.call(Devices.power, { id: "R3CN90TEST1", on })),
      ).toMatchObject({
        _tag: "NOT_STARTABLE",
        message:
          "Devices starts and stops its own Android emulators and Xcode's iOS simulators, not Pixel 9.",
      });
    expect((yield* Effect.flip(quark.call(Devices.power, { id: "gone", on: true })))._tag).toBe(
      "DEVICE_NOT_FOUND",
    );
  }),
);

it.effect("a Stop whose caller leaves still ends the emulator", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers, quits } = yield* computer({ holdQuits: true });
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const starting = yield* Effect.forkScoped(quark.agent.call(Devices.start, { id: ID }));
    const own = yield* Queue.take(emulators);
    yield* tracker.print(frame(`${own.serial}\tdevice model:sdk_gphone64`));
    yield* (yield* Queue.take(boots)).exit(0);
    yield* Fiber.join(starting);
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    yield* (yield* Queue.take(quits)).exit(0);
    // The window closes on its Stop: the emulator, asked to quit, is ended all the same.
    yield* Fiber.interrupt(stopping);
    yield* TestClock.adjust("15 seconds");
    expect(yield* own.ended).toBe(true);
    yield* quark.until(Devices.state, is("off"));
  }),
);

it.effect("a boot that finishes after Stop began leaves the emulator stopping", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers } = yield* computer();
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const starting = yield* Effect.forkScoped(
      Effect.flip(quark.agent.call(Devices.start, { id: ID })),
    );
    const own = yield* Queue.take(emulators);
    const boot = yield* Queue.take(boots);
    yield* tracker.print(frame(`${own.serial}\tdevice model:sdk_gphone64`));
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    yield* quark.until(Devices.state, is("stopping"));
    yield* boot.exit(0);
    // A phone's arrival runs the list through after the boot: it hasn't turned ready.
    yield* tracker.print(
      frame(`${own.serial}\tdevice model:sdk_gphone64`, "R3CN90TEST1\tdevice model:Pixel_9"),
    );
    const listed = yield* quark.until(Devices.state, (state) =>
      state.devices.some((device) => device.kind === "phone"),
    );
    expect(emulator(listed)?.state).toBe("stopping");
    yield* own.exit(0);
    yield* Fiber.join(stopping);
    // Thirty seconds on, a Start the Stop missed would blame adb instead.
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(starting))._tag).toBe("START_STOPPED");
  }),
);

it.effect("a boot wait that breaks reaches its Start as the defect it is", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.gen(function* () {
      return yield* Effect.exit((yield* Emulators).start("phone"));
    }).pipe(
      Effect.provide(Emulators.layer),
      Effect.provideService(Toolchain, {
        paths: { emulator: "emulator" },
        env: {},
      } as unknown as typeof Toolchain.Service),
      Effect.provideService(Adb, {
        run: () => Effect.die("the boot wait broke"),
      } as unknown as typeof Adb.Service),
      Effect.provide(programs(() => Effect.flatMap(running, (program) => program.command))),
    );
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe("the boot wait broke");
  }),
);

it.effect(
  "an emulator whose cleanup breaks still answers its Start, and the next Start works",
  () =>
    Effect.gen(function* () {
      const waits = yield* Queue.unbounded<void>();
      // The first emulator's cleanup breaks and its boot wait never answers;
      // the next emulator boots.
      let emulator = 0;
      let boots = 0;
      const logged: Cause.Cause<unknown>[] = [];
      yield* Effect.gen(function* () {
        const emulators = yield* Emulators;
        const starting = yield* Effect.forkScoped(Effect.exit(emulators.start("phone")));
        yield* Queue.take(waits);
        // Five minutes end the boot wait; letting the emulator go breaks.
        yield* TestClock.adjust("5 minutes");
        const answered = starting.pollUnsafe();
        // Its Start has answered: the boot didn't finish.
        expect(answered && Exit.isSuccess(answered) && Exit.isFailure(answered.value)).toBe(true);
        expect((yield* emulators.running).size).toBe(0);
        // Its own break is in the Log.
        expect(logged.map((cause) => Cause.squash(cause))).toContain("its cleanup broke");
        yield* emulators.start("phone");
        expect((yield* emulators.running).get("phone")?.phase).toBe("ready");
      }).pipe(
        Effect.provide(Emulators.layer),
        Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])),
        Effect.provideService(Toolchain, {
          paths: { emulator: "emulator" },
          env: {},
        } as unknown as typeof Toolchain.Service),
        Effect.provideService(Adb, {
          run: () =>
            boots++ === 0
              ? Effect.andThen(Queue.offer(waits, undefined), Effect.never)
              : Effect.succeed({ code: 0, stdout: "", stderr: "" }),
        } as unknown as typeof Adb.Service),
        Effect.provide(
          programs(() =>
            Effect.flatMap(running, (program) =>
              emulator++ === 0
                ? Effect.andThen(
                    Effect.addFinalizer(() => Effect.die("its cleanup broke")),
                    program.command,
                  )
                : program.command,
            ),
          ),
        ),
      );
    }),
);

/** The roster over one booted simulator, whose each shutdown is handed to the
 * test and runs until the test ends it; `happened` has what was done to it. */
const simulatorRoster = (shutdowns: Queue.Queue<Deferred.Deferred<void>>, happened: string[]) => {
  const none = { changes: Stream.empty };
  return Roster.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Processes, {} as typeof Processes.Service),
        Layer.succeed(Toolchain, {
          ...none,
          facts: Effect.succeed({ profiles: [], tools: { state: "missing", left: [] } }),
        } as unknown as typeof Toolchain.Service),
        Layer.succeed(Adb, {
          ...none,
          facts: Effect.succeed({ devices: [], names: new Map(), versions: new Map() }),
        } as unknown as typeof Adb.Service),
        Layer.succeed(Emulators, {
          ...none,
          running: Effect.succeed(new Map()),
        } as unknown as typeof Emulators.Service),
        Layer.succeed(Simulators, {
          ...none,
          facts: Effect.succeed({
            discovering: false,
            simulators: [{ udid: "SIM", name: "iPhone", os: "iOS", booted: true, tablet: false }],
          }),
          shutdown: () =>
            Effect.gen(function* () {
              const done = yield* Deferred.make<void>();
              yield* Queue.offer(shutdowns, done);
              yield* Deferred.await(done);
              happened.push("shut down");
            }),
          boot: () => Effect.sync(() => happened.push("booted")),
          refresh: Effect.void,
        } as unknown as typeof Simulators.Service),
      ),
    ),
  );
};
/** A simulator's Start asks the person nothing and attaches nothing. */
const asksNobody = <A, E, R>(start: Effect.Effect<A, E, R>) => {
  const never = () => Effect.die("A simulator's Start asks nobody.");
  return start.pipe(
    Effect.provideService(Call, {
      id: "start",
      caller: { kind: "window" },
      agent: undefined,
      ownAgent: undefined,
      attach: never,
    }),
    Effect.provideService(Person, { confirm: never, ask: never, pick: never, notify: never }),
  );
};

it.effect(
  "a Stop runs to its end once begun: its caller leaving doesn't end it, a second joins it, and a Start waits for it",
  () =>
    Effect.gen(function* () {
      const shutdowns = yield* Queue.unbounded<Deferred.Deferred<void>>();
      const happened: string[] = [];
      yield* Effect.gen(function* () {
        const roster = yield* Roster;
        const now = { startImmediately: true };
        const first = yield* Effect.forkScoped(roster.stop("SIM", "person"), now);
        const shutdown = yield* Queue.take(shutdowns);
        // Its caller leaves: the shutdown runs on, and shows.
        yield* Fiber.interrupt(first);
        expect((yield* roster.devices)[0]?.state).toBe("stopping");
        const second = yield* Effect.forkScoped(roster.stop("SIM", "person"), now);
        // A Start meanwhile boots nothing until the shutdown has ended.
        const starting = yield* Effect.forkScoped(asksNobody(roster.start("SIM")), now);
        expect(happened).toEqual([]);
        yield* Deferred.succeed(shutdown, undefined);
        // The second ends with the first's shutdown, and asks for none of its own.
        const ended = yield* Effect.raceFirst(
          Effect.as(Fiber.join(second), "with the first"),
          Effect.as(Queue.take(shutdowns), "with one of its own"),
        );
        expect(ended).toBe("with the first");
        yield* Fiber.join(starting);
        expect(happened).toEqual(["shut down", "booted"]);
      }).pipe(Effect.provide(simulatorRoster(shutdowns, happened)));
    }),
);

/** An emulator Devices started, booted and listed: ready. */
const readyEmulator = (holdQuits = true, holdSyncs = false) =>
  Effect.gen(function* () {
    const { world, emulators, boots, trackers, quits, syncs } = yield* computer({
      holdQuits,
      holdSyncs,
    });
    const { quark, started } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    const starting = yield* Effect.forkScoped(quark.agent.call(Devices.start, { id: ID }));
    const own = yield* Queue.take(emulators);
    yield* tracker.print(frame(`${own.serial}\tdevice model:sdk_gphone64`));
    yield* (yield* Queue.take(boots)).exit(0);
    yield* Fiber.join(starting);
    return { quark, started, own, emulators, boots, tracker, quits, syncs };
  });

it.effect("a Stop has Android write out its files before the emulator quits", () =>
  Effect.gen(function* () {
    const { quark, started, own, quits, syncs } = yield* readyEmulator(true, true);
    yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    const sync = yield* Queue.take(syncs);
    const asked = Effect.map(started, (all) =>
      all.map((each) => each.args.join(" ")).filter((args) => /sync$|emu kill$/.test(args)),
    );
    expect(yield* asked).toEqual([expect.stringMatching(`-s ${own.serial} shell sync$`)]);
    yield* sync.exit(0);
    yield* Queue.take(quits);
    expect(yield* asked).toHaveLength(2);
  }),
);

it.effect("an Android that doesn't answer is stopped all the same", () =>
  Effect.gen(function* () {
    const { quark, own, quits, syncs } = yield* readyEmulator(true, true);
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    const sync = yield* Queue.take(syncs);
    yield* TestClock.adjust("10 seconds");
    yield* Queue.take(quits);
    expect(yield* sync.ended).toBe(true);
    yield* TestClock.adjust("15 seconds");
    yield* Fiber.join(stopping);
    expect(yield* own.ended).toBe(true);
  }),
);

it.effect("an emulator stopped before it has booted is asked to quit at once", () =>
  Effect.gen(function* () {
    const { world, emulators, boots, quits, syncs } = yield* computer({
      holdQuits: true,
      holdSyncs: true,
    });
    const { quark } = yield* startDevices(world, { permissions: { use: true } });
    yield* Effect.forkScoped(Effect.exit(quark.call(Devices.power, { id: ID, on: true })));
    yield* Queue.take(emulators);
    yield* Queue.take(boots);
    yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    const first = yield* Effect.raceFirst(
      Effect.as(Queue.take(quits), "quit"),
      Effect.as(Queue.take(syncs), "sync"),
    );
    expect(first).toBe("quit");
  }),
);

it.effect("a Stop is over at once when its emulator ends while Android writes out", () =>
  Effect.gen(function* () {
    const { quark, own, syncs } = yield* readyEmulator(false, true);
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    const sync = yield* Queue.take(syncs);
    yield* own.exit(1);
    yield* Fiber.join(stopping);
    expect(yield* sync.ended).toBe(true);
  }),
);

it.effect("a second Stop sends no second quit, which could reach the emulator started next", () =>
  Effect.gen(function* () {
    const { quark, started, own, emulators, quits } = yield* readyEmulator();
    const first = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    yield* Queue.take(quits);
    // The window that sent it closes; ten seconds on, another Stop, then a Start.
    yield* Fiber.interrupt(first);
    yield* TestClock.adjust("10 seconds");
    yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    const starting = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
    // The first quit's fifteen seconds end that emulator, and the Start begins
    // another. Thirty more would end a Start that took the old one back.
    yield* TestClock.adjust("5 seconds");
    yield* TestClock.adjust("30 seconds");
    const next = yield* Effect.raceFirst(
      Effect.as(Queue.take(emulators), "an emulator"),
      Effect.raceFirst(
        Effect.as(Queue.take(quits), "a second quit"),
        Effect.as(Fiber.await(starting), "a Start that took the old one"),
      ),
    );
    expect(next).toBe("an emulator");
    expect(yield* own.ended).toBe(true);
    const asked = (yield* started).filter((each) => each.args.join(" ").endsWith("emu kill"));
    expect(asked).toHaveLength(1);
  }),
);

it.effect(
  "the person's Stop of their own Start ends it quietly; an agent's Stop of it says so",
  () =>
    Effect.gen(function* () {
      const { world, emulators, boots } = yield* computer();
      const { quark } = yield* startDevices(world, { permissions: { use: true } });
      const starting = yield* Effect.forkScoped(
        Effect.exit(quark.call(Devices.power, { id: ID, on: true })),
      );
      const own = yield* Queue.take(emulators);
      const boot = yield* Queue.take(boots);
      const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
      // Android says it booted just after; the emulator quits when asked.
      yield* boot.exit(0);
      yield* own.exit(0);
      yield* Fiber.join(stopping);
      yield* quark.until(Devices.state, is("off"));
      // Thirty seconds on, a Start the Stop missed would blame adb.
      yield* TestClock.adjust("30 seconds");
      expect(Exit.isSuccess(yield* Fiber.join(starting))).toBe(true);

      const again = yield* Effect.forkScoped(
        Effect.exit(quark.call(Devices.power, { id: ID, on: true })),
      );
      const next = yield* Queue.take(emulators);
      const nextBoot = yield* Queue.take(boots);
      const agentStop = yield* Effect.forkScoped(quark.agent.call(Devices.stop, { id: ID }));
      yield* nextBoot.exit(0);
      yield* next.exit(0);
      yield* Fiber.join(agentStop);
      yield* TestClock.adjust("30 seconds");
      const stopped = yield* Fiber.join(again);
      expect(Exit.isFailure(stopped) ? Cause.squash(stopped.cause) : "started").toMatchObject({
        _tag: "START_STOPPED",
        message: "Android phone was stopped before it finished starting.",
      });
    }),
);

it.effect("ending the run ends the emulator it started", () =>
  Effect.gen(function* () {
    const { quark, own } = yield* readyEmulator(false);
    yield* quark.stop;
    expect(yield* own.ended).toBe(true);
  }),
);

it.effect("the acceleration check runs once, not again at every Start", () =>
  Effect.gen(function* () {
    const { quark, started, own, emulators, boots, tracker } = yield* readyEmulator(false);
    const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
    yield* own.exit(0);
    yield* Fiber.join(stopping);
    const starting = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
    const next = yield* Queue.take(emulators);
    yield* tracker.print(frame(`${next.serial}\tdevice model:sdk_gphone64`));
    yield* (yield* Queue.take(boots)).exit(0);
    yield* Fiber.join(starting);
    const checks = (yield* started).filter((each) => each.args.includes("-accel-check"));
    expect(checks).toHaveLength(1);
  }),
);

it.live(
  "an occupied adb half skips its port pair, and releasing it lets the next start reuse the first pair",
  () =>
    Effect.gen(function* () {
      const occupied = createServer();
      yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<void>((resolve, reject) => {
              occupied.once("error", reject);
              occupied.listen(FIRST_PORT + 1, "127.0.0.1", resolve);
            }),
        ),
        () => Effect.sync(() => occupied.close()),
      );
      const { world, emulators, boots, trackers } = yield* computer();
      const { quark } = yield* startDevices(world);
      const tracker = yield* Queue.take(trackers);
      const starting = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
      const first = yield* Queue.take(emulators);
      // Past the pair whose adb half is held: which pair that is depends on
      // what else listens on this machine, so only the skip is asserted.
      const firstPort = Number(first.serial.slice("emulator-".length));
      expect(firstPort).toBeGreaterThan(FIRST_PORT);
      expect(firstPort % 2).toBe(0);
      yield* tracker.print(frame(`${first.serial}\tdevice model:sdk_gphone64`));
      yield* (yield* Queue.take(boots)).exit(0);
      yield* Fiber.join(starting);
      const stopping = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: false }));
      yield* first.exit(0);
      yield* Fiber.join(stopping);
      yield* Effect.promise(() => new Promise<void>((resolve) => occupied.close(() => resolve())));
      const restarting = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
      const next = yield* Queue.take(emulators);
      // The released pair is free again: the next start takes one before the first's.
      expect(Number(next.serial.slice("emulator-".length))).toBeLessThan(firstPort);
      yield* tracker.print(frame(`${next.serial}\tdevice model:sdk_gphone64`));
      yield* (yield* Queue.take(boots)).exit(0);
      yield* Fiber.join(restarting);
    }),
);
