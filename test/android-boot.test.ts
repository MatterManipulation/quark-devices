import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { type Device, devicesService as Devices } from "../src/service.js";
import { frame, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const ID = "emulator-5554";
const pendingBoot = (devices: readonly Device[]) => {
  const device = devices.find((each) => each.id === ID);
  return (
    device?.state === "ready" &&
    device.screen.platform === "android" &&
    device.screen.booting === true
  );
};
const computer = Effect.gen(function* () {
  const trackers = yield* Queue.unbounded<Running>();
  const boots = yield* Queue.unbounded<Running>();
  const hand = (queue: Queue.Queue<Running>) =>
    Effect.flatMap(running, (program) =>
      Effect.andThen(Queue.offer(queue, program), program.command),
    );
  const started = yield* startDevices({
    installed: ["tools"],
    protocol: ADB_PROTOCOL,
    start: (each) => {
      if (!named(each, "adb")) return undefined;
      if (each.args.includes("track-devices")) return hand(trackers);
      if (each.args.at(-1) === "getprop sys.boot_completed") return hand(boots);
      return ended();
    },
  });
  const tracker = yield* Queue.take(trackers);
  yield* tracker.print(frame(`${ID}\tdevice model:Pixel`));
  const state = yield* started.quark.until(Devices.state, (state) =>
    state.devices.some((device) => device.id === ID),
  );
  yield* TestClock.adjust("10 seconds");
  return { ...started, state, tracker, boots };
});

it.effect(
  "adb's ready transport leaves appearance pending until Android's boot-completed property",
  () =>
    Effect.gen(function* () {
      const { quark, state, boots } = yield* computer;
      expect(pendingBoot(state.devices)).toBe(true);
      const first = yield* Queue.take(boots);
      yield* first.print("0\n");
      yield* first.exit();
      yield* TestClock.adjust("9 seconds");
      expect(pendingBoot((yield* quark.read(Devices.state)).devices)).toBe(true);
      expect(yield* Queue.size(boots)).toBe(0);
      yield* TestClock.adjust("1 second");
      expect(yield* Queue.size(boots)).toBe(1);
      const completed = yield* Queue.take(boots);
      yield* completed.print("1\n");
      yield* completed.exit();
      yield* quark.until(Devices.state, (state) => !pendingBoot(state.devices));
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.size(boots)).toBe(0);
    }),
);

it.effect("an old boot answer cannot complete an emulator that disconnected and returned", () =>
  Effect.gen(function* () {
    const { quark, state, tracker, boots } = yield* computer;
    expect(pendingBoot(state.devices)).toBe(true);
    const old = yield* Queue.take(boots);
    yield* tracker.print(frame());
    yield* quark.until(Devices.state, (state) => !state.devices.some((device) => device.id === ID));
    yield* tracker.print(frame(`${ID}\tdevice model:New_Pixel`));
    yield* quark.until(Devices.state, (state) =>
      state.devices.some((device) => device.name === "New Pixel"),
    );
    yield* old.print("1\n");
    yield* old.exit();
    yield* TestClock.adjust("10 seconds");
    expect(pendingBoot((yield* quark.read(Devices.state)).devices)).toBe(true);
    expect(yield* Queue.size(boots)).toBe(1);
    const fresh = yield* Queue.take(boots);
    yield* fresh.print("1\n");
    yield* fresh.exit();
    yield* quark.until(Devices.state, (state) => !pendingBoot(state.devices));
  }),
);
