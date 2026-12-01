// adb's link: joining the server on the standard port, starting Devices' own
// when none answers, and what the person reads when it can't.
import { expect, it } from "@effect/vitest";
import { testPoller } from "@matter/testing";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL, Adb, AdbPort } from "../src/android/link.js";
import { devicesService as Devices, type DevicesState, type Section } from "../src/service.js";
import { Toolchain } from "../src/toolchain/toolchain.js";
import { frame, LINUX, named, startDevices, type World } from "./harness.js";
import { ended, programs, type Running, running } from "./programs.js";

const PIXEL = "R3CN90TEST1\tdevice product:panther model:Pixel_9 device:panther transport_id:1";
const phones = (state: DevicesState): Section =>
  state.guidance.kind === "sections" ? state.guidance.phones : { state: "ready" };
/** The phones listed: this computer's first emulator is always in the list too. */
const ids = (state: DevicesState) =>
  state.devices.filter((device) => device.kind === "phone").map((device) => device.id);

/** adb as a stand-in: each server and each tracker Devices starts is handed to the test. */
const adb = Effect.gen(function* () {
  const servers = yield* Queue.unbounded<Running>();
  const trackers = yield* Queue.unbounded<Running>();
  const hand = (to: Queue.Queue<Running>) =>
    Effect.flatMap(running, (program) => Effect.andThen(Queue.offer(to, program), program.command));
  const world: World = {
    host: LINUX,
    installed: ["tools"],
    start: (started) => {
      if (!named(started, "adb")) return undefined;
      if (started.args.includes("nodaemon")) return hand(servers);
      if (started.args.includes("track-devices")) return hand(trackers);
      if (started.args.includes("pair")) return ended({ code: 1 });
      return ended({ stdout: "" });
    },
  };
  return { world, servers, trackers };
});

/** The program the clock's last step started: it starts within that step. */
const started = (programs: Queue.Queue<Running>) =>
  Effect.map(Queue.poll(programs), (program) => {
    expect(Option.isSome(program), "a program started").toBe(true);
    return Option.getOrThrow(program);
  });

it.effect("where nothing runs adb, Devices starts its own and links as soon as it answers", () =>
  Effect.gen(function* () {
    const { world, servers, trackers } = yield* adb;
    const { quark, answer, started: programs } = yield* startDevices(world);
    yield* Queue.take(servers);
    // With that address adb's server aborts; it listens where the socket says, on loopback.
    const server = (yield* programs).find((each) => each.args.includes("nodaemon"));
    expect(server?.options?.env?.ANDROID_ADB_SERVER_ADDRESS).toBeUndefined();
    expect(server?.options?.env?.ADB_SERVER_SOCKET).toBe("tcp:127.0.0.1:5037");
    expect(server?.options?.env?.ADB_MDNS).toBe("0");
    // Its server takes a moment to listen: asked again a tenth of a second later.
    yield* TestClock.adjust("150 millis");
    expect(yield* Queue.size(trackers)).toBe(0);
    yield* answer(ADB_PROTOCOL);
    yield* TestClock.adjust("100 millis");
    const tracker = yield* started(trackers);
    yield* tracker.print(frame(PIXEL));
    const listed = yield* quark.until(Devices.state, (state) => ids(state).length > 0);
    expect(listed.devices).toContainEqual(
      expect.objectContaining({ id: "R3CN90TEST1", name: "Pixel 9", state: "ready" }),
    );
    expect(phones(listed)).toEqual({ state: "ready" });
  }),
);

