// Getting Google's tools: the license asked first, the one download everyone
// shares, and what cancelling or failing it leaves on screen.
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { afterEach, vi } from "vitest";
import { EmulatorProfileFailed } from "../src/errors.js";
import { devicesService as Devices, type DevicesState, type Section } from "../src/service.js";
import * as Avd from "../src/toolchain/avd.js";
import { startStage } from "../ui/start-stage.js";
import { LINUX, startDevices } from "./harness.js";

const ID = "avd:phone";
const phones = (state: DevicesState): Section =>
  state.guidance.kind === "sections" ? state.guidance.phones : { state: "ready" };
const emulators = (state: DevicesState): Section =>
  state.guidance.kind === "sections" ? state.guidance.emulators : { state: "ready" };
const emulator = (state: DevicesState) => state.devices.find((device) => device.id === ID);
const nothing = { host: LINUX, start: () => undefined };

afterEach(() => vi.unstubAllGlobals());

/** Google's server, as the test has it answer: `hang` never answers until the
 * download is given up. */
const google = (answer: "hang" | number) =>
  vi.stubGlobal("fetch", (_url: string, options: { signal: AbortSignal }) =>
    answer === "hang"
      ? new Promise((_resolve, reject) =>
          options.signal.addEventListener("abort", () => reject(options.signal.reason)),
        )
      : Promise.resolve(new Response(null, { status: answer })),
  );

it.effect(
  "a license the person declines downloads nothing: the window shows nothing, an agent hears it",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* startDevices(nothing, {
        permissions: { use: true },
        answer: () => "cancelled",
      });
      yield* quark.call(Devices.act, { action: "get-tools" });
      yield* quark.call(Devices.power, { id: ID, on: true });
      expect((yield* Effect.flip(quark.agent.call(Devices.start, { id: ID })))._tag).toBe(
        "DECLINED",
      );
      expect(quark.asked.map((ask) => ask.input.title)).toEqual(
        Array(3).fill("Accept Google's Android SDK License?"),
      );
      expect(existsSync(join(quark.dataDir, "sdk"))).toBe(false);
      expect(yield* quark.read(Devices.toolchain)).toEqual({ licenses: [], installed: {} });
      expect(phones(yield* quark.read(Devices.state)).state).toBe("needs");
    }),
);

