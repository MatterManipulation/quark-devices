// Pictures of a device's screen: the person's, kept in Devices' data for them to
// copy or save; an agent's, which is shown to it and not kept; and a phone's
// glance, which is never a file.
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { MatterFailure } from "@matter/sdk";
import { Quark } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { agentPicture, wholePng } from "./agent-picture.js";
import {
  type DeviceCommand,
  jpegShotCommand,
  rawScreencapCommand,
  screencapCommand,
} from "./device-actions.js";
import {
  DeviceActionFailed,
  type Failing,
  GlanceGone,
  InvalidInput,
  type IoFailed,
  type shotErrors,
} from "./errors.js";
import { Hub } from "./hub.js";
import { collect, collectBytes, io } from "./programs.js";
import { Roster, whileReady } from "./roster.js";

/** The person's screenshots that stay in Devices' data, the newest. */
const SHOTS_KEPT = 12;
/** How long a glance stands: whoever asks meanwhile gets the same one. */
const GLANCE_STANDS = "30 seconds";
/** What a glance may take: as long as Matter lets its call wait. */
const GLANCE_TAKES = "30 seconds";
/** An Android screenshot past this isn't one: something else is talking. */
const SCREENSHOT_MAX = 64_000_000;

/** The most of a glance one answer holds, in characters: Matter sends none past 4 MB. */
const GLANCE_PART = 3_000_000;

type MimeType = "image/png" | "image/jpeg";
/** A device's screen in base64. */
interface Glance {
  readonly image: string;
  readonly mimeType: MimeType;
}
/** One taking of a glance: what it is called, and it once it came. */
interface Taking {
  readonly taking: string;
  readonly came: Deferred.Deferred<Glance, ShotFailure>;
}
type ShotFailure = Failing<typeof shotErrors> | IoFailed | MatterFailure;

export class Shots extends Context.Service<
  Shots,
  {
    /** Takes device `id`'s screen as a PNG the window can copy or save, and
     * answers where it is. */
    readonly take: (id: string) => Effect.Effect<{ path: string }, ShotFailure>;
    /** Device `id`'s screen, written nowhere: one stands for `GLANCE_STANDS` in
     * memory, or until the device is no longer ready or a `fresh` one is asked for.
     * Its first part, or of the taking that stands the one `rest` names. */
    readonly glance: (
      id: string,
      of?: { fresh?: true; rest?: { taking: string; part: number } },
    ) => Effect.Effect<Glance & { taking: string; parts: number }, ShotFailure | GlanceGone>;
    /** Copies a file in Devices' screenshots folder to where the person chose. */
    readonly save: (from: string, to: string) => Effect.Effect<void, InvalidInput | IoFailed>;
    /** Device `id`'s screen for an agent, small enough to be shown to it, and how
     * much smaller than the screen it is. */
    readonly forAgent: (id: string) => Effect.Effect<
      {
        image: Uint8Array;
        mimeType: MimeType;
        scale?: number;
      },
      ShotFailure
    >;
  }
>()("@matter/devices/Shots") {
  static readonly layer = Layer.effect(Shots, make());
}

