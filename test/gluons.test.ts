import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { devices } from "../public/devices.js";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { DeviceGluon, deviceHolders } from "../src/gluons.js";
import type { Device } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { toolchainPaths } from "../src/toolchain/paths.js";
import { frame, LINUX, MAC, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const off: Device = {
  id: "EXACT-SIM",
  name: "Demo iPhone",
  kind: "simulator",
  startable: true,
  tablet: false,
  state: "off",
};

const holdersOf = (devices: Effect.Effect<readonly Device[]>) =>
  deviceHolders(Effect.map(devices, (devices) => ({ devices, complete: true })));

it.effect("describes each device's kind, including tablets with phone-like names", () =>
  Effect.gen(function* () {
    const roster: readonly Device[] = [
      { ...off, name: "Look2 iPhone" },
      { ...off, id: "named-ipad", name: "My IPAD", tablet: true },
      { ...off, id: "named-emulator", name: "Android emulator", kind: "emulator" },
      { ...off, id: "named-phone", name: "My Android phone", kind: "phone" },
      { ...off, id: "partial", name: "My iPhoneish" },
      { ...off, id: "ipad", name: "Demo iPhone", tablet: true },
      { ...off, id: "iphone", name: "Demo tablet" },
      { ...off, id: "emulator", kind: "emulator", tablet: true },
      { ...off, id: "phone", kind: "phone", tablet: false },
    ];
    const holders = holdersOf(Effect.succeed(roster));
    const statuses = yield* Effect.forEach(roster, ({ id }) => holders.describe({ id }));
    expect(statuses.map((row) => "status" in row && row.status)).toEqual([
      "simulator · Off",
      "simulator · Off",
      "Off",
      "Off",
      "iPhone simulator · Off",
      "iPad simulator · Off",
      "iPhone simulator · Off",
      "Android emulator · Off",
      "Android phone · Off",
    ]);
  }),
);

it.effect("finds devices by name from the known snapshot, with bounded results", () =>
  Effect.gen(function* () {
    const holders = holdersOf(
      Effect.succeed([
        off,
        { ...off, id: "second", name: "Second iPhone" },
        { ...off, id: "android", name: "Android phone", kind: "phone" },
      ]),
    );
    expect(yield* holders.find({ query: "IPHONE", limit: 1 })).toEqual({
      items: [{ id: off.id, title: off.name }],
      more: true,
    });
    expect(yield* holders.find({ query: "Android", limit: 5 })).toEqual({
      items: [{ id: "android", title: "Android phone" }],
      more: false,
    });
  }),
);

it.effect(
  "offers only running devices without typing, and finds the rest by name in roster order",
  () =>
    Effect.gen(function* () {
      const tablet = { ...off, id: "tablet", name: "iPad", tablet: true };
      const running: Device = {
        ...off,
        id: "running",
        name: "Running iPhone",
        state: "ready",
        screen: { platform: "ios", udid: "running" },
      };
      const holders = holdersOf(Effect.succeed([tablet, off, running]));
      const found = yield* holders.find({ limit: 5 });
      expect(found.items.map((item) => item.id)).toEqual(["running"]);
      expect(found.more).toBe(false);
      expect(yield* holders.find({ query: "  ", limit: 5 })).toEqual(found);
      expect((yield* holders.find({ query: "i", limit: 5 })).items.map((item) => item.id)).toEqual([
        "running",
        off.id,
        "tablet",
      ]);
    }),
);

it.effect("describes the same device off, on and gone without a device read", () =>
  Effect.gen(function* () {
    const known = yield* Ref.make<readonly Device[]>([off]);
    const holders = holdersOf(Ref.get(known));
    expect(yield* holders.describe({ id: off.id })).toEqual({
      title: off.name,
      status: "simulator · Off",
    });
    yield* Ref.set(known, [{ ...off, state: "ready", screen: { platform: "ios", udid: off.id } }]);
    expect(yield* holders.describe({ id: off.id })).toEqual({
      title: off.name,
      status: "simulator · On",
    });
    yield* Ref.set(known, []);
    expect(yield* holders.describe({ id: off.id })).toEqual({ gone: true });
  }),
);

it.effect("the running quark serves cached contract and gluon reads without another program", () =>
  Effect.gen(function* () {
    const { quark, started } = yield* startDevices({ host: LINUX, start: () => undefined });
    yield* quark.until(devicesService.state, (state) =>
      state.devices.some((device) => device.id === "avd:phone"),
    );
    const before = yield* started;
    expect(yield* quark.call(devices.v1.list)).toContainEqual({
      id: "avd:phone",
      name: "Android phone",
      kind: "emulator",
      state: "off",
    });
    expect(yield* quark.call(DeviceGluon.find, { query: "Android", limit: 5 })).toEqual({
      items: [{ id: "avd:phone", title: "Android phone" }],
      more: false,
    });
    expect(yield* quark.call(DeviceGluon.describe, { id: "avd:phone" })).toEqual({
      title: "Android phone",
      status: "emulator · Off",
    });
    expect(yield* started).toEqual(before);
  }),
);

it.effect("a held phone stays unknown until discovery answers, then can leave and return", () =>
  Effect.gen(function* () {
    const trackers = yield* Queue.unbounded<Running>();
    const { quark } = yield* startDevices({
      host: LINUX,
      installed: ["tools"],
      protocol: ADB_PROTOCOL,
      start: (started) =>
        named(started, "adb") && started.args.includes("track-devices")
          ? Effect.flatMap(running, (program) =>
              Queue.offer(trackers, program).pipe(Effect.andThen(program.command)),
            )
          : ended(),
    });
    const tracker = yield* Queue.take(trackers);
    const id = "held-phone";
    expect(yield* Effect.flip(quark.call(DeviceGluon.describe, { id }))).toMatchObject({
      code: "DEVICES_NOT_READY",
    });
    expect(
      yield* Effect.flip(quark.call(DeviceGluon.find, { query: "Held phone", limit: 5 })),
    ).toMatchObject({ code: "DEVICES_NOT_READY" });
    const arrives = frame(`${id}\tunauthorized model:Held_phone transport_id:1`);
    yield* tracker.print(arrives);
    yield* quark.until(devicesService.state, (state) =>
      state.devices.some((device) => device.id === id),
    );
    expect(yield* quark.call(DeviceGluon.describe, { id })).toMatchObject({ title: "Held phone" });
    expect((yield* quark.call(DeviceGluon.find, { query: "Held", limit: 5 })).items).toEqual([
      { id, title: "Held phone" },
    ]);
    yield* tracker.print(frame());
    yield* quark.until(
      devicesService.state,
      (state) => !state.devices.some((device) => device.id === id),
    );
    expect(yield* quark.call(DeviceGluon.describe, { id })).toEqual({ gone: true });
    yield* tracker.print(arrives);
    yield* quark.until(devicesService.state, (state) =>
      state.devices.some((device) => device.id === id),
    );
    expect(yield* quark.call(DeviceGluon.describe, { id })).toMatchObject({ title: "Held phone" });
  }),
);

it.effect(
  "stored emulator profiles are found and described at startup, before discovery runs",
  () =>
    Effect.gen(function* () {
      const { quark, started } = yield* startDevices({
        host: LINUX,
        discover: false,
        start: () => undefined,
        prepare: (dataDir) =>
          Effect.sync(() => {
            const { avd } = toolchainPaths(dataDir, "linux");
            mkdirSync(join(avd, "kept.avd"), { recursive: true });
            writeFileSync(join(avd, "kept.ini"), `path=${join(avd, "kept.avd")}\n`);
            writeFileSync(
              join(avd, "kept.avd", "config.ini"),
              "avd.ini.displayname=Kept emulator\n",
            );
          }),
      });
      expect(yield* quark.call(DeviceGluon.describe, { id: "avd:kept" })).toEqual({
        title: "Kept emulator",
        status: "Android · Off",
      });
      expect(yield* quark.call(DeviceGluon.find, { query: "Kept", limit: 5 })).toEqual({
        items: [{ id: "avd:kept", title: "Kept emulator" }],
        more: false,
      });
      expect(yield* started).toEqual([]);
    }),
);

for (const android of ["not set up", "incompatible", "failed"] as const) {
  it.effect(`a deleted held simulator is gone when Android is ${android}`, () =>
    Effect.gen(function* () {
      const id = "held-simulator";
      let simulators = [
        {
          udid: id,
          name: "Held simulator",
          state: "Shutdown",
          isAvailable: true,
          deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
        },
      ];
      const { quark, started } = yield* startDevices({
        host: MAC,
        installed: android === "not set up" ? [] : ["tools"],
        ...(android === "incompatible" ? { protocol: ADB_PROTOCOL - 1 } : {}),
        start: (started) => {
          if (named(started, "xcode-select"))
            return ended({ stdout: "/Test/Xcode.app/Contents/Developer\n" });
          if (named(started, "xcodebuild")) return ended();
          if (named(started, "xcrun"))
            return ended({
              stdout: JSON.stringify(
                started.args.includes("runtimes")
                  ? {
                      runtimes: [
                        {
                          identifier: "ios26",
                          name: "iOS 26",
                          version: "26.0",
                          platform: "iOS",
                          isAvailable: true,
                        },
                      ],
                    }
                  : { devices: { "com.apple.CoreSimulator.SimRuntime.iOS-26-0": simulators } },
              ),
            });
          return ended({ code: 1 });
        },
      });
      yield* quark.call(devicesService.list);
      expect(yield* quark.call(DeviceGluon.describe, { id })).toMatchObject({
        title: "Held simulator",
      });
      simulators = [];
      yield* quark.call(devicesService.act, { action: "check-xcode" });
      expect(yield* quark.call(DeviceGluon.describe, { id })).toEqual({ gone: true });
      expect(yield* quark.call(DeviceGluon.find, { query: "Held simulator", limit: 5 })).toEqual({
        items: [],
        more: false,
      });
      if (android === "not set up")
        expect((yield* started).some((program) => named(program, "adb"))).toBe(false);
    }),
  );
}