it.effect("an adb that never answers reads as lost, with Reconnect, which links once it can", () =>
  Effect.gen(function* () {
    const { world, servers, trackers } = yield* adb;
    const { quark, answer } = yield* startDevices(world);
    yield* Queue.take(servers);
    yield* TestClock.adjust("15 seconds");
    const lost = yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
    expect(phones(lost)).toMatchObject({
      line: "Devices lost its connection to Android devices.",
      steps: [{ kind: "action", label: "Reconnect", action: { id: "reconnect-adb" } }],
    });
    // A command that needs adb tries the link once more before it says so.
    const pairing = yield* Effect.forkScoped(
      Effect.flip(quark.call(Devices.pair, { address: "10.0.0.2:37000", code: "123456" })),
    );
    yield* Queue.take(servers);
    yield* TestClock.adjust("15 seconds");
    expect((yield* Fiber.join(pairing))._tag).toBe("ADB_UNAVAILABLE");
    yield* answer(ADB_PROTOCOL);
    yield* quark.call(Devices.act, { action: "reconnect-adb" });
    yield* Queue.take(trackers);
    yield* quark.until(Devices.state, (state) => phones(state).state === "ready");
  }),
);

it.effect(
  "when adb's server prints to stderr and ends without answering, the Log carries its last words",
  () =>
    Effect.gen(function* () {
      const { world } = yield* adb;
      const logged: string[] = [];
      const noise = "a".repeat(600);
      const tail = "listening on specified hostname currently unsupported";
      yield* Effect.gen(function* () {
        const { quark } = yield* startDevices({
          ...world,
          start: (started) =>
            named(started, "adb") && started.args.includes("nodaemon")
              ? ended({ stderr: `${noise}\n${tail}\n`, code: 1 })
              : world.start(started),
        });
        yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
      }).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              logged.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
            }),
          ]),
        ),
      );
      const line = logged.find((each) => each.startsWith("adb's server didn't answer:"));
      expect(line).toBeDefined();
      expect(line).toContain(tail);
      expect(line).not.toContain(noise);
    }),
);

it.effect(
  "another program's adb of another protocol is left alone, and nothing is run against it",
  () =>
    Effect.gen(function* () {
      const { world, trackers } = yield* adb;
      const { quark, started } = yield* startDevices({ ...world, protocol: 40 });
      const shown = yield* Effect.raceFirst(
        Effect.map(
          quark.until(Devices.state, (state) => phones(state).state === "needs"),
          phones,
        ),
        Effect.as(Queue.take(trackers), "a tracker run against it"),
      );
      expect(shown).toMatchObject({
        line: "Another program is connected to your Android devices in a way Devices can't share.",
      });
      expect(
        (yield* Effect.flip(quark.call(Devices.connect, { address: "10.0.0.2:5555" })))._tag,
      ).toBe("ADB_UNAVAILABLE");
      expect((yield* started).filter((each) => named(each, "adb"))).toEqual([]);
    }),
);

it.effect("when its link ends, Devices joins again once, a second later", () =>
  Effect.gen(function* () {
    const { world, trackers } = yield* adb;
    const { quark } = yield* startDevices({ ...world, protocol: ADB_PROTOCOL });
    const first = yield* Queue.take(trackers);
    yield* first.print(frame(PIXEL));
    yield* quark.until(Devices.state, (state) => ids(state).length > 0);
    // Another program restarted its adb.
    yield* first.exit();
    const gone = yield* quark.until(Devices.state, (state) => ids(state).length === 0);
    expect(phones(gone)).toEqual({ state: "ready" });
    yield* TestClock.adjust("999 millis");
    expect(yield* Queue.size(trackers)).toBe(0);
    yield* TestClock.adjust("1 millis");
    const second = yield* started(trackers);
    yield* second.print(frame(PIXEL));
    yield* quark.until(Devices.state, (state) => ids(state).length > 0);
  }),
);

it.effect("a rejoin that finds no adb reads as lost", () =>
  Effect.gen(function* () {
    const { world, servers, trackers } = yield* adb;
    const { quark, answer } = yield* startDevices({ ...world, protocol: ADB_PROTOCOL });
    const tracker = yield* Queue.take(trackers);
    yield* answer(undefined);
    yield* tracker.exit();
    yield* TestClock.adjust("1 second");
    yield* started(servers);
    yield* TestClock.adjust("15 seconds");
    yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
    // Once: no second rejoin a second later.
    yield* TestClock.adjust("1 second");
    expect(yield* Queue.size(servers)).toBe(0);
  }),
);

