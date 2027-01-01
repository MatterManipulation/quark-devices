// Linux on Arm, where Google makes no Android tools: Devices reaches phones
// through the system's own adb from PATH, by the real path it resolves to.
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { vi } from "vitest";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { devicesService as Devices, type DevicesState, type Section } from "../src/service.js";
import type { Host } from "../src/toolchain/host.js";
import { frame, named, startDevices, type World } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const ARM_LINUX: Host = { os: "linux", arch: "arm64" };
const PIXEL = "R3CN90TEST1\tdevice product:panther model:Pixel_9 device:panther transport_id:1";
const phones = (state: DevicesState): Section =>
  state.guidance.kind === "sections" ? state.guidance.phones : { state: "ready" };

let folder = "";
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "devices-system-adb-")));
  mkdirSync(join(folder, "sdk"));
  // Windows links a file only for an administrator: there the folder on PATH is the link.
  if (process.platform === "win32")
    symlinkSync(join(folder, "sdk"), join(folder, "bin"), "junction");
  else mkdirSync(join(folder, "bin"));
  vi.stubEnv("PATH", join(folder, "bin"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});
/** apt's adb: /usr/bin/adb, a link to the program in its SDK folder. */
const install = () => {
  const real = join(folder, "sdk", "adb");
  writeFileSync(real, "");
  chmodSync(real, 0o755);
  if (process.platform !== "win32") symlinkSync(real, join(folder, "bin", "adb"));
  return real;
};

/** The system's adb, `version` answering as `said`; trackers handed to the test. */
const systemAdb = (said: { code?: number; stdout?: string }) =>
  Effect.gen(function* () {
    const trackers = yield* Queue.unbounded<Running>();
    const servers = yield* Queue.unbounded<Running>();
    const world: World = {
      host: ARM_LINUX,
      protocol: ADB_PROTOCOL,
      start: (started) => {
        if (!named(started, "adb")) return undefined;
        if (started.args.includes("version")) return ended(said);
        if (started.args.includes("nodaemon"))
          return Effect.flatMap(running, (program) =>
            Effect.andThen(Queue.offer(servers, program), program.command),
          );
        if (started.args.includes("track-devices"))
          return Effect.flatMap(running, (program) =>
            Effect.andThen(Queue.offer(trackers, program), program.command),
          );
        return ended({ stdout: "" });
      },
    };
    return { world, trackers, servers };
  });
const VERSION = { stdout: "Android Debug Bridge version 1.0.41\nVersion 34.0.4-debian\n" };

it.effect("joins the server already running through the system's adb, by its real path", () =>
  Effect.gen(function* () {
    const real = install();
    const { world, trackers } = yield* systemAdb(VERSION);
    const { quark, started } = yield* startDevices(world);
    const tracker = yield* Queue.take(trackers);
    yield* tracker.print(frame(PIXEL));
    const listed = yield* quark.until(Devices.state, (state) =>
      state.devices.some((device) => device.id === "R3CN90TEST1"),
    );
    expect(phones(listed)).toEqual({
      state: "ready",
    });
    const adbs = (yield* started).filter((each) => named(each, "adb"));
    expect(adbs.every((each) => each.file === real)).toBe(true);
    // A server answered: Devices started none of its own.
    expect(adbs.some((each) => each.args.includes("nodaemon"))).toBe(false);
    // Its path is for what Devices can't do on them: nothing, while the person hasn't allowed it.
    expect(yield* quark.agent.call(Devices.list)).not.toContain(real);
  }),
);

it.effect("with devices allowed, an agent's list names the linked adb, and only while linked", () =>
  Effect.gen(function* () {
    const real = install();
    const { world, trackers } = yield* systemAdb(VERSION);
    const { quark, answer } = yield* startDevices(world, { permissions: { use: true } });
    const tracker = yield* Queue.take(trackers);
    yield* tracker.print(frame(PIXEL));
    expect((yield* quark.agent.call(Devices.list)).split("\n")).toContain(`adb: ${real}`);
    // Another program's, of another protocol: this adb's client would replace its server.
    yield* answer(ADB_PROTOCOL - 1);
    yield* tracker.exit();
    yield* quark.until(Devices.state, (state) => phones(state).state === "ready");
    yield* TestClock.adjust("1 second");
    yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
    expect(yield* quark.agent.call(Devices.list)).not.toContain(`adb: ${real}`);
  }),
);

