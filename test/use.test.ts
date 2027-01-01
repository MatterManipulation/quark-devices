// An agent's commands on a device, a file put on one, and a simulator's start:
// what Devices runs for each, with the programs stood in for.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { NAME_TAKEN } from "../src/device-actions.js";
import { devicesService as Devices } from "../src/service.js";
import { agentDevice, frame, LINUX, MAC, named, startDevices } from "./harness.js";
import { ended, type Running, running, type Started } from "./programs.js";

const PHONE = "R3CN90TEST1";
const hand = (to: Queue.Queue<Running>) =>
  Effect.flatMap(running, (program) => Effect.andThen(Queue.offer(to, program), program.command));

/** A phone listed by adb; `more` answers the other programs. */
const withPhone = (
  more: (
    started: Started,
  ) => ReturnType<typeof ended> | Effect.Effect<never> | undefined | ReturnType<typeof hand>,
) =>
  Effect.gen(function* () {
    const trackers = yield* Queue.unbounded<Running>();
    const started = yield* startDevices(
      {
        host: LINUX,
        installed: ["tools"],
        protocol: ADB_PROTOCOL,
        start: (each) =>
          named(each, "adb") && each.args.includes("track-devices") ? hand(trackers) : more(each),
      },
      { permissions: { use: true } },
    );
    yield* (yield* Queue.take(trackers)).print(frame(`${PHONE}\tdevice model:Pixel_9`));
    yield* started.quark.until(Devices.state, (state) => state.devices.some((d) => d.id === PHONE));
    return started;
  });

it.effect(
  "an id from before a restart is found with nothing listed yet, and a wrong one isn't",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* startDevices({
        host: LINUX,
        installed: ["tools"],
        protocol: ADB_PROTOCOL,
        discover: false,
        start: (each) =>
          named(each, "adb") && each.args.includes("track-devices")
            ? Effect.flatMap(running, (program) =>
                Effect.andThen(
                  program.print(frame(`${PHONE}\tdevice model:Pixel_9`)),
                  program.command,
                ),
              )
            : undefined,
      });
      expect(yield* quark.agent.call(Devices.resize, { id: PHONE, size: null })).toContain(
        "Pixel 9",
      );
      expect(
        (yield* Effect.flip(quark.agent.call(Devices.resize, { id: "nobody", size: null })))._tag,
      ).toBe("DEVICE_NOT_FOUND");
    }),
);

it.effect("an id asked for as adb links again waits for what it lists first", () =>
  Effect.gen(function* () {
    const trackers = yield* Queue.unbounded<Running>();
    const { quark, answer } = yield* startDevices({
      host: LINUX,
      installed: ["tools"],
      discover: false,
      start: (each) =>
        named(each, "adb") && each.args.includes("track-devices") ? hand(trackers) : undefined,
    });
    // adb's server doesn't start, and the one read of the list is over.
    expect(
      (yield* Effect.flip(quark.agent.call(Devices.resize, { id: PHONE, size: null })))._tag,
    ).toBe("DEVICE_NOT_FOUND");
    yield* answer(ADB_PROTOCOL);
    yield* quark.call(Devices.act, { action: "reconnect-adb" });
    const tracker = yield* Queue.take(trackers);
    const asking = yield* Effect.forkScoped(
      quark.agent.call(Devices.resize, { id: PHONE, size: null }),
    );
    yield* Effect.yieldNow;
    yield* tracker.print(frame(`${PHONE}\tdevice model:Pixel_9`));
    expect(yield* Fiber.join(asking)).toContain("Pixel 9");
  }),
);