it.effect("Stop ends a Start that waits on the license, and a later Start asks again", () =>
  Effect.gen(function* () {
    // Each card waits for the test to answer it.
    const cards = yield* Queue.unbounded<Deferred.Deferred<"cancelled">>();
    const { quark } = yield* startDevices(nothing, {
      permissions: { use: true },
      answer: () =>
        Effect.flatMap(Deferred.make<"cancelled">(), (card) =>
          Effect.andThen(Queue.offer(cards, card), Deferred.await(card)),
        ),
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const starting = yield* Effect.forkScoped(
        Effect.flip(quark.agent.call(Devices.start, { id: ID })),
      );
      const card = yield* Queue.take(cards);
      // Starting from the moment it's asked: getting the emulator comes first.
      yield* quark.until(Devices.state, (state) => emulator(state)?.state === "starting");
      yield* quark.call(Devices.power, { id: ID, on: false });
      // The person then declines: a Start the Stop missed would hear that instead.
      yield* Deferred.succeed(card, "cancelled");
      expect((yield* Fiber.join(starting))._tag).toBe("START_STOPPED");
      yield* quark.until(Devices.state, (state) => emulator(state)?.state === "off");
    }
  }),
);

it.effect(
  "an agent's first emulator Start, as its card follows it: the license, then the download",
  () =>
    Effect.gen(function* () {
      google("hang");
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<void>();
      const { quark } = yield* startDevices(nothing, {
        permissions: { use: true },
        answer: () =>
          Effect.andThen(
            Deferred.succeed(asked, undefined),
            Effect.as(Deferred.await(answer), "confirmed" as const),
          ),
      });
      const stage = (state: DevicesState) => startStage(emulator(state), state.guidance);
      const agent = yield* Effect.forkScoped(
        Effect.flip(quark.agent.call(Devices.start, { id: ID })),
      );
      yield* Deferred.await(asked);
      const asking = yield* quark.until(
        Devices.state,
        (state) => emulator(state)?.state === "starting",
      );
      expect(stage(asking)).toEqual({ kind: "license" });
      yield* Deferred.succeed(answer, undefined);
      const working = yield* quark.until(
        Devices.state,
        (state) => emulators(state).state === "working",
      );
      expect(stage(working)).toEqual({
        kind: "getting",
        line: "Downloading Google's tools",
        done: "0%",
        cancel: "cancel-download",
      });
      // The card's Cancel is the window's: the agent hears the download was cancelled.
      yield* quark.call(Devices.act, { action: "cancel-download" });
      expect((yield* Fiber.join(agent))._tag).toBe("DOWNLOAD_CANCELLED");
      expect(
        stage(yield* quark.until(Devices.state, (state) => emulator(state)?.state === "off")),
      ).toBe(undefined);
    }),
);

it.effect("two who need Google's license at once are asked for it once", () =>
  Effect.gen(function* () {
    google("hang");
    const answer = yield* Deferred.make<void>();
    const { quark } = yield* startDevices(nothing, {
      answer: () => Effect.as(Deferred.await(answer), "confirmed" as const),
    });
    const tools = yield* Effect.forkScoped(quark.call(Devices.act, { action: "get-tools" }));
    const both = yield* Effect.forkScoped(quark.call(Devices.act, { action: "get-emulator" }));
    // Both calls are in, and the person hasn't answered: one card, not two.
    yield* Effect.repeat(Effect.yieldNow, { times: 50 });
    expect(quark.asked).toHaveLength(1);
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(tools);
    yield* Fiber.join(both);
    expect(quark.asked).toHaveLength(1);
    yield* quark.call(Devices.act, { action: "cancel-download" });
  }),
);

it.effect("Cancel ends the download for everyone waiting on it and offers it again", () =>
  Effect.gen(function* () {
    google("hang");
    const { quark } = yield* startDevices(nothing, {
      permissions: { use: true },
      answer: () => "confirmed",
    });
    // Its button's call answers once the download has begun: it runs on in the quark.
    yield* quark.call(Devices.act, { action: "get-tools" });
    const working = yield* quark.until(Devices.state, (state) => phones(state).state === "working");
    expect(phones(working)).toMatchObject({
      line: "Downloading Google's tools",
      cancel: { id: "cancel-download" },
    });
    // A Start joins the download under way: nothing is asked or begun twice.
    const agent = yield* Effect.forkScoped(
      Effect.flip(quark.agent.call(Devices.start, { id: ID })),
    );
    const person = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
    yield* quark.until(Devices.state, (state) => emulator(state)?.state === "starting");
    yield* quark.call(Devices.act, { action: "cancel-download" });
    expect((yield* Fiber.join(agent))._tag).toBe("DOWNLOAD_CANCELLED");
    // The person cancelled it themselves: their Start just shows again.
    yield* Fiber.join(person);
    const after = yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
    expect(phones(after)).toMatchObject({ steps: [{ action: { id: "get-tools" } }] });
    expect(emulator(after)?.state).toBe("off");
    expect(quark.asked).toHaveLength(1);
  }),
);

it.effect("after Cancel, Download goes on from the bytes that came", () =>
  Effect.gen(function* () {
    const asked: (string | null)[] = [];
    // 3 MB of the tools' 9 MB, a zip's by their start, then the connection stands still.
    const first = Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(2_999_996)]);
    vi.stubGlobal("fetch", (_url: string, options: RequestInit) => {
      asked.push(new Headers(options.headers).get("range"));
      const body = new ReadableStream<Uint8Array>({
        start: (stream) => {
          if (asked.length === 1) stream.enqueue(first);
          options.signal?.addEventListener("abort", () => stream.error(options.signal?.reason));
        },
      });
      return Promise.resolve(
        asked.length === 1
          ? new Response(body)
          : new Response(body, {
              status: 206,
              headers: { "content-range": "bytes 3000000-9054186/9054187" },
            }),
      );
    });
    const { quark } = yield* startDevices(nothing, { answer: () => "confirmed" });
    const came = (state: DevicesState) => {
      const shown = phones(state);
      return shown.state === "working" && shown.progress?.done === 3_000_000;
    };
    yield* quark.call(Devices.act, { action: "get-tools" });
    yield* quark.until(Devices.state, came);
    const sdk = join(quark.dataDir, "sdk");
    const kept = () => readdirSync(sdk).map((name) => statSync(join(sdk, name)).size);
    yield* Effect.promise(() => vi.waitFor(() => expect(kept()).toContain(3_000_000), 5000));
    yield* quark.call(Devices.act, { action: "cancel-download" });
    yield* quark.until(Devices.state, (state) => phones(state).state === "needs");
    yield* quark.call(Devices.act, { action: "get-tools" });
    // The bar starts where it was, before Google has answered.
    yield* quark.until(Devices.state, came);
    yield* Effect.promise(() =>
      vi.waitFor(() => expect(asked).toEqual([null, "bytes=3000000-"]), 5000),
    );
    yield* quark.call(Devices.act, { action: "cancel-download" });
  }),
);

