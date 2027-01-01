// What a refresh asks of Apple's tools once Xcode has been found ready, and how
// soon the window says so when Xcode stops being ready while Devices runs.
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { devicesService as Devices, type DevicesState } from "../src/service.js";
import { MAC, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const ID = "SIM";
const RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-26-0";
const CHECKS = ["-p", "-checkFirstLaunchStatus", "runtimes", "devices"];

/** A Mac whose Xcode is ready, as `mac` says it is from then on. */
const computer = Effect.gen(function* () {
  const mac = {
    developer: "/Applications/Xcode.app/Contents/Developer",
    firstLaunch: false,
    runtime: true,
    /** How many of the next simulator lists fail. */
    listFails: 0,
    boots: true,
    booted: true,
    hung: undefined as Running | undefined,
  };
  const { quark, started } = yield* startDevices({
    host: MAC,
    start: (each) => {
      if (named(each, "xcode-select")) return ended({ stdout: `${mac.developer}\n` });
      if (named(each, "xcodebuild")) return ended({ code: mac.firstLaunch ? 69 : 0 });
      if (!named(each, "xcrun")) return undefined;
      if (each.args.includes("bootstatus")) return ended({ code: mac.boots ? 0 : 1 });
      if (each.args.includes("runtimes"))
        return ended({
          stdout: JSON.stringify({
            runtimes: mac.runtime
              ? [
                  {
                    identifier: RUNTIME,
                    name: "iOS 26.0",
                    version: "26.0",
                    platform: "iOS",
                    isAvailable: true,
                  },
                ]
              : [],
          }),
        });
      if (!each.args.includes("devices")) return ended({ stdout: "light\n" });
      if (mac.hung) return mac.hung.command;
      if (mac.listFails > 0) {
        mac.listFails--;
        return ended({ code: 72, stderr: "xcrun: error: a scripted failure" });
      }
      const simulator = (udid: string, state: string) => ({
        udid,
        name: `iPhone ${udid}`,
        state,
        isAvailable: true,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      });
      return ended({
        stdout: JSON.stringify({
          devices: mac.runtime
            ? {
                [RUNTIME]: [
                  simulator(ID, mac.booted ? "Booted" : "Shutdown"),
                  simulator("OFF", "Shutdown"),
                ],
              }
            : {},
        }),
      });
    },
  });
  yield* quark.until(Devices.state, (state) => state.devices.some((each) => each.id === ID));
  // The start's own read, the first list and the first paced check have all ended.
  yield* quark.call(Devices.open).pipe(Effect.ignore);
  /** Apple's programs that `work` starts, each by its telling argument. */
  const during = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const before = (yield* started).length;
      yield* work;
      return (yield* started)
        .slice(before)
        .filter((each) => each.file.startsWith("/usr/bin/"))
        .map(({ args }) =>
          args[1] === "list" ? (args.includes("runtimes") ? "runtimes" : "devices") : args[0],
        );
    });
  const appearance = quark.call(Devices.appearance, { id: ID });
  /** Waits until the window's state `holds`. Bounded in real time, as a look
   * for Xcode's folder reads the disk: else a miss would hang, not fail. */
  const soon = (holds: (state: DevicesState) => boolean) =>
    Effect.gen(function* () {
      for (let tries = 0; tries < 100; tries++) {
        if (holds(yield* quark.read(Devices.state))) return;
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)));
      }
      expect(yield* quark.read(Devices.state)).toSatisfy(holds);
    });
  const says = (words: string) => soon(line(words));
  return {
    mac,
    quark,
    started,
    during,
    appearance,
    soon,
    says,
    pace: TestClock.adjust("10 seconds"),
  };
});

const simulatorsOf = (state: DevicesState) =>
  state.guidance.kind === "unsupported" ? undefined : state.guidance.simulators;
const line = (words: string) => (state: DevicesState) => {
  const section = simulatorsOf(state);
  return section !== undefined && "line" in section && section.line?.includes(words) === true;
};

it.effect("an action and a paced check on a ready Xcode ask only for the simulators", () =>
  Effect.gen(function* () {
    const { during, appearance, pace } = yield* computer;
    expect(yield* during(appearance)).toEqual(["devices", "simctl"]);
    expect(yield* during(pace)).toEqual(["devices"]);
  }),
);

for (const asks of ["action", "paced check"] as const)
  it.effect(`a simulator shut down outside Devices is off at the next ${asks}`, () =>
    Effect.gen(function* () {
      const { mac, soon, during, appearance, pace } = yield* computer;
      mac.booted = false;
      if (asks === "paced check") expect(yield* during(pace)).toEqual(["devices"]);
      else {
        // The action itself never runs: only the list that refused it did.
        const ran = yield* during(
          Effect.map(Effect.flip(appearance), (failed) =>
            expect(failed).toMatchObject({ _tag: "DEVICE_STOPPED" }),
          ),
        );
        expect(ran).toEqual(["devices"]);
      }
      yield* soon(({ devices }) => devices.find((each) => each.id === ID)?.state === "off");
    }),
  );