it.effect(
  "pairing the phone refuses reads as refused, and a phone that never shows as unreachable",
  () =>
    Effect.gen(function* () {
      const { world, trackers } = yield* adb;
      const { quark } = yield* startDevices({ ...world, protocol: ADB_PROTOCOL });
      const tracker = yield* Queue.take(trackers);
      expect(
        (yield* Effect.flip(quark.call(Devices.pair, { address: "nowhere", code: "123456" })))._tag,
      ).toBe("INVALID_INPUT");
      expect(
        (yield* Effect.flip(
          quark.call(Devices.pair, { address: "10.0.0.2:37000", code: "123456" }),
        ))._tag,
      ).toBe("PAIRING_REFUSED");
      const reaching = yield* Effect.forkScoped(
        Effect.flip(quark.call(Devices.connect, { address: "10.0.0.2:5555" })),
      );
      yield* TestClock.adjust("10 seconds");
      expect((yield* Fiber.join(reaching))._tag).toBe("CONNECT_FAILED");
      const reached = yield* Effect.forkScoped(
        quark.call(Devices.connect, { address: "10.0.0.2:5555" }),
      );
      yield* tracker.print(frame("10.0.0.2:5555\tdevice model:Pixel_9"));
      yield* Fiber.join(reached);
    }),
);

it.effect("a device that never shows after connect fails saying what adb said", () =>
  Effect.gen(function* () {
    const { world, trackers } = yield* adb;
    const refused = "failed to connect to '10.0.0.2:5555': Connection refused";
    const { quark } = yield* startDevices({
      ...world,
      protocol: ADB_PROTOCOL,
      start: (started) =>
        named(started, "adb") && started.args.includes("connect")
          ? ended({ stdout: `${refused}\n` })
          : world.start(started),
    });
    yield* Queue.take(trackers);
    const reaching = yield* Effect.forkScoped(
      Effect.flip(quark.call(Devices.connect, { address: "10.0.0.2:5555" })),
    );
    yield* TestClock.adjust("10 seconds");
    const failed = yield* Fiber.join(reaching);
    expect(failed._tag).toBe("CONNECT_FAILED");
    expect(failed.message).toBe(`The device didn't connect: ${refused}`);
    expect(failed).toMatchObject({ detail: { said: refused } });
  }),
);

/** An agent's list under way, its devices' lines and what it adds. */
const listing = (quark: Effect.Success<ReturnType<typeof startDevices>>["quark"]) =>
  Effect.forkScoped(quark.agent.call(Devices.list));
const UNLISTED = "Not every device is listed yet";

it.effect(
  "an agent's list waits for adb's first device list, and for no more on a running adb",
  () =>
    Effect.gen(function* () {
      const { world, trackers } = yield* adb;
      const { quark } = yield* startDevices({ ...world, protocol: ADB_PROTOCOL, discover: false });
      const first = yield* listing(quark);
      const tracker = yield* Queue.take(trackers);
      // No time passes on the test's clock: an empty list is an answer here.
      yield* tracker.print(frame());
      const empty = yield* Fiber.join(first);
      expect(empty).not.toContain("R3CN90TEST1");
      expect(empty).not.toContain(UNLISTED);
      yield* tracker.exit();
      yield* TestClock.adjust("1 second");
      const again = yield* listing(quark);
      yield* (yield* Queue.take(trackers)).print(frame(PIXEL));
      expect(yield* Fiber.join(again)).toContain("phone R3CN90TEST1 Pixel 9: ready");
    }),
);

/** Devices with an adb server of its own just started, and an agent's list waiting on it. */
const ownServer = Effect.gen(function* () {
  const { world, servers, trackers } = yield* adb;
  const { quark, answer } = yield* startDevices({ ...world, discover: false });
  const list = yield* listing(quark);
  yield* Queue.take(servers);
  yield* answer(ADB_PROTOCOL);
  yield* TestClock.adjust("100 millis");
  const tracker = yield* started(trackers);
  yield* tracker.print(frame());
  return { quark, list, tracker };
});

