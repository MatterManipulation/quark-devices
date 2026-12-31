import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { defineQuark } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { commandArgs } from "../src/agent-device.js";
import { Adb } from "../src/android/link.js";
import { Emulators } from "../src/android/running.js";
import { Simulators } from "../src/apple/simulators.js";
import { describeCalls } from "../src/describing.js";
import definition from "../src/index.js";
import { outside, owners } from "../src/owners.js";
import { Roster } from "../src/roster.js";
import { devicesService } from "../src/service.js";
import { toolchainPaths } from "../src/toolchain/paths.js";
import { Toolchain } from "../src/toolchain/toolchain.js";
import { deviceWorld, MAC, named } from "./harness.js";
import { ended } from "./programs.js";

const pixel = "avd:private-id";
const iphone = "private-simulator-id";

/** Production owners over the existing program harness. Only the fixture's
 * explicit setup reads Apple's scripted list; describing gets the real roster. */
const world = (name = "iPhone 17") =>
  deviceWorld({
    host: MAC,
    prepare: (dataDir) =>
      Effect.sync(() => {
        const { avd } = toolchainPaths(dataDir, "macos");
        mkdirSync(join(avd, "private-id.avd"), { recursive: true });
        writeFileSync(join(avd, "private-id.ini"), `path=${join(avd, "private-id.avd")}\n`);
        writeFileSync(join(avd, "private-id.avd", "config.ini"), "avd.ini.displayname=Pixel 9\n");
      }),
    start: (program) => {
      if (named(program, "xcode-select"))
        return ended({ stdout: "/Test/Xcode.app/Contents/Developer\n" });
      if (named(program, "xcodebuild")) return ended();
      if (named(program, "xcrun"))
        return ended({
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
              : {
                  devices: {
                    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
                      {
                        udid: iphone,
                        name,
                        state: "Shutdown",
                        isAvailable: true,
                        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
                      },
                    ],
                  },
                },
          ),
        });
      return Effect.die(new Error(`Unexpected program: ${program.file}`));
    },
  });

const rig = Effect.gen(function* () {
  const fixture = yield* world();
  const sources = yield* Deferred.make<{
    roster: typeof Roster.Service;
    simulators: typeof Simulators.Service;
    toolchain: typeof Toolchain.Service;
    adb: typeof Adb.Service;
    emulators: typeof Emulators.Service;
  }>();
  const quark = yield* startQuark(
    defineQuark({
      services: [],
      provide: outside,
      start: Effect.gen(function* () {
        const built = yield* Layer.build(owners);
        yield* Deferred.succeed(sources, {
          roster: Context.get(built, Roster),
          simulators: Context.get(built, Simulators),
          toolchain: Context.get(built, Toolchain),
          adb: Context.get(built, Adb),
          emulators: Context.get(built, Emulators),
        });
        return [];
      }),
    }),
    { provide: fixture.provide },
  );
  const held = yield* Deferred.await(sources);
  yield* held.simulators.refresh;
  const snapshot = Effect.all({
    roster: held.roster.snapshot,
    simulators: held.simulators.facts,
    toolchain: held.toolchain.facts,
    stored: held.toolchain.record.get,
    adb: held.adb.facts,
    emulators: held.emulators.running,
    programs: fixture.started,
    discoveryProbes: fixture.portReads,
  });
  return { ...held, quark, snapshot, say: describeCalls(held.roster) };
});

it.effect(
  "every describing tool names the stored device and platform without changing the roster",
  () =>
    Effect.gen(function* () {
      const r = yield* rig;
      const before = structuredClone(yield* r.snapshot);
      const say = r.say;
      expect(yield* say.start({ id: pixel })).toBe("Start Pixel 9 (Android)");
      expect(yield* say.stop({ id: pixel })).toBe("Stop Pixel 9 (Android)");
      expect(
        yield* say.use({ id: pixel, args: ["fill", "@e3", "secret", "--password=secret"] }),
      ).toBe("Run fill on Pixel 9 (Android)");
      expect(yield* say.logs({ id: pixel, app: "private-app", search: "secret" })).toBe(
        "Read logs on Pixel 9 (Android)",
      );
      expect(yield* say.copy({ id: pixel, path: "/private/secret.txt" })).toBe(
        "Copy a file to Pixel 9 (Android)",
      );
      expect(yield* say.resize({ id: iphone, size: 320 })).toBe(
        "Resize iPhone 17 (iOS) to 320 pixels on its long side",
      );
      expect(yield* say.resize({ id: iphone, size: null })).toBe(
        "Fit iPhone 17 (iOS) to the window",
      );
      expect(yield* r.snapshot).toEqual(before);
      // An explicit fixture edit and refresh changes the next description, not a captured name.
      const { avd } = toolchainPaths(r.quark.dataDir, "macos");
      writeFileSync(join(avd, "private-id.avd", "config.ini"), "avd.ini.displayname=Test phone\n");
      yield* r.toolchain.refresh;
      expect(yield* say.stop({ id: pixel })).toBe("Stop Test phone (Android)");
    }),
);

