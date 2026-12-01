import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { devicesService as Devices } from "../src/service.js";
import { frame, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

it.effect(
  "an external emulator uses its structured AVD name, and one without it uses its model",
  () =>
    Effect.gen(function* () {
      const trackers = yield* Queue.unbounded<Running>();
      const { quark } = yield* startDevices({
        installed: ["tools"],
        protocol: ADB_PROTOCOL,
        start: (each) => {
          if (each.args.includes("track-devices"))
            return Effect.flatMap(running, (program) =>
              Effect.andThen(Queue.offer(trackers, program), program.command),
            );
          if (!named(each, "adb")) return undefined;
          const serial = each.args[each.args.indexOf("-s") + 1];
          const command = each.args.at(-1);
          if (command === "getprop ro.boot.qemu.avd_name")
            return ended({ stdout: serial === "emulator-5554" ? "My_API35\n" : "\n" });
          if (command === "settings get global device_name")
            return ended({ stdout: "sdk gphone64 arm64\n" });
          return ended({ stdout: command === "getprop ro.build.version.release" ? "15\n" : "" });
        },
      });
      yield* (yield* Queue.take(trackers)).print(
        frame(
          "emulator-5554\tdevice model:Initial_model",
          "emulator-5556\tdevice model:Fallback_Model",
        ),
      );
      // The list must acquire the AVD name, rather than merely retain the model.
      const names = yield* quark.until(
        Devices.state,
        (state) =>
          state.devices.some((d) => d.id === "emulator-5554" && d.name !== "Initial model") &&
          state.devices.some((d) => d.id === "emulator-5556" && d.detail === "Android 15"),
      );
      expect(names.devices.find((d) => d.id === "emulator-5554")?.name).toBe("My_API35");
      expect(
        (yield* quark.read(Devices.state)).devices.find((d) => d.id === "emulator-5556")?.name,
      ).toBe("Fallback Model");
    }),
);

const ID = "emulator-5554";
const computer = Effect.gen(function* () {
  const trackers = yield* Queue.unbounded<Running>();
  const reads = yield* Queue.unbounded<{ command: string; program: Running }>();
  const started = yield* startDevices({
    installed: ["tools"],
    protocol: ADB_PROTOCOL,
    start: (each) => {
      const command = each.args.at(-1) ?? "";
      if (each.args.includes("track-devices"))
        return Effect.flatMap(running, (program) =>
          Effect.andThen(Queue.offer(trackers, program), program.command),
        );
      if (
        command === "getprop ro.boot.qemu.avd_name" ||
        command === "getprop ro.build.version.release"
      )
        return Effect.flatMap(running, (program) =>
          Effect.andThen(Queue.offer(reads, { command, program }), program.command),
        );
      return ended();
    },
  });
  const tracker = yield* Queue.take(trackers);
  const arrive = (model: string) =>
    Effect.andThen(
      tracker.print(frame(`${ID}\tdevice model:${model}`)),
      started.quark.until(Devices.state, (state) =>
        state.devices.some((device) => device.id === ID),
      ),
    );
  const leave = Effect.andThen(
    tracker.print(frame()),
    started.quark.until(
      Devices.state,
      (state) => !state.devices.some((device) => device.id === ID),
    ),
  );
  const takeReads = Effect.all([Queue.take(reads), Queue.take(reads)]);
  return { ...started, tracker, arrive, leave, takeReads };
});
type Reads = Effect.Success<typeof computer>["takeReads"];
const answer = (reads: Effect.Success<Reads>, name: string, release: string) =>
  Effect.forEach(reads, ({ command, program }) =>
    Effect.andThen(
      program.print(`${command.endsWith("avd_name") ? name : release}\n`),
      program.exit(),
    ),
  ).pipe(Effect.andThen(TestClock.adjust("0 seconds")));

/** Waits until the emulator's name and version reads have reached the state. */
const settled = (quark: Effect.Success<typeof computer>["quark"], detail: string) =>
  quark.until(Devices.state, (state) =>
    state.devices.some((device) => device.id === ID && device.detail === detail),
  );

it.effect("a disconnected emulator's name and version do not survive into its replacement", () =>
  Effect.gen(function* () {
    const { quark, arrive, leave, takeReads } = yield* computer;
    yield* arrive("Old_model");
    yield* answer(yield* takeReads, "Old_AVD", "15");
    // The answers land as their reads' ends are heard, not within this turn.
    yield* settled(quark, "Android 15");
    expect(
      (yield* quark.read(Devices.state)).devices.find((device) => device.id === ID),
    ).toMatchObject({
      name: "Old_AVD",
      detail: "Android 15",
    });
    yield* leave;
    const fresh = yield* arrive("New_model");
    expect(fresh.devices.find((device) => device.id === ID)).toMatchObject({ name: "New model" });
    expect(fresh.devices.find((device) => device.id === ID)?.detail).toBeUndefined();
  }),
);

it.effect("a late name and version answer cannot overwrite a replacement connection", () =>
  Effect.gen(function* () {
    const { quark, tracker, arrive, leave, takeReads } = yield* computer;
    yield* arrive("Old_model");
    const old = yield* takeReads;
    yield* leave;
    yield* arrive("New_model");
    const fresh = yield* takeReads;
    // Another roster frame does not replace the arriving connection's identity.
    yield* tracker.print(frame(`${ID}\tdevice model:New_model`, "OTHER\toffline model:Other"));
    yield* quark.until(Devices.state, (state) =>
      state.devices.some((device) => device.id === "OTHER"),
    );
    yield* answer(fresh, "Fresh_AVD", "16");
    yield* settled(quark, "Android 16");
    yield* answer(old, "Stale_AVD", "99");
    expect(
      (yield* quark.read(Devices.state)).devices.find((device) => device.id === ID),
    ).toMatchObject({
      name: "Fresh_AVD",
      detail: "Android 16",
    });
  }),
);
