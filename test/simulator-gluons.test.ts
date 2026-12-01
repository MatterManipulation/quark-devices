import { expect, it } from "@effect/vitest";
import { ProcessFailed } from "@matter/sdk";
import { defineQuark, implement } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Adb, AdbPort } from "../src/android/link.js";
import { Emulators } from "../src/android/running.js";
import { Simulators } from "../src/apple/simulators.js";
import { DeviceGluon, deviceHolders } from "../src/gluons.js";
import { type DeviceSnapshot, Roster } from "../src/roster.js";
import { Computer } from "../src/toolchain/host.js";
import { Toolchain } from "../src/toolchain/toolchain.js";
import { MAC, named } from "./harness.js";
import { ended, programs } from "./programs.js";

const id = "held-simulator";
const device = {
  udid: id,
  name: "Held simulator",
  state: "Shutdown",
  isAvailable: true,
  deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
};
const readFailed = new ProcessFailed({
  command: "xcode-select",
  reason: "OUTPUT_FAILED",
  description: "The read failed.",
});

/** The real roster and simulator owner, exposed through the same gluon handlers.
 * Only Apple's programs are scripted; no device, adb or emulator is started. */
const rig = (failed = false) =>
  Effect.gen(function* () {
    const knobs = {
      failed,
      runtimesFailed: false,
      listFailed: false,
      devices: [device] as readonly (typeof device)[],
      reading: Effect.void as Effect.Effect<void>,
    };
    const sources = yield* Deferred.make<{
      roster: typeof Roster.Service;
      simulators: typeof Simulators.Service;
    }>();
    const definition = defineQuark({
      services: [DeviceGluon],
      provide: Layer.mergeAll(
        Layer.succeed(Computer, MAC),
        Layer.succeed(AdbPort, { protocol: Effect.succeed(undefined) }),
      ),
      start: Effect.gen(function* () {
        const domain = Roster.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(Simulators.layer, Emulators.layer)),
          Layer.provideMerge(Adb.layer),
          Layer.provideMerge(Toolchain.layer),
        );
        const built = yield* Layer.build(domain);
        const roster = Context.get(built, Roster);
        yield* Deferred.succeed(sources, { roster, simulators: Context.get(built, Simulators) });
        return [implement(DeviceGluon, deviceHolders(roster.snapshot))];
      }),
    });
    const quark = yield* startQuark(definition, {
      provide: programs((program) => {
        if (named(program, "xcode-select"))
          return knobs.reading.pipe(
            Effect.map(() =>
              knobs.failed
                ? { ...ended(), stdout: Stream.fail(readFailed) }
                : ended({ stdout: "/Test/Xcode.app/Contents/Developer\n" }),
            ),
          );
        if (named(program, "xcodebuild")) return ended();
        if (named(program, "xcrun"))
          return ended({
            code: (program.args.includes("runtimes") ? knobs.runtimesFailed : knobs.listFailed)
              ? 1
              : 0,
            stderr: "A scripted read failure.",
            stdout: JSON.stringify(
              program.args.includes("runtimes")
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
                : { devices: { "com.apple.CoreSimulator.SimRuntime.iOS-26-0": knobs.devices } },
            ),
          });
        return Effect.die(new Error(`Unexpected program: ${program.file}`));
      }),
    });
    return { quark, ...(yield* Deferred.await(sources)), knobs };
  });

it.effect(
  "an unchanged refresh after the first answer leaves every roster snapshot unchanged",
  () =>
    Effect.gen(function* () {
      const r = yield* rig();
      yield* r.simulators.refresh;
      const before = yield* r.roster.snapshot;
      expect(before.complete).toBe(true);
      const snapshots: DeviceSnapshot[] = [];
      const watching = yield* Deferred.make<void>();
      yield* r.roster.changes.pipe(
        Stream.runForEach(() =>
          r.roster.snapshot.pipe(
            Effect.tap((snapshot) => Effect.sync(() => snapshots.push(snapshot))),
            Effect.andThen(Deferred.succeed(watching, undefined)),
          ),
        ),
        Effect.forkScoped,
      );
      yield* Deferred.await(watching);
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      r.knobs.reading = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      const refreshing = yield* Effect.forkScoped(r.simulators.refresh);
      yield* Deferred.await(entered);
      expect(yield* r.roster.snapshot).toEqual(before);
      expect(yield* r.quark.call(DeviceGluon.describe, { id: "deleted-simulator" })).toEqual({
        gone: true,
      });
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(refreshing);
      expect(yield* r.roster.snapshot).toEqual(before);
      expect(snapshots.length).toBeGreaterThan(0);
      for (const snapshot of snapshots) expect(snapshot).toEqual(before);
    }),
);

for (const failure of ["read", "runtimes", "list"] as const) {
  it.effect(
    `a failed ${failure} refresh after a good answer keeps the held simulator described`,
    () =>
      Effect.gen(function* () {
        const r = yield* rig();
        yield* r.simulators.refresh;
        if (failure === "read") {
          r.knobs.failed = true;
          expect(yield* Effect.flip(r.simulators.refresh)).toMatchObject({
            code: "PROCESS_FAILED",
          });
        } else {
          if (failure === "runtimes") r.knobs.runtimesFailed = true;
          else r.knobs.listFailed = true;
          yield* r.simulators.refresh;
          expect((yield* r.simulators.facts).xcode?.kind).toBe("failed");
        }
        expect(yield* r.quark.call(DeviceGluon.describe, { id })).toEqual({
          title: device.name,
          status: "iPhone · Off",
        });
        expect((yield* r.roster.snapshot).complete).toBe(true);
      }),
  );
}

for (const returns of [true, false]) {
  it.effect(
    `a failed first read stays not ready until a good read ${returns ? "finds the held simulator" : "establishes absence"}`,
    () =>
      Effect.gen(function* () {
        const r = yield* rig(true);
        expect(yield* Effect.flip(r.simulators.refresh)).toMatchObject({ code: "PROCESS_FAILED" });
        expect(yield* Effect.flip(r.quark.call(DeviceGluon.describe, { id }))).toMatchObject({
          code: "DEVICES_NOT_READY",
        });
        expect((yield* r.roster.snapshot).complete).toBe(false);
        r.knobs.failed = false;
        r.knobs.devices = returns ? [device] : [];
        yield* r.simulators.refresh;
        expect(yield* r.quark.call(DeviceGluon.describe, { id })).toEqual(
          returns ? { title: device.name, status: "iPhone · Off" } : { gone: true },
        );
        expect((yield* r.roster.snapshot).complete).toBe(true);
      }),
  );
}
