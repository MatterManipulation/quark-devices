// Files the person or an agent puts on a device: an app to install, or a file
// copied where the device's file pickers find it.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type { MatterFailure } from "@matter/sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Actions from "./device-actions.js";
import {
  type copyErrors,
  DeviceActionFailed,
  type Failing,
  NotAFile,
  NotAnApp,
  type onDeviceErrors,
} from "./errors.js";
import { io } from "./programs.js";
import { Roster } from "./roster.js";
import type { CopiedFile } from "./service.js";

/** How many names a copy tries when something on the device keeps taking them. */
const NAME_TRIES = 5;

export class Files extends Context.Service<
  Files,
  {
    /** Installs an `.apk`, or a simulator's `.app`, and answers its name. */
    readonly install: (
      id: string,
      path: string,
    ) => Effect.Effect<
      { installed: string },
      Failing<typeof onDeviceErrors> | NotAnApp | MatterFailure
    >;
    /** Copies a file to a device, under its own name or the next one free. */
    readonly copy: (
      id: string,
      path: string,
    ) => Effect.Effect<CopiedFile, Failing<typeof copyErrors> | MatterFailure>;
  }
>()("@matter/devices/Files") {
  static readonly layer = Layer.effect(Files, make());
}

function make() {
  return Effect.gen(function* () {
    const roster = yield* Roster;
    // Copies take turns, so two never find the same name free.
    const turn = yield* Semaphore.make(1);

    /** To Android's Downloads. The file lands under a name of Devices' own, then
     * takes its name only if that's still free: an app that wrote the same name
     * meanwhile keeps its file. */
    const toAndroid = (serial: string, path: string) =>
      Effect.gen(function* () {
        const label = basename(path);
        const names = (yield* roster.onDevice(
          Actions.listDownloadsCommand(serial),
          "The device didn't say what's in its Downloads",
        )).split(/\r?\n/);
        const staged = `.devices-copy-${randomUUID()}`;
        const refused = (said?: string) =>
          new DeviceActionFailed({ description: `The device didn't take ${label}`, said });
        return yield* Effect.acquireUseRelease(
          roster.onDevice(
            Actions.pushCommand(serial, path, staged),
            `The device didn't take ${label}`,
          ),
          () =>
            Effect.gen(function* () {
              for (let attempt = 0; attempt < NAME_TRIES; attempt += 1) {
                const name = Actions.freeName(label, names);
                const placed = yield* roster.run(Actions.placeCommand(serial, staged, name));
                if (placed.code === 0) return { name, place: Actions.COPY_PLACE.android };
                if (placed.code !== Actions.NAME_TAKEN)
                  return yield* refused(placed.stderr.slice(0, 2000));
                names.push(name);
              }
              return yield* refused("Something on the device keeps taking its name.");
            }),
          () => Effect.ignore(roster.run(Actions.unstageCommand(serial, staged))),
        );
      });
    /** To a simulator's Files app, which is a folder on this computer. */
    const toSimulator = (udid: string, path: string) =>
      Effect.gen(function* () {
        const description = "The iOS simulator didn't say where its files go";
        const said = yield* roster.onDevice(Actions.appGroupsCommand(udid), description);
        const folder = Actions.parseFilesFolder(said);
        if (!folder)
          return yield* new DeviceActionFailed({ description, said: said.slice(0, 2000) });
        yield* io(() => mkdir(folder, { recursive: true }));
        const name = Actions.freeName(basename(path), yield* io(() => readdir(folder)));
        yield* io(() => copyFile(path, join(folder, name), constants.COPYFILE_EXCL));
        return { name, place: Actions.COPY_PLACE.ios };
      });

    return Files.of({
      install: Effect.fn(function* (id, path) {
        const screen = yield* roster.screenOf(id);
        if (!Actions.installable(screen.platform, path))
          return yield* new NotAnApp({ platform: screen.platform });
        yield* roster.onDevice(Actions.installCommand(screen, path), "The app didn't install");
        return { installed: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path };
      }),
      copy: (id, path) =>
        Effect.gen(function* () {
          const screen = yield* roster.screenOf(id);
          const file = yield* Effect.tryPromise(() => stat(path)).pipe(Effect.option);
          if (file._tag === "None" || !file.value.isFile())
            return yield* new NotAFile({ file: basename(path) });
          return yield* screen.platform === "android"
            ? toAndroid(screen.serial, path)
            : toSimulator(screen.udid, path);
        }).pipe(turn.withPermit),
    });
  });
}