it.effect(
  "on an adb server it started, an agent's list waits up to three seconds for a device",
  () =>
    Effect.gen(function* () {
      const { list, tracker } = yield* ownServer;
      yield* TestClock.adjust("2900 millis");
      yield* tracker.print(frame(PIXEL));
      expect(yield* Fiber.join(list)).toContain("phone R3CN90TEST1 Pixel 9: ready");
    }),
);

it.effect(
  "with no device there, its own server's list answers after three seconds, then at once",
  () =>
    Effect.gen(function* () {
      const { quark, list } = yield* ownServer;
      yield* TestClock.adjust("2900 millis");
      expect(list.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("100 millis");
      expect(yield* Fiber.join(list)).not.toContain(UNLISTED);
      expect(yield* quark.agent.call(Devices.list)).not.toContain("R3CN90TEST1");
    }),
);

it.effect("a list that adb doesn't answer in time, or whose adb ends, says it isn't whole", () =>
  Effect.gen(function* () {
    const { world, trackers } = yield* adb;
    const { quark } = yield* startDevices({ ...world, protocol: ADB_PROTOCOL, discover: false });
    const silent = yield* listing(quark);
    const tracker = yield* Queue.take(trackers);
    yield* TestClock.adjust("3 seconds");
    expect(yield* Fiber.join(silent)).toContain(UNLISTED);
    yield* tracker.exit();
    yield* TestClock.adjust("1 second");
    const next = yield* listing(quark);
    // Within its three seconds: the list is waiting when adb ends.
    yield* TestClock.adjust("1 second");
    expect(next.pollUnsafe()).toBeUndefined();
    yield* (yield* Queue.take(trackers)).exit();
    expect(yield* Fiber.join(next)).toContain(UNLISTED);
  }),
);

it.effect("an agent's list says why there are no phones, with Google's adb too", () =>
  Effect.gen(function* () {
    const { world } = yield* adb;
    const { quark } = yield* startDevices({ ...world, protocol: 40, discover: false });
    expect(yield* quark.agent.call(Devices.list)).toContain(
      "Android phones: Another program is connected to your Android devices in a way Devices can't share.",
    );
    const { quark: fresh } = yield* startDevices({ host: LINUX, start: () => undefined });
    expect(yield* fresh.agent.call(Devices.list)).toContain("Android phones: Needs Google's tools");
  }),
);

it.effect("adb links when its tools come into place, never at a start that finds them there", () =>
  Effect.gen(function* () {
    const trackers = yield* Queue.unbounded<Running>();
    const started: string[] = [];
    // The start's value, handled before the next is asked for; then a download's.
    const handled = yield* Deferred.make<void>();
    const download = yield* Queue.unbounded<boolean>();
    const toolchain = {
      offer: { systemAdb: false },
      paths: { adb: "adb" },
      env: {},
      facts: Effect.succeed({ tools: { state: "ready" }, adb: "adb" }),
      changes: Stream.concat(
        Stream.make({ tools: { state: "ready" } }),
        Stream.concat(
          Stream.fromEffect(Deferred.succeed(handled, undefined)).pipe(Stream.drain),
          Stream.map(Stream.fromQueue(download), (ready) => ({
            tools: { state: ready ? "ready" : "installing" },
          })),
        ),
      ),
    } as unknown as typeof Toolchain.Service;
    yield* Effect.gen(function* () {
      yield* Adb;
      yield* Deferred.await(handled);
      expect(started).toEqual([]);
      yield* Queue.offerAll(download, [false, true]);
      yield* Queue.take(trackers);
    }).pipe(
      Effect.provide(Adb.layer),
      Effect.provide(testPoller),
      Effect.provideService(Toolchain, toolchain),
      Effect.provideService(AdbPort, { protocol: Effect.succeed(ADB_PROTOCOL) }),
      Effect.provide(
        programs((each) => {
          started.push(each.args.join(" "));
          return each.args.includes("track-devices")
            ? Effect.flatMap(running, (program) =>
                Effect.andThen(Queue.offer(trackers, program), program.command),
              )
            : ended();
        }),
      ),
    );
  }),
);
