// Pictures of a device's screen: the person's twelve, an agent's one, and a
// list's glance.
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { QUARK_LIMITS } from "@matter/sdk";
import { Quark } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { Hub } from "../src/hub.js";
import { Roster } from "../src/roster.js";
import { type Device, devicesService as Devices } from "../src/service.js";
import { Shots } from "../src/shots.js";
import { frame, LINUX, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const PHONE = "R3CN90TEST1";

it.effect(
  "an agent's screenshot is one image and no file; the person's stay theirs, the newest twelve",
  () =>
    Effect.gen(function* () {
      const trackers = yield* Queue.unbounded<Running>();
      const { quark } = yield* startDevices({
        host: LINUX,
        installed: ["tools"],
        protocol: ADB_PROTOCOL,
        start: (started) => {
          if (!named(started, "adb")) return undefined;
          if (started.args.includes("track-devices"))
            return Effect.flatMap(running, (program) =>
              Effect.andThen(Queue.offer(trackers, program), program.command),
            );
          return ended({ stdout: started.args.includes("screencap") ? "a picture" : "" });
        },
      });
      yield* (yield* Queue.take(trackers)).print(frame(`${PHONE}\tdevice model:Pixel_9`));
      yield* quark.until(Devices.state, (state) => state.devices.some((d) => d.id === PHONE));
      const folder = join(quark.dataDir, "screenshots");

      const taken: string[] = [];
      for (let shot = 0; shot < 13; shot++) {
        taken.push((yield* quark.call(Devices.takeScreenshot, { id: PHONE })).path);
        yield* TestClock.adjust("1 second");
      }
      expect(readdirSync(folder).sort()).toEqual(
        taken
          .slice(1)
          .map((path) => path.slice(folder.length + 1))
          .sort(),
      );
      expect(existsSync(taken[0] ?? "")).toBe(false);

      const saved = join(quark.dataDir, "saved.png");
      yield* quark.call(Devices.saveScreenshot, { from: taken[12] ?? "", to: saved });
      expect(existsSync(saved)).toBe(true);
      // Only a screenshot Devices took is copied anywhere.
      expect(
        (yield* Effect.flip(
          quark.call(Devices.saveScreenshot, {
            from: join(quark.dataDir, "toolchain.json"),
            to: join(quark.dataDir, "copy.json"),
          }),
        ))._tag,
      ).toBe("INVALID_INPUT");
    }),
);

/** Every file under `folder`, and when each was last written. */
const filesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => `${name} ${statSync(join(folder, name)).mtimeMs}`);

/** What a glance shows. */
const said = ({ image }: { image: string }) => Buffer.from(image, "base64").toString();

/** Devices with one ready phone, whose screen is `look 1`, `look 2`, …: each
 * screencap waits for the test to print it. */
const onePhone = Effect.gen(function* () {
  const trackers = yield* Queue.unbounded<Running>();
  const captures = yield* Queue.unbounded<Running>();
  const { quark, started } = yield* startDevices({
    host: LINUX,
    installed: ["tools"],
    protocol: ADB_PROTOCOL,
    start: (each) => {
      if (!named(each, "adb")) return undefined;
      const to = each.args.includes("track-devices")
        ? trackers
        : each.args.includes("screencap")
          ? captures
          : undefined;
      return to
        ? Effect.flatMap(running, (program) =>
            Effect.andThen(Queue.offer(to, program), program.command),
          )
        : ended();
    },
  });
  const tracker = yield* Queue.take(trackers);
  const lists = (...lines: string[]) =>
    Effect.andThen(
      tracker.print(frame(...lines)),
      quark.until(
        Devices.state,
        (state) => state.devices.some((d) => d.id === PHONE) === lines.length > 0,
      ),
    );
  const phone = `${PHONE}\tdevice model:Pixel_9`;
  yield* lists(phone);
  return {
    quark,
    lists,
    phone,
    /** The next screencap prints `said` and ends. */
    shows: (said: string, code = 0) =>
      Effect.gen(function* () {
        const capture = yield* Queue.take(captures);
        yield* capture.print(said);
        yield* capture.exit(code);
      }),
    /** The next screencap, which prints nothing. */
    stalls: Queue.take(captures),
    captured: Effect.map(
      started,
      (all) => all.filter(({ args }) => args.includes("screencap")).length,
    ),
    glance: Effect.map(quark.call(Devices.glance, { id: PHONE }), said),
    fresh: Effect.map(quark.call(Devices.glance, { id: PHONE, fresh: true }), said),
  };
});