function make() {
  return Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    const roster = yield* Roster;
    const hub = yield* Hub;
    const owner = yield* Scope.Scope;
    const folder = join(dataDir, "screenshots");

    /** An Android screen from adb: through the hub it would start a capture,
     * which on a real phone runs on unseen. */
    const screencap = (capture: DeviceCommand) =>
      Effect.scoped(
        Effect.gen(function* () {
          const command = yield* roster.command(capture);
          yield* Effect.ignore(command.end);
          const [png, said, exit] = yield* Effect.all(
            [collectBytes(command.stdout, SCREENSHOT_MAX), collect(command.stderr), command.exited],
            { concurrency: 3 },
          );
          if (exit.kind !== "exited" || exit.code !== 0 || !png)
            return yield* new DeviceActionFailed({
              description: "The device didn't take a screenshot",
              said: said.slice(0, 2000),
            });
          return png;
        }),
      );

    const forAgent = Effect.fn(function* (id: string) {
      const screen = yield* roster.screenOf(id);
      if (screen.platform === "android") {
        const sent = yield* screencap(rawScreencapCommand(screen.serial));
        const picture = yield* Effect.tryPromise(() => agentPicture(sent)).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (picture)
          return { image: picture.png, mimeType: "image/png" as const, scale: picture.scale };
        // Colours `agentPicture` doesn't read, or no picture: the device's own PNG, or why
        // there is none.
        const own = yield* screencap(screencapCommand(screen.serial));
        const png = wholePng(own);
        // A device that refuses says why where the picture would be.
        if (!png)
          return yield* new DeviceActionFailed({
            description: "The device didn't take a screenshot",
            said: own.toString("utf8", 0, 500),
          });
        return { image: png, mimeType: "image/png" as const };
      }
      // A simulator's as a JPEG: a busy wallpaper makes a PNG too big to show an agent.
      return yield* Effect.acquireUseRelease(
        io(() => mkdtemp(join(tmpdir(), "matter-devices-"))),
        (scratch) =>
          Effect.gen(function* () {
            const path = join(scratch, "screen.jpeg");
            yield* roster.onDevice(
              jpegShotCommand(screen.udid, path),
              "The iOS simulator didn't take a screenshot",
            );
            return { image: yield* io(() => readFile(path)), mimeType: "image/jpeg" as const };
          }),
        (scratch) =>
          Effect.ignore(Effect.tryPromise(() => rm(scratch, { recursive: true, force: true }))),
      );
    });

    /** The glances that stand, each from when its taking began. */
    const glances = new Map<string, Taking>();
    /** Takes a glance of device `id` for all who ask, then keeps it, some
     * megabytes, while it stands; one that failed isn't kept. */
    const takeGlance = Effect.fn(function* (id: string, glance: Taking) {
      const taken = yield* whileReady(roster, id, forAgent(id)).pipe(
        Effect.timeoutOrElse({
          duration: GLANCE_TAKES,
          orElse: () =>
            Effect.fail(
              new DeviceActionFailed({
                description: "The device didn't take a screenshot",
                said: `Nothing came in ${GLANCE_TAKES}.`,
              }),
            ),
        }),
        Effect.map(({ image, mimeType }) => ({
          image: Buffer.from(image).toString("base64"),
          mimeType,
        })),
        Effect.exit,
      );
      // A fresh one may stand in its place by now.
      const drop = () => glances.get(id) === glance && glances.delete(id);
      if (Exit.isFailure(taken)) drop();
      yield* Deferred.done(glance.came, taken);
      if (Exit.isFailure(taken)) return;
      yield* roster.changes.pipe(
        Stream.filter((devices) => !devices.some((d) => d.id === id && d.state === "ready")),
        Stream.runHead,
        Effect.timeoutOption(GLANCE_STANDS),
      );
      drop();
    });

    return Shots.of({
      glance: Effect.fn(function* (id, { fresh, rest } = {}) {
        let glance = glances.get(id);
        if (rest && glance?.taking !== rest.taking) return yield* new GlanceGone();
        if (!glance || fresh) {
          glance = { taking: randomUUID(), came: Deferred.makeUnsafe() };
          glances.set(id, glance);
          yield* Effect.forkIn(takeGlance(id, glance), owner);
        }
        const { image, mimeType } = yield* Deferred.await(glance.came);
        const from = (rest?.part ?? 0) * GLANCE_PART;
        return {
          taking: glance.taking,
          parts: Math.ceil(image.length / GLANCE_PART),
          image: image.slice(from, from + GLANCE_PART),
          mimeType,
        };
      }),
      take: Effect.fn(function* (id) {
        const screen = yield* roster.screenOf(id);
        const png =
          screen.platform === "ios"
            ? yield* hub.screenshot(screen.udid)
            : yield* screencap(screencapCommand(screen.serial));
        yield* io(() => mkdir(folder, { recursive: true }));
        const path = join(
          folder,
          `screenshot-${yield* Clock.currentTimeMillis}-${randomUUID()}.png`,
        );
        yield* io(() => writeFile(path, png, { flag: "wx" }));
        // Named by when they were taken: the oldest go.
        const kept = (yield* io(() => readdir(folder))).filter((n) => n.endsWith(".png")).sort();
        yield* Effect.forEach(
          kept.slice(0, -SHOTS_KEPT),
          (name) => io(() => rm(join(folder, name), { force: true })),
          { discard: true },
        );
        return { path };
      }),
      save: Effect.fn(function* (from, to) {
        const inside = relative(folder, resolve(from));
        if (!inside || inside.startsWith("..") || isAbsolute(inside))
          return yield* new InvalidInput({
            description: "Devices saves only files from its screenshots folder.",
          });
        yield* io(() => copyFile(from, to));
      }),
      forAgent,
    });
  });
}