it.effect("Devices' start removes a part nobody came back to for a week", () =>
  Effect.gen(function* () {
    const { quark } = yield* startDevices({
      ...nothing,
      prepare: (dataDir) =>
        Effect.sync(() => {
          mkdirSync(join(dataDir, "sdk"), { recursive: true });
          const old = join(dataDir, "sdk", ".download-old.zip");
          writeFileSync(old, "part");
          utimesSync(old, 0, 0);
        }),
    });
    expect(readdirSync(join(quark.dataDir, "sdk"))).toEqual([]);
  }),
);

it.effect(
  "Cancel ends a Start that came after the download began, and downloads nothing again",
  () =>
    Effect.gen(function* () {
      google("hang");
      const { quark } = yield* startDevices(
        { host: LINUX, installed: ["tools"], start: () => undefined },
        { permissions: { use: true }, answer: () => "confirmed" },
      );
      const agent = yield* Effect.forkScoped(
        Effect.flip(quark.agent.call(Devices.start, { id: ID })),
      );
      yield* quark.until(Devices.state, (state) => emulators(state).state === "working");
      const person = yield* Effect.forkScoped(quark.call(Devices.power, { id: ID, on: true }));
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* quark.call(Devices.act, { action: "cancel-download" });
      expect((yield* Fiber.join(agent))._tag).toBe("DOWNLOAD_CANCELLED");
      // The second Start waited on the same download: it ends with it, and begins no other.
      yield* Fiber.join(person);
      const after = yield* quark.until(Devices.state, (state) => emulator(state)?.state === "off");
      expect(emulators(after).state).toBe("needs");
    }),
);

it.effect("an emulator that can't be made after its download says so on its line", () =>
  Effect.gen(function* () {
    // Making the first emulator fails, as on a full disk.
    const making = vi
      .spyOn(Avd, "writeAvd")
      .mockReturnValue(
        Effect.fail(new EmulatorProfileFailed({ cause: new Error("no space left") })),
      );
    yield* Effect.addFinalizer(() => Effect.sync(() => making.mockRestore()));
    const { quark } = yield* startDevices({
      host: LINUX,
      installed: ["tools", "emulator"],
      start: () => undefined,
    });
    yield* quark.call(Devices.act, { action: "get-emulator" });
    const failed = yield* quark.until(Devices.state, (state) => {
      const shown = emulators(state);
      return (
        shown.state === "needs" && shown.line === "Devices couldn't make its Android emulator."
      );
    });
    expect(emulators(failed)).toMatchObject({
      steps: [{ label: "Try again", action: { id: "get-emulator" } }],
    });
  }),
);

it.effect("a download that fails stays on its line, with Try again", () =>
  Effect.gen(function* () {
    google(503);
    const { quark } = yield* startDevices(nothing, { answer: () => "confirmed" });
    yield* quark.call(Devices.act, { action: "get-tools" });
    const failed = yield* quark.until(Devices.state, (state) => {
      const shown = phones(state);
      return (
        shown.state === "needs" &&
        shown.steps.some((step) => "label" in step && step.label === "Try again")
      );
    });
    expect(phones(failed)).toMatchObject({
      line: "Devices couldn't download Google's Android tools.",
      steps: [{ action: { id: "get-tools" } }],
    });
  }),
);