it.effect(
  "with adb on PATH, Android phones are ready and nothing needs setting up from its start, before any window or list",
  () =>
    Effect.gen(function* () {
      install();
      const { world } = yield* systemAdb(VERSION);
      const { quark, started } = yield* startDevices({ ...world, discover: false });
      // What Matter's mark and Devices' Settings read before Devices' window opens.
      expect(phones(yield* quark.read(Devices.state))).toEqual({ state: "ready" });
      yield* TestClock.adjust("1 second");
      expect(quark.setup).toEqual([]);
      // Only asked its version: adb's server and its device list wait for a window or a list.
      expect(
        (yield* started).filter((each) => named(each, "adb")).map((each) => each.args),
      ).toEqual([["version"]]);
    }),
);

it.effect("an adb whose `adb version` hangs is shown failed after five seconds", () =>
  Effect.gen(function* () {
    const real = install();
    const { world } = yield* systemAdb(VERSION);
    const asked = yield* Queue.unbounded<Running>();
    const hangs: World = {
      ...world,
      discover: false,
      start: (started) =>
        named(started, "adb") && started.args.includes("version")
          ? Effect.flatMap(running, (program) =>
              Effect.andThen(Queue.offer(asked, program), program.command),
            )
          : world.start(started),
    };
    // Devices' start waits on the answer, on the test's clock.
    const starting = yield* Effect.forkScoped(startDevices(hangs));
    yield* Queue.take(asked);
    yield* TestClock.adjust("5 seconds");
    const { quark } = yield* Fiber.join(starting);
    expect(phones(yield* quark.read(Devices.state))).toMatchObject({
      state: "needs",
      line: `The adb at ${real} didn't answer \`adb version\`.`,
    });
  }),
);

it.effect(
  "with no adb on PATH, says to install it; once it's there, Check again links it without a restart",
  () =>
    Effect.gen(function* () {
      const { world, trackers } = yield* systemAdb(VERSION);
      const { quark } = yield* startDevices(world);
      const missing = yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
      expect(phones(missing)).toMatchObject({
        steps: [
          { kind: "command", command: "sudo apt install adb" },
          { action: { id: "check-adb" } },
        ],
      });
      expect(yield* quark.agent.call(Devices.list)).toContain(
        "Needs adb from this computer's system.",
      );
      install();
      yield* quark.call(Devices.act, { action: "check-adb" });
      yield* Queue.take(trackers);
      const ready = yield* quark.until(Devices.state, (state) => phones(state).state === "ready");
      expect(phones(ready)).toEqual({ state: "ready" });
    }),
);

it.effect(
  "an adb that doesn't answer `adb version` is shown failed, and nothing else runs it",
  () =>
    Effect.gen(function* () {
      const real = install();
      const { world } = yield* systemAdb({ code: 1 });
      const { quark, started } = yield* startDevices(world);
      const failed = yield* quark.until(Devices.state, (state) => {
        const shown = phones(state);
        return shown.state === "needs" && shown.line.startsWith("The adb at");
      });
      expect(phones(failed)).toMatchObject({
        line: `The adb at ${real} didn't answer \`adb version\`.`,
        steps: [
          { kind: "text", text: "Reinstall adb, then check again." },
          { action: { id: "check-adb" } },
        ],
      });
      expect(
        (yield* started).filter((each) => named(each, "adb")).map((each) => each.args),
      ).toEqual([["version"]]);
    }),
);

it.effect(
  "starts its own server where none runs, without the address adb 34's server refuses",
  () =>
    Effect.gen(function* () {
      install();
      const { world, trackers, servers } = yield* systemAdb(VERSION);
      const { started, answer } = yield* startDevices({ ...world, protocol: undefined });
      yield* Queue.take(servers);
      yield* answer(ADB_PROTOCOL);
      yield* TestClock.adjust("100 millis");
      yield* Queue.take(trackers);
      const all = yield* started;
      const server = all.find((each) => each.args.includes("nodaemon"));
      // "listening on specified hostname currently unsupported": it aborts. It listens where ADB_SERVER_SOCKET says.
      expect(server?.options?.env?.ANDROID_ADB_SERVER_ADDRESS).toBeUndefined();
      expect(server?.options?.env?.ADB_SERVER_SOCKET).toBe("tcp:127.0.0.1:5037");
      // Its clients keep it: a server that goes away fails them instead of starting another.
      const tracker = all.find((each) => each.args.includes("track-devices"));
      expect(tracker?.options?.env?.ANDROID_ADB_SERVER_ADDRESS).toBe("127.0.0.1");
    }),
);
