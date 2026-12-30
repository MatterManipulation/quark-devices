// A roster change ends work and its recorded program, without a real signal.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { devicesService as Devices } from "../src/service.js";
import { agentDevice, frame, LINUX, MAC, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const PHONE = "test-phone";
const hand = (to: Queue.Queue<Running>) =>
  Effect.flatMap(running, (program) => Effect.andThen(Queue.offer(to, program), program.command));

for (const operation of [
  "use",
  "logs",
  "screenshot",
  "install",
  "copy",
  "copyFile",
  "openLink",
  "devMenu",
  "appearance",
  "setAppearance",
  "takeScreenshot",
  "glance",
] as const) {
  it.effect(`${operation} ends with its program when the phone leaves`, () =>
    Effect.gen(function* () {
      const commands = yield* Queue.unbounded<Running>();
      const trackers = yield* Queue.unbounded<Running>();
      const stand = agentDevice(commands);
      let waiting = false;
      const { quark } = yield* startDevices(
        {
          host: LINUX,
          installed: ["tools"],
          protocol: ADB_PROTOCOL,
          start: (each) => {
            const agent = stand(each);
            if (agent) return agent;
            if (!named(each, "adb")) return undefined;
            if (each.args.includes("track-devices")) return hand(trackers);
            if (waiting && each.args.includes(PHONE)) return hand(commands);
            return ended();
          },
        },
        { permissions: { use: true } },
      );
      const tracker = yield* Queue.take(trackers);
      yield* tracker.print(frame(`${PHONE}\tdevice model:Pixel_9`));
      yield* quark.until(Devices.state, (state) =>
        state.devices.some((d) => d.id === PHONE && d.state === "ready"),
      );
      const path = join(quark.dataDir, "test.apk");
      writeFileSync(path, "app");
      waiting = true;
      const input = {
        id: PHONE,
        path,
        args: ["wait", "text", "Never", "600000"],
        url: "https://example.com",
        appearance: "dark" as const,
      };
      const work: Effect.Effect<unknown, unknown> =
        operation === "use"
          ? quark.agent.call(Devices.use, { id: PHONE, args: input.args })
          : operation === "logs"
            ? quark.call(Devices.logs, { id: PHONE })
            : operation === "screenshot"
              ? quark.agent.call(Devices.screenshot, { id: PHONE })
              : operation === "install"
                ? quark.call(Devices.install, { id: PHONE, path })
                : operation === "copy"
                  ? quark.agent.call(Devices.copy, { id: PHONE, path })
                  : operation === "copyFile"
                    ? quark.call(Devices.copyFile, { id: PHONE, path })
                    : operation === "openLink"
                      ? quark.call(Devices.openLink, { id: PHONE, url: input.url })
                      : operation === "devMenu"
                        ? quark.call(Devices.devMenu, { id: PHONE })
                        : operation === "appearance"
                          ? quark.call(Devices.appearance, { id: PHONE })
                          : operation === "setAppearance"
                            ? quark.call(Devices.setAppearance, {
                                id: PHONE,
                                appearance: input.appearance,
                              })
                            : operation === "glance"
                              ? quark.call(Devices.glance, { id: PHONE })
                              : quark.call(Devices.takeScreenshot, { id: PHONE });
      const call = yield* Effect.forkScoped(Effect.exit(work));
      const program = yield* Queue.take(commands);
      yield* tracker.print(frame());
      yield* quark.until(Devices.state, (state) => !state.devices.some((d) => d.id === PHONE));
      yield* TestClock.adjust("1 millis");
      expect(yield* program.ended).toBe(true);
      const result = yield* Fiber.join(call);
      expect((yield* quark.read(Devices.state)).drivers[PHONE]).toBeUndefined();
      expect(Exit.isFailure(result) && Cause.squash(result.cause)).toMatchObject({
        _tag: "DEVICE_GONE",
        message: "Pixel 9 is gone.",
      });
    }),
  );
}

it.effect.each(["agent", "person", "outside"] as const)(
  "%s stopping a simulator ends its running command; stop and resize name the device",
  (by) =>
    Effect.gen(function* () {
      const commands = yield* Queue.unbounded<Running>();
      const shutdowns = yield* Queue.unbounded<Running>();
      const stand = agentDevice(commands);
      let booted = true;
      const { quark } = yield* startDevices(
        {
          host: MAC,
          start: (each) => {
            const agent = stand(each);
            if (agent) return agent;
            if (named(each, "xcode-select"))
              return ended({ stdout: "/Test/Xcode.app/Contents/Developer\n" });
            if (named(each, "xcodebuild")) return ended();
            if (!named(each, "xcrun")) return undefined;
            if (each.args.includes("runtimes"))
              return ended({
                stdout: JSON.stringify({
                  runtimes: [
                    {
                      identifier: "ios26",
                      name: "iOS 26",
                      version: "26.0",
                      platform: "iOS",
                      isAvailable: true,
                    },
                  ],
                }),
              });
            if (each.args.includes("devices"))
              return ended({
                stdout: JSON.stringify({
                  devices: {
                    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
                      {
                        udid: "SIM",
                        name: "iPhone Test",
                        state: booted ? "Booted" : "Shutdown",
                        isAvailable: true,
                        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
                      },
                    ],
                  },
                }),
              });
            if (each.args.includes("shutdown")) {
              booted = false;
              return hand(shutdowns);
            }
            return ended();
          },
        },
        { permissions: { use: true } },
      );
      yield* quark.until(Devices.state, (state) =>
        state.devices.some((d) => d.id === "SIM" && d.state === "ready"),
      );
      const call = yield* Effect.forkScoped(
        Effect.flip(
          quark.agent.call(Devices.use, { id: "SIM", args: ["wait", "text", "Never", "600000"] }),
        ),
      );
      const program = yield* Queue.take(commands);
      const stop = yield* Effect.forkScoped(
        Effect.gen(function* () {
          if (by === "agent") return yield* quark.agent.call(Devices.stop, { id: "SIM" });
          if (by === "person") yield* quark.call(Devices.power, { id: "SIM", on: false });
          else {
            booted = false;
            yield* quark.agent.call(Devices.list);
          }
          return by;
        }),
      );
      const shutdown = by === "outside" ? undefined : yield* Queue.take(shutdowns);
      if (by === "outside")
        yield* quark.until(Devices.state, (state) =>
          state.devices.some((d) => d.id === "SIM" && d.state === "off"),
        );
      yield* TestClock.adjust("1 millis");
      expect(yield* program.ended).toBe(true);
      expect(yield* Fiber.join(call)).toMatchObject({
        _tag: "DEVICE_STOPPED",
        message: "iPhone Test was stopped.",
      });
      if (shutdown) yield* shutdown.exit();
      expect(yield* Fiber.join(stop)).toBe(by === "agent" ? "Stopped iPhone Test." : by);
      expect(yield* quark.agent.call(Devices.resize, { id: "SIM", size: 600 })).toBe(
        "Resized iPhone Test to 600 pixels on its long side.",
      );
      expect(yield* quark.agent.call(Devices.resize, { id: "SIM", size: null })).toBe(
        "Fit iPhone Test to the window.",
      );
    }),
);