it.effect(
  "a list's glance is the picture itself: it writes no file, and the person's twelve stay",
  () =>
    Effect.gen(function* () {
      const { quark, shows, glance, captured } = yield* onePhone;
      for (let shot = 0; shot < 12; shot++) {
        const taking = yield* Effect.forkScoped(quark.call(Devices.takeScreenshot, { id: PHONE }));
        yield* shows("the person's");
        yield* Fiber.join(taking);
        yield* TestClock.adjust("1 second");
      }
      const before = filesIn(quark.dataDir);
      expect(readdirSync(join(quark.dataDir, "screenshots"))).toHaveLength(12);
      for (let look = 0; look < 13; look++) {
        const looking = yield* Effect.forkScoped(glance);
        yield* shows(`look ${look}`);
        expect(yield* Fiber.join(looking)).toBe(`look ${look}`);
        yield* TestClock.adjust("30 seconds");
      }
      expect(yield* captured).toBe(25);
      expect(filesIn(quark.dataDir)).toEqual(before);
    }),
);

it.effect("two phones looking share one glance for 30 seconds, and one leaving leaves it", () =>
  Effect.gen(function* () {
    const { shows, glance, captured } = yield* onePhone;
    const first = yield* Effect.forkScoped(glance);
    const second = yield* Effect.forkScoped(glance);
    yield* TestClock.adjust("1 millis");
    yield* Fiber.interrupt(first);
    yield* shows("look 1");
    expect(yield* Fiber.join(second)).toBe("look 1");
    yield* TestClock.adjust("29 seconds");
    expect(yield* glance).toBe("look 1");
    expect(yield* captured).toBe(1);
    yield* TestClock.adjust("1 second");
    const later = yield* Effect.forkScoped(glance);
    yield* shows("look 2");
    expect(yield* Fiber.join(later)).toBe("look 2");
    expect(yield* captured).toBe(2);
  }),
);

it.effect("a new picture asked for is taken at once, and stands in place of the last", () =>
  Effect.gen(function* () {
    const { shows, glance, fresh, captured } = yield* onePhone;
    const first = yield* Effect.forkScoped(glance);
    yield* shows("look 1");
    expect(yield* Fiber.join(first)).toBe("look 1");
    yield* TestClock.adjust("20 seconds");
    const anew = yield* Effect.forkScoped(fresh);
    yield* shows("look 2");
    expect(yield* Fiber.join(anew)).toBe("look 2");
    // The first one's time ends; the new one stands on.
    yield* TestClock.adjust("20 seconds");
    expect(yield* glance).toBe("look 2");
    expect(yield* captured).toBe(2);
  }),
);

it.effect(
  "a picture past what one answer holds comes in parts, all of one taking or not at all",
  () =>
    Effect.gen(function* () {
      const { quark, shows, captured } = yield* onePhone;
      const whole = "a busy wallpaper ".repeat(300_000);
      const first = yield* Effect.forkScoped(quark.call(Devices.glance, { id: PHONE }));
      yield* shows(whole);
      const { taking, parts, image } = yield* Fiber.join(first);
      expect(parts).toBeGreaterThan(1);
      const images = [image];
      for (let part = 1; part < parts; part++) {
        const next = yield* quark.call(Devices.glance, { id: PHONE, rest: { taking, part } });
        expect(next.taking).toBe(taking);
        images.push(next.image);
      }
      for (const each of images)
        expect(JSON.stringify({ image: each }).length).toBeLessThan(QUARK_LIMITS.resultBytes);
      expect(said({ image: images.join("") }) === whole).toBe(true);
      expect(yield* captured).toBe(1);
      // Another phone's new picture takes its place: no part of the first comes after.
      const anew = yield* Effect.forkScoped(quark.call(Devices.glance, { id: PHONE, fresh: true }));
      yield* shows("look 2");
      yield* Fiber.join(anew);
      const late = quark.call(Devices.glance, { id: PHONE, rest: { taking, part: 1 } });
      expect((yield* Effect.flip(late))._tag).toBe("GLANCE_GONE");
      expect(yield* captured).toBe(2);
    }),
);