it.effect("a window's open, an agent's list and Check again check Xcode too", () =>
  Effect.gen(function* () {
    const { quark, during } = yield* computer;
    expect(yield* during(Effect.ignore(quark.call(Devices.open)))).toEqual(CHECKS);
    expect(yield* during(quark.agent.call(Devices.list))).toEqual(CHECKS);
    expect(yield* during(quark.call(Devices.act, { action: "check-xcode" }))).toEqual(CHECKS);
  }),
);

for (const [why, change, words] of [
  [
    "Xcode removed or switched to the command line tools",
    { developer: "/Library/Developer/CommandLineTools", listFails: 1 },
    "Simulators need Xcode",
  ],
  [
    "a license or first launch pending again, which simctl refuses to list with",
    { firstLaunch: true, listFails: 1 },
    "Xcode needs to finish setting up",
  ],
  ["the last iOS runtime deleted", { runtime: false }, "Xcode doesn't have iOS"],
  ["simctl failing", { listFails: 99 }, "couldn't read Xcode's simulators"],
] as const)
  it.effect(`${why}: the next paced check says so`, () =>
    Effect.gen(function* () {
      const { mac, says, pace } = yield* computer;
      Object.assign(mac, change);
      yield* pace;
      yield* says(words);
    }),
  );

it.effect("an action on a simulator whose Xcode went away fails as gone, in that action", () =>
  Effect.gen(function* () {
    const { mac, says, appearance } = yield* computer;
    Object.assign(mac, { developer: "/Library/Developer/CommandLineTools", listFails: 1 });
    expect(yield* Effect.flip(appearance)).toMatchObject({ _tag: "DEVICE_GONE" });
    yield* says("Simulators need Xcode");
  }),
);

it.effect("one failed list is asked again before anything is said", () =>
  Effect.gen(function* () {
    const { mac, quark, during, appearance } = yield* computer;
    mac.listFails = 1;
    expect(yield* during(appearance)).toEqual(["devices", ...CHECKS, "simctl"]);
    expect(simulatorsOf(yield* quark.read(Devices.state))?.state).toBe("ready");
  }),
);

it.effect("Xcode is checked with each read until it is ready again", () =>
  Effect.gen(function* () {
    const { mac, quark, during, pace } = yield* computer;
    mac.firstLaunch = true;
    yield* quark.agent.call(Devices.list);
    expect(yield* during(pace)).toEqual(CHECKS.slice(0, 2));
    mac.firstLaunch = false;
    expect(yield* during(pace)).toEqual(CHECKS);
    expect(simulatorsOf(yield* quark.read(Devices.state))?.state).toBe("ready");
    expect(yield* during(pace)).toEqual(["devices"]);
  }),
);

// simctl may go on listing simulators after an Xcode update that still has its
// first launch to do: they stay, and the next look at Xcode itself says it.
for (const asks of ["open", "list", "start"] as const)
  it.effect(`a first launch pending while simctl still lists is said at the next ${asks}`, () =>
    Effect.gen(function* () {
      const { mac, quark, appearance, says, pace } = yield* computer;
      Object.assign(mac, { firstLaunch: true, boots: false });
      yield* pace;
      expect(yield* appearance).toEqual({ appearance: "light" });
      expect(simulatorsOf(yield* quark.read(Devices.state))?.state).toBe("ready");
      if (asks === "open") yield* Effect.ignore(quark.call(Devices.open));
      else if (asks === "list") yield* quark.agent.call(Devices.list);
      else yield* Effect.flip(quark.call(Devices.power, { id: "OFF", on: true }));
      yield* says("Xcode needs to finish setting up");
    }),
  );

it.effect("another Xcode selected is the one Open Xcode opens", () =>
  Effect.gen(function* () {
    const { mac, quark, started, pace } = yield* computer;
    Object.assign(mac, {
      developer: "/Applications/Xcode-beta.app/Contents/Developer",
      firstLaunch: true,
      listFails: 1,
    });
    yield* pace;
    yield* quark.call(Devices.act, { action: "open-xcode" });
    expect((yield* started).at(-1)).toMatchObject({ args: ["-a", "/Applications/Xcode-beta.app"] });
  }),
);

it.effect(
  "an action waiting on a hung simctl ends it at the call's limit, and the next works",
  () =>
    Effect.gen(function* () {
      const { mac, appearance } = yield* computer;
      const hung = yield* running;
      mac.hung = hung;
      const waiting = yield* Effect.forkScoped(Effect.flip(appearance));
      yield* TestClock.adjust("1 millis");
      expect(yield* hung.ended).toBe(false);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Fiber.join(waiting)).toMatchObject({ code: "QUARK_TIMEOUT" });
      expect(yield* hung.ended).toBe(true);
      mac.hung = undefined;
      expect(yield* appearance).toEqual({ appearance: "light" });
    }),
);
