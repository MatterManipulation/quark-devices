// Pictures of a device's screen: the person's twelve, and an agent's one.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { Quark } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { Hub } from "../src/hub.js";
import { Roster } from "../src/roster.js";
import { devicesService as Devices } from "../src/service.js";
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

it.effect("an agent's look at a simulator is a JPEG the simulator took, and no file stays", () =>
  Effect.gen(function* () {
    const dataDir = mkdtempSync(join(tmpdir(), "devices-shots-"));
    yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dataDir, { recursive: true })));
    const written: string[] = [];
    // The simulator's own tool writes where it's told; the device view is never asked.
    const shots = yield* Effect.service(Shots).pipe(
      Effect.provide(Shots.layer),
      Effect.provideService(Quark, { dataDir } as typeof Quark.Service),
      Effect.provideService(Hub, {} as typeof Hub.Service),
      Effect.provideService(Roster, {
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
    const shot = yield* shots.forAgent("SIM");
    expect([shot.mimeType, Buffer.from(shot.image).toString()]).toEqual(["image/jpeg", "a jpeg"]);
    expect(written.map((path) => existsSync(path))).toEqual([false]);
    expect(readdirSync(dataDir)).toEqual([]);
  }),
);
