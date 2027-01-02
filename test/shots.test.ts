// Pictures of a device's screen: the person's twelve, an agent's one, and a
// list's glance.
import { randomFillSync } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, inflateSync } from "node:zlib";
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
import { agentPicture } from "../src/agent-picture.js";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { Hub } from "../src/hub.js";
import { Roster } from "../src/roster.js";
import { type Device, devicesService as Devices } from "../src/service.js";
import { Shots } from "../src/shots.js";
import { frame, LINUX, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const PHONE = "R3CN90TEST1";

/** What `screencap` prints of a `width` by `height` screen: `at` gives each point's colour. */
function capture(width: number, height: number, at: (x: number, y: number) => number[]): Buffer {
  const raw = Buffer.alloc(16 + width * height * 4, 255);
  for (const [i, field] of [width, height, 1, 1].entries()) raw.writeUInt32LE(field, i * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw.set(at(x, y), 16 + (y * width + x) * 4);
  return raw;
}

/** A PNG's size and its colours, read as its format says: each byte is stored less
 * whichever of its neighbours (left, above, above left) is nearest left + above - corner. */
function readPng(png: Uint8Array) {
  const bytes = Buffer.from(png);
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  const packed = bytes.subarray(41, 41 + bytes.readUInt32BE(33));
  const rows = inflateSync(packed);
  const stride = width * 3 + 1;
  const byte = (y: number, i: number) => (y < 0 || i < 1 ? 0 : (rows[y * stride + i] as number));
  for (let y = 0; y < height; y++) {
    expect(rows[y * stride]).toBe(4);
    for (let i = 1; i < stride; i++) {
      const near = [byte(y, i - 3), byte(y - 1, i), byte(y - 1, i - 3)] as const;
      const guess = near[0] + near[1] - near[2];
      const [nearest = 0] = [...near].sort((a, b) => Math.abs(guess - a) - Math.abs(guess - b));
      rows[y * stride + i] = byte(y, i) + nearest;
    }
  }
  return {
    size: [width, height],
    at: (x: number, y: number) => [1, 2, 3].map((c) => byte(y, x * 3 + c)),
  };
}

/** Shots alone, over a list with one ready phone whose screencap prints `sent`, and
 * where it's asked for a PNG, `own`.
 * The in-test quark can't attach an image to an answer, so this asks the owner itself. */
const shotsOf = (dataDir: string, sent: Buffer, own: Parameters<typeof ended>[0] = {}) =>
  Effect.service(Shots).pipe(
    Effect.provide(Shots.layer),
    Effect.provideService(Quark, { dataDir } as typeof Quark.Service),
    Effect.provideService(Hub, {} as typeof Hub.Service),
    Effect.provideService(Roster, {
      screenOf: () => Effect.succeed({ platform: "android", serial: PHONE }),
      command: ({ args }) => Effect.succeed(ended(args.includes("-p") ? own : { stdout: sent })),
    } as Partial<typeof Roster.Service> as typeof Roster.Service),
  );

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

/** A screen that says `text`, a letter in each point's red. */
const saying = (text: string) => capture(text.length, 1, (x) => [text.charCodeAt(x), 0, 0]);
/** What the screen a glance shows says. */
const said = ({ image }: { image: string }) => {
  const { size, at } = readPng(Buffer.from(image, "base64"));
  return Array.from({ length: size[0] ?? 0 }, (_, x) => String.fromCharCode(at(x, 0)[0] ?? 0)).join(
    "",
  );
};

/** The screen's own pixels, or its PNG. */
const isCapture = ({ args }: { readonly args: readonly string[] }) =>
  args.some((arg) => arg.startsWith("screencap"));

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
        : isCapture(each)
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
    /** The next screencap prints a screen, or one that says a text, and ends. */
    shows: (screen: string | Uint8Array, code = 0) =>
      Effect.gen(function* () {
        const capture = yield* Queue.take(captures);
        yield* capture.print(typeof screen === "string" ? saying(screen) : screen);
        yield* capture.exit(code);
      }),
    /** The next screencap, which prints nothing. */
    stalls: Queue.take(captures),
    captured: Effect.map(started, (all) => all.filter(isCapture).length),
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
      // Noise is the most a PNG can hold: this much is more than one answer's part.
      const noise = capture(750, 1250, () => []);
      randomFillSync(noise, 16);
      const first = yield* Effect.forkScoped(quark.call(Devices.glance, { id: PHONE }));
      yield* shows(noise);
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
      const whole = Buffer.from(images.join(""), "base64");
      expect((yield* Effect.promise(() => agentPicture(noise)))?.png.equals(whole)).toBe(true);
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
      const shots = yield* shotsOf(
        dataDir,
        capture(4, 3, (x, y) => [x * 60, y * 90, 7]),
      );
      for (let look = 0; look < 13; look++) {
        const { image, mimeType, scale } = yield* shots.forAgent(PHONE);
        expect([mimeType, scale]).toEqual(["image/png", 1]);
        // A small screen is shown as it is.
        const png = readPng(image);
        expect(png.size).toEqual([4, 3]);
        expect(png.at(3, 2)).toEqual([180, 180, 7]);
      }
      expect(readdirSync(dataDir)).toEqual([]);
    }),
);