it.effect(
  "an agent's commands share one daemon, each pinned to its device, which shows as in use while one runs",
  () =>
    Effect.gen(function* () {
      const commands = yield* Queue.unbounded<Running>();
      const daemons = yield* Queue.unbounded<Running>();
      const { quark, started } = yield* withPhone((each) => {
        if (each.args.some((arg) => arg.endsWith("daemon.js"))) {
          // The daemon registers itself in its state folder, then says where it listens.
          const state = each.options?.env?.AGENT_DEVICE_STATE_DIR ?? "";
          mkdirSync(state, { recursive: true });
          writeFileSync(join(state, "daemon.json"), JSON.stringify({ token: "t0ken", pid: 4242 }));
          return Effect.flatMap(running, (program) =>
            Effect.andThen(
              Effect.andThen(
                Queue.offer(daemons, program),
                program.print("AGENT_DEVICE_DAEMON_HTTP_PORT=4310\n"),
              ),
              program.command,
            ),
          );
        }
        if (each.args.some((arg) => arg.endsWith("agent-device.mjs"))) return hand(commands);
        return named(each, "adb") ? ended() : undefined;
      });
      const pressing = yield* Effect.forkScoped(
        quark.agent.call(Devices.use, { id: PHONE, args: ["press", "@e3", "--settle"] }),
      );
      const press = yield* Queue.take(commands);
      yield* quark.until(Devices.state, (state) => state.drivers[PHONE] === "agents");
      yield* press.print("pressed @e3\n");
      yield* press.exit(0);
      expect(yield* Fiber.join(pressing)).toBe("pressed @e3\n");
      // One that left the screen as it was says so.
      const missing = yield* Effect.forkScoped(
        quark.agent.call(Devices.use, { id: PHONE, args: ["press", "@e3", "--settle"] }),
      );
      const missed = yield* Queue.take(commands);
      yield* missed.print("Tapped (1, 2)\nsettled after 512ms: +0 -0 (~48 unchanged)\n");
      yield* missed.exit(0);
      expect(yield* Fiber.join(missing)).toBe(
        "Tapped (1, 2)\nsettled after 512ms: +0 -0 (~48 unchanged)\nNothing changed on the screen's tree. Look before pressing again.",
      );
      // It stays the agents' a minute past their last command.
      expect((yield* quark.read(Devices.state)).drivers[PHONE]).toBe("agents");

      const failing = yield* Effect.forkScoped(
        Effect.flip(quark.agent.call(Devices.use, { id: PHONE, args: ["press", "@e9"] })),
      );
      const second = yield* Queue.take(commands);
      yield* second.print("no element @e9\n");
      yield* second.exit(1);
      expect(yield* Fiber.join(failing)).toMatchObject({
        _tag: "COMMAND_FAILED",
        output: "no element @e9\n",
      });
      // One daemon for both, and each command attached to it and named its device.
      expect(yield* Queue.size(daemons)).toBe(1);
      const ran = (yield* started).filter((each) =>
        each.args.some((arg) => arg.endsWith("agent-device.mjs")),
      );
      expect(ran).toHaveLength(3);
      // A press given without --settle is never made to settle.
      expect(ran[2]?.args).not.toContain("--settle");
      for (const each of ran) {
        expect(each.args).toEqual(expect.arrayContaining(["--serial", PHONE]));
        expect(each.options?.env).toMatchObject({
          AGENT_DEVICE_DAEMON_BASE_URL: "http://127.0.0.1:4310",
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: "t0ken",
        });
      }
      expect(
        (yield* Effect.flip(quark.agent.call(Devices.use, { id: PHONE, args: ["shutdown"] })))._tag,
      ).toBe("COMMAND_REFUSED");
    }),
);

it.effect("a batch's answer ends with the screen it left, also when a step failed", () =>
  Effect.gen(function* () {
    const commands = yield* Queue.unbounded<Running>();
    const stand = agentDevice(commands);
    const { quark, started } = yield* withPhone(
      (each) => stand(each) ?? (named(each, "adb") ? ended() : undefined),
    );
    /** What a batch of `steps` answers, and the commands run for it, each saying
     * and ending as `programs` has it. */
    const batch = (steps: readonly unknown[], programs: readonly (readonly [string, number])[]) =>
      Effect.gen(function* () {
        const before = (yield* started).length;
        const calling = yield* Effect.forkScoped(
          Effect.match(
            quark.agent.call(Devices.use, {
              id: PHONE,
              args: ["batch", "--steps", JSON.stringify(steps)],
            }),
            {
              onSuccess: (said) => ({ said, failed: false }),
              onFailure: (error) => ({ said: "output" in error ? error.output : "", failed: true }),
            },
          ),
        );
        for (const [says, code] of programs) {
          const program = yield* Queue.take(commands);
          yield* program.print(says);
          yield* program.exit(code);
        }
        const answer = yield* Fiber.join(calling);
        const ran = (yield* started)
          .slice(before)
          .filter(({ args }) => args[0]?.endsWith("agent-device.mjs"));
        for (const { args } of ran)
          expect(args).toEqual(expect.arrayContaining(["--serial", PHONE]));
        return { ...answer, ran: ran.map(({ args }) => args.slice(1, 4).join(" ")) };
      });
    const press = { command: "press", input: { selector: "label=Save" } };
    const settled = { command: "press", input: { selector: "label=Save", settle: true } };
    const [batched, read] = [expect.stringMatching(/^batch/), "snapshot -i --force-full"];
    const screen = ['@e1 [button] "Done"\n', 0] as const;
    expect(yield* batch([press, settled], [["1. OK\n2. OK\n", 0], screen])).toEqual({
      said: '1. OK\n2. OK\nThe screen now:\n@e1 [button] "Done"\n',
      failed: false,
      ran: [batched, read],
    });
    // One whose last step didn't wait is waited for, and says so if it never was still.
    expect(yield* batch([settled, press], [["OK\n", 0], ["Done", 0], screen])).toEqual({
      said: 'OK\nThe screen now:\n@e1 [button] "Done"\n',
      failed: false,
      ran: [batched, "wait stable 500", read],
    });
    expect((yield* batch([press], [["OK\n", 0], ["no", 1], screen])).said).toBe(
      'OK\nThe screen, still changing:\n@e1 [button] "Done"\n',
    );
    expect(yield* batch([press, settled], [["step 2 failed\n", 1], ["", 0], screen])).toEqual({
      said: 'step 2 failed\nThe screen now:\n@e1 [button] "Done"\n',
      failed: true,
      ran: [batched, "wait stable 500", read],
    });
    // Nothing is read of a closed app, nor is an uninstalled helper put back.
    for (const command of ["close", "uninstall"])
      expect(yield* batch([press, { command }], [["OK\n", 0]])).toEqual({
        said: "OK\n",
        failed: false,
        ran: [batched],
      });
  }),
);