it.effect(
  "missing devices and a first word that is no command leave the title without repeating arguments",
  () =>
    Effect.gen(function* () {
      const r = yield* rig;
      const before = structuredClone(yield* r.snapshot);
      const say = r.say;
      const id = "missing";
      expect(yield* say.start({ id })).toBeUndefined();
      expect(yield* say.stop({ id })).toBeUndefined();
      expect(yield* say.use({ id, args: ["fill", "secret"] })).toBeUndefined();
      expect(yield* say.logs({ id })).toBeUndefined();
      expect(yield* say.copy({ id, path: "/private/secret.txt" })).toBeUndefined();
      expect(yield* say.resize({ id, size: 320 })).toBeUndefined();
      for (const args of [["--password=secret"], ["Two words", "secret"], [""], []]) {
        expect(yield* say.use({ id: pixel, args })).toBeUndefined();
        expect(yield* say.page({ id: pixel, app: "com.example.app", args })).toBeUndefined();
      }
      expect(yield* r.snapshot).toEqual(before);
    }),
);

it.effect("commands that bypass device pins never name the requested device", () =>
  Effect.gen(function* () {
    const r = yield* rig;
    const before = structuredClone(yield* r.snapshot);
    const say = r.say;
    for (const args of [
      ["react-devtools", "profile", "start", "--metro-device", "iPhone 17", "--metro-port", "8082"],
      ["help"],
      ["help", "fill"],
      ["fill", "--help"],
      ["fill", "--help", "--", "sample"],
    ]) {
      expect(commandArgs({ platform: "android", serial: pixel, session: "qa" }, args)).toEqual({
        args: args.includes("--help")
          ? ["help", args[0]]
          : args[0] === "react-devtools"
            ? [...args, "--session", "qa"]
            : args,
      });
      expect(yield* say.use({ id: pixel, args })).toBeUndefined();
      expect(yield* say.page({ id: pixel, app: "com.example.app", args })).toBeUndefined();
    }
    expect(
      yield* say.page({ id: pixel, app: "com.example.app", args: ["press", "label=Private"] }),
    ).toBe("Run press and read the web page of com.example.app on Pixel 9 (Android)");
    expect(yield* say.page({ id: pixel, app: "com.example.app" })).toBe(
      "Read the web page of com.example.app on Pixel 9 (Android)",
    );
    expect(yield* say.use({ id: pixel, args: ["type", "--", "--help"] })).toBe(
      "Run type on Pixel 9 (Android)",
    );
    // The command is said as the agent gave it, an alias too.
    expect(yield* say.use({ id: pixel, args: ["tap", "@e3"] })).toBe(
      "Run tap on Pixel 9 (Android)",
    );
    expect(yield* say.use({ id: pixel, args: ["longpress", "@e3"] })).toBe(
      "Run longpress on Pixel 9 (Android)",
    );
    expect(yield* r.snapshot).toEqual(before);
  }),
);

it.effect(
  "long and multiline device names keep the platform and resize clause through Matter's cleaner",
  () =>
    Effect.gen(function* () {
      for (const name of ["T".repeat(200), "QA\nphone"]) {
        const fixture = yield* world(name);
        const q = yield* startQuark(definition, {
          provide: fixture.provide,
          permissions: { use: true },
        });
        yield* q.until(devicesService.state, (state) =>
          state.devices.some((device) => device.id === iphone),
        );
        const line = yield* q.agent.describe(devicesService.resize, { id: iphone, size: 1200 });
        expect(line).toMatch(/^Resize .+ \(iOS\) to 1200 pixels on its long side$/u);
        expect([...(line ?? "")].length).toBeLessThanOrEqual(120);
        expect(line).not.toMatch(/[\r\n]/u);
        if (name.includes("\n"))
          expect(line).toBe("Resize QA phone (iOS) to 1200 pixels on its long side");
      }
    }),
);
