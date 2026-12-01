// Devices' start run in the test, on the test's clock, with what reaches past
// it stood in for: the computer it runs on, adb's socket, and every program it
// starts. Its owners are the real ones.
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { Quark } from "@matter/sdk/backend";
import type { PersonOptions } from "@matter/testing";
import { startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { AppSocketRefused, AppSockets } from "../src/android/app-socket.js";
import { AdbPort } from "../src/android/link.js";
import definition from "../src/index.js";
import { devicesService } from "../src/service.js";
import { Computer, type Host, offered } from "../src/toolchain/host.js";
import { licenseDigest, licensesFor } from "../src/toolchain/licenses.js";
import { toolchainPaths } from "../src/toolchain/paths.js";
import type { Part } from "../src/toolchain/toolchain.js";
import { ended, type Program, programs, type Running, running, type Started } from "./programs.js";
import { storedJson } from "./stored.js";

export interface World {
  readonly host?: Host;
  /** What Google's downloads have already put in place, their licenses accepted. */
  readonly installed?: readonly Part[];
  /** What adb's port answers as Devices starts; none while nothing listens there. */
  readonly protocol?: number;
  /** Files left by an earlier run, before any owner starts. */
  readonly prepare?: (dataDir: string) => Effect.Effect<void>;
  /** Whether to open the list after startup, as a window normally does. */
  readonly discover?: boolean;
  /** The stream an app's socket gives; none while it has none. */
  readonly socket?: (serial: string, socket: string) => Duplex;
  /** The program a start gets; one it doesn't name ran and failed. */
  readonly start: (started: Started) => Program | undefined;
}

export const LINUX: Host = { os: "linux", arch: "x64" };
export const MAC: Host = { os: "macos", arch: "arm64" };

/** The same computer, stored tools and scripted program boundary for Devices or one owner. */
export const deviceWorld = (world: World) =>
  Effect.gen(function* () {
    const host = world.host ?? LINUX;
    const offer = offered(host);
    const port = yield* Ref.make(world.protocol);
    const portReads = yield* Ref.make(0);
    const starts: Started[] = [];
    const installed = world.installed ?? [];
    const prepare = Layer.effectDiscard(
      Effect.gen(function* () {
        const { dataDir } = yield* Quark;
        const paths = toolchainPaths(dataDir, host.os);
        const archives = [
          ...(installed.includes("tools") && offer.tools ? [offer.tools] : []),
          ...(installed.includes("emulator") && offer.emulator
            ? [offer.emulator.program, offer.emulator.image.archive]
            : []),
        ];
        yield* Effect.promise(async () => {
          for (const archive of archives)
            await mkdir(join(paths.sdk, ...archive.into.split("/")), { recursive: true });
          for (const file of [
            ...(installed.includes("tools") ? [paths.adb] : []),
            ...(installed.includes("emulator") ? [paths.emulator] : []),
          ]) {
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, "");
          }
          if (archives.length > 0)
            await writeFile(
              join(dataDir, "toolchain.json"),
              storedJson({
                licenses: licensesFor(offer).map((id) => ({ id, sha256: licenseDigest(id) })),
                installed: Object.fromEntries(archives.map(({ into, sha1 }) => [into, sha1])),
              }),
            );
        });
        if (world.prepare) yield* world.prepare(dataDir);
      }),
    );
    const outside = Layer.mergeAll(
      Layer.succeed(Computer, host),
      Layer.succeed(AppSockets, {
        open: (serial, socket) =>
          world.socket
            ? Effect.acquireRelease(
                Effect.sync(() => world.socket?.(serial, socket) as Duplex),
                (stream) => Effect.sync(() => stream.destroy()),
              )
            : Effect.fail(new AppSocketRefused()),
      }),
      Layer.succeed(AdbPort, {
        protocol: Ref.get(port).pipe(Effect.tap(() => Ref.update(portReads, (count) => count + 1))),
      }),
      programs((started) => {
        starts.push(started);
        return world.start(started) ?? ended({ code: 1 });
      }),
      prepare,
    );
    return {
      provide: outside,
      /** Every probe of adb's discovery socket. */
      portReads: Ref.get(portReads),
      /** What adb's port answers from now on. */
      answer: (protocol: number | undefined) => Ref.set(port, protocol),
      /** Every program started so far, in order. */
      started: Effect.sync(() => [...starts]),
    };
  });

export const startDevices = (world: World, person: PersonOptions = {}) =>
  Effect.gen(function* () {
    const fixture = yield* deviceWorld(world);
    const quark = yield* startQuark(definition, { ...person, provide: fixture.provide });
    // As a first window or agent's list does: Devices links adb then, not at its start.
    if (world.discover !== false)
      yield* Effect.forkScoped(Effect.ignore(quark.agent.call(devicesService.list)));
    return { ...fixture, quark };
  });

/** A program by its file's name, whatever folder it is in. */
export const named = (started: Started, name: string) =>
  started.file.endsWith(`/${name}`) || started.file.endsWith(`\\${name}`) || started.file === name;

/** One frame of `adb track-devices -l`: four hex digits of length, then its lines. */
export const frame = (...lines: string[]) => {
  const text = lines.map((line) => `${line}\n`).join("");
  return `${text.length.toString(16).padStart(4, "0")}${text}`;
};

/** agent-device as a stand-in: its daemon registers and says where it listens,
 * and each command an agent runs is handed to `commands`. Other programs:
 * none it names. */
export const agentDevice =
  (commands: Queue.Queue<Running>) =>
  (started: Started): Program | undefined => {
    if (started.args.some((arg) => arg.endsWith("daemon.js"))) {
      const state = started.options?.env?.AGENT_DEVICE_STATE_DIR ?? "";
      mkdirSync(state, { recursive: true });
      writeFileSync(join(state, "daemon.json"), JSON.stringify({ token: "t0ken", pid: 4242 }));
      return Effect.flatMap(running, (program) =>
        Effect.andThen(program.print("AGENT_DEVICE_DAEMON_HTTP_PORT=4310\n"), program.command),
      );
    }
    if (started.args.some((arg) => arg.endsWith("agent-device.mjs")))
      return Effect.flatMap(running, (program) =>
        Effect.andThen(Queue.offer(commands, program), program.command),
      );
    return undefined;
  };