it.effect("a phone that leaves takes its glance with it, and one that failed is taken anew", () =>
  Effect.gen(function* () {
    const { lists, phone, shows, glance, captured } = yield* onePhone;
    const first = yield* Effect.forkScoped(glance);
    yield* shows("look 1");
    yield* Fiber.join(first);
    yield* lists();
    yield* TestClock.adjust("1 millis");
    yield* lists(phone);
    const back = yield* Effect.forkScoped(Effect.flip(glance));
    yield* shows("", 1);
    expect((yield* Fiber.join(back))._tag).toBe("DEVICE_ACTION_FAILED");
    const again = yield* Effect.forkScoped(glance);
    yield* shows("look 2");
    expect(yield* Fiber.join(again)).toBe("look 2");
    expect(yield* captured).toBe(3);
  }),
);

it.effect("a phone that never answers ends its glance, and the next is taken", () =>
  Effect.gen(function* () {
    const { shows, stalls, glance } = yield* onePhone;
    const first = yield* Effect.forkScoped(Effect.exit(glance));
    const stalled = yield* stalls;
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(first))._tag).toBe("Failure");
    expect(yield* stalled.ended).toBe(true);
    const next = yield* Effect.forkScoped(glance);
    yield* shows("look 1");
    expect(yield* Fiber.join(next)).toBe("look 1");
  }),
);

it.effect(
  "an agent's look at the screen is an image and no file: it takes none of the person's twelve",
  () =>
    Effect.gen(function* () {
      const dataDir = mkdtempSync(join(tmpdir(), "devices-shots-"));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dataDir, { recursive: true })));
      // Shots alone, over a list with one ready phone whose screencap prints a picture.
      // The in-test quark can't attach an image to an answer, so this asks the owner itself.
      const shots = yield* Effect.service(Shots).pipe(
        Effect.provide(Shots.layer),
        Effect.provideService(Quark, { dataDir } as typeof Quark.Service),
        Effect.provideService(Hub, {} as typeof Hub.Service),
        Effect.provideService(Roster, {
          screenOf: () => Effect.succeed({ platform: "android", serial: PHONE }),
          command: () => Effect.succeed(ended({ stdout: "a picture" })),
        } as Partial<typeof Roster.Service> as typeof Roster.Service),
      );
      for (let look = 0; look < 13; look++) {
        const shot = yield* shots.forAgent(PHONE);
        expect([shot.mimeType, Buffer.from(shot.image).toString()]).toEqual([
          "image/png",
          "a picture",
        ]);
      }
      expect(readdirSync(dataDir)).toEqual([]);
    }),
);

it.effect("an agent's look at a simulator, and a glance, is its own JPEG; no file stays", () =>
  Effect.gen(function* () {
    const dataDir = mkdtempSync(join(tmpdir(), "devices-shots-"));
    yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dataDir, { recursive: true })));
    const written: string[] = [];
    const simulator = { id: "SIM", name: "iPhone", state: "ready" } as Device;
    // The simulator's own tool writes where it's told; the device view is never asked.
    // Its own for the whole test: a glance is taken in its scope.
    const built = yield* Layer.build(Shots.layer).pipe(
      Effect.provideService(Quark, { dataDir } as typeof Quark.Service),
      Effect.provideService(Hub, {} as typeof Hub.Service),
      Effect.provideService(Roster, {
        find: () => Effect.succeed(simulator),
        changes: Stream.concat(Stream.make([simulator]), Stream.never),
        screenOf: () => Effect.succeed({ platform: "ios", udid: "SIM" }),
        onDevice: (command) =>
          Effect.sync(() => {
            const path = command.args.at(-1) ?? "";
            writeFileSync(path, "a jpeg");
            written.push(path);
            return "";
          }),
      } as Partial<typeof Roster.Service> as typeof Roster.Service),
    );
    const shots = Context.get(built, Shots);
    const shot = yield* shots.forAgent("SIM");
    expect([shot.mimeType, Buffer.from(shot.image).toString()]).toEqual(["image/jpeg", "a jpeg"]);
    const glance = yield* shots.glance("SIM");
    expect([glance.mimeType, said(glance)]).toEqual(["image/jpeg", "a jpeg"]);
    expect(written.map((path) => existsSync(path))).toEqual([false, false]);
    expect(readdirSync(dataDir)).toEqual([]);
  }),
);