it.effect(
  "an agent's look at a large screen is smaller, and dividing by its scale finds the same point",
  () =>
    Effect.gen(function* () {
      // A red button on blue, in the screen's own pixels.
      const inside = (x: number, y: number) => x >= 900 && x < 1000 && y >= 2700 && y < 2760;
      const screen = capture(1440, 3200, (x, y) => (inside(x, y) ? [250, 0, 0] : [0, 0, 250]));
      // As it comes from a device with gzip and from one without.
      for (const sent of [gzipSync(screen, { level: 1 }), screen]) {
        const { image, scale = 1 } = yield* (yield* shotsOf("", sent)).forAgent(PHONE);
        const png = readPng(image);
        expect([scale, png.size]).toEqual([0.49, [706, 1568]]);
        // Every point of the flat blue is that blue: none is lost between two of them.
        for (let i = 0; i < 400; i++) expect(png.at(i, i)).toEqual([0, 0, 250]);
        const red: [number, number][] = [];
        for (let y = 0; y < 1568; y++)
          for (let x = 0; x < 706; x++) if ((png.at(x, y)[0] ?? 0) > 125) red.push([x, y]);
        for (const [side, middle] of [950, 2730].entries()) {
          const along = red.map((point) => point[side] as number);
          const seen = (Math.min(...along) + Math.max(...along) + 1) / 2;
          expect(Math.abs(seen / scale - middle)).toBeLessThan(3);
        }
      }
    }),
);

it.effect("a screen of noise, the most a PNG can hold, still fits in an answer", () =>
  Effect.gen(function* () {
    // As large as is shown unscaled: averaging a larger one would calm it.
    const noise = capture(750, 1568, () => []);
    randomFillSync(noise, 16);
    const { image, scale = 1 } = yield* (yield* shotsOf("", noise)).forAgent(PHONE);
    expect(Math.ceil(image.length / 3) * 4).toBeLessThan(4_194_304);
    expect(readPng(image).size).toEqual([Math.round(750 * scale), Math.round(1568 * scale)]);
  }),
);

it.effect("a capture cut short is a failure, never a picture", () =>
  Effect.gen(function* () {
    const whole = capture(40, 30, () => [1, 2, 3]);
    const { image: png } = yield* (yield* shotsOf("", whole)).forAgent(PHONE);
    for (const sent of [whole.subarray(0, 900), gzipSync(whole).subarray(0, 30), Buffer.alloc(0)])
      for (const own of [png.subarray(0, png.length - 9), Buffer.alloc(0)])
        expect(
          (yield* Effect.flip((yield* shotsOf("", sent, { stdout: own })).forAgent(PHONE)))._tag,
        ).toBe("DEVICE_ACTION_FAILED");
  }),
);

it.effect("a screen in colours Devices doesn't read is the device's own PNG, as it is", () =>
  Effect.gen(function* () {
    const screen = capture(40, 30, () => [1, 2, 3]);
    const { image: png } = yield* (yield* shotsOf("", screen)).forAgent(PHONE);
    // Blue first, and ten bits a colour: as many bytes as the usual, in another order.
    for (const format of [5, 43]) {
      screen.writeUInt32LE(format, 8);
      // A phone with two screens warns first, in the same stream.
      for (const warned of ["", "[Warning] Multiple displays were found\n"]) {
        const own = { stdout: Buffer.concat([Buffer.from(warned), png]) };
        const shots = yield* shotsOf("", screen, own);
        expect(yield* shots.forAgent(PHONE)).toEqual({ image: png, mimeType: "image/png" });
      }
    }
  }),
);

it.effect("a screen that can't be captured fails with the device's own reason", () =>
  Effect.gen(function* () {
    const said = "Capture failed: the screen is protected";
    // adb's exec-out answers 0 and puts what the device says of a failure in its output.
    for (const refused of [{ stdout: said }, { code: 1, stderr: said }]) {
      const shots = yield* shotsOf("", Buffer.alloc(0), refused);
      expect(yield* Effect.flip(shots.forAgent(PHONE))).toMatchObject({
        _tag: "DEVICE_ACTION_FAILED",
        said,
      });
    }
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
    expect([glance.mimeType, Buffer.from(glance.image, "base64").toString()]).toEqual([
      "image/jpeg",
      "a jpeg",
    ]);
    expect(written.map((path) => existsSync(path))).toEqual([false, false]);
    expect(readdirSync(dataDir)).toEqual([]);
  }),
);