it.effect(
  "a copied file takes the next free name, never another's, and leaves nothing staged",
  () =>
    Effect.gen(function* () {
      const shells: string[] = [];
      const { quark } = yield* withPhone((each) => {
        if (!named(each, "adb")) return undefined;
        const shell = each.args[each.args.indexOf("shell") + 1] ?? "";
        if (each.args.includes("shell")) shells.push(shell);
        if (shell.startsWith("ls -1A")) return ended({ stdout: "report.pdf\n" });
        // Something on the device wrote "report 2.pdf" after Devices looked.
        if (shell.startsWith("mv -nT") && shell.includes("report 2.pdf"))
          return ended({ code: NAME_TAKEN });
        return ended();
      });
      const file = join(quark.dataDir, "report.pdf");
      writeFileSync(file, "a report");
      expect(yield* quark.call(Devices.copyFile, { id: PHONE, path: file })).toEqual({
        name: "report 3.pdf",
        place: "Downloads",
      });
      expect(shells.at(-1)).toMatch(/^rm -f '\/sdcard\/Download\/\.devices-copy-/);
      expect(
        (yield* Effect.flip(quark.call(Devices.copyFile, { id: PHONE, path: quark.dataDir })))._tag,
      ).toBe("NOT_A_FILE");
      expect(
        (yield* Effect.flip(quark.call(Devices.install, { id: PHONE, path: file }))).message,
      ).toBe("Android installs .apk files.");
    }),
);

it.effect(
  "a simulator starts through Xcode's own tools and is ready once Xcode lists it booted",
  () =>
    Effect.gen(function* () {
      const runtimes = readFileSync(
        new URL("./fixtures/simctl-runtimes.json", import.meta.url),
        "utf8",
      );
      const boots = yield* Queue.unbounded<Running>();
      let booted = false;
      const simulators = () =>
        JSON.stringify({
          devices: {
            "com.apple.CoreSimulator.SimRuntime.iOS-26-1": [
              {
                udid: "SIM-1",
                name: "iPhone 17",
                state: booted ? "Booted" : "Shutdown",
                isAvailable: true,
                deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
              },
            ],
          },
        });
      const { quark } = yield* startDevices({
        host: MAC,
        start: ({ file, args }) => {
          if (file === "/usr/bin/xcode-select")
            return ended({ stdout: "/Applications/Xcode.app/Contents/Developer\n" });
          if (file === "/usr/bin/xcodebuild") return ended();
          if (file !== "/usr/bin/xcrun") return undefined;
          if (args.includes("runtimes")) return ended({ stdout: runtimes });
          if (args.includes("devices")) return ended({ stdout: simulators() });
          if (args.includes("bootstatus")) return hand(boots);
          if (args.includes("shutdown")) {
            booted = false;
            return ended();
          }
          return undefined;
        },
      });
      const simulator = (wanted: string) =>
        quark.until(Devices.state, (state) =>
          state.devices.some((device) => device.id === "SIM-1" && device.state === wanted),
        );
      yield* simulator("off");
      const starting = yield* Effect.forkScoped(
        quark.call(Devices.power, { id: "SIM-1", on: true }),
      );
      const boot = yield* Queue.take(boots);
      yield* simulator("starting");
      booted = true;
      yield* boot.exit(0);
      yield* Fiber.join(starting);
      const ready = yield* simulator("ready");
      expect(ready.devices.find((device) => device.id === "SIM-1")).toMatchObject({
        kind: "simulator",
        detail: "iOS 26.1",
        screen: { platform: "ios", udid: "SIM-1" },
      });
      yield* quark.call(Devices.power, { id: "SIM-1", on: false });
      yield* simulator("off");
    }),
);
