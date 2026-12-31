// The device view: Expo's device hub, which streams Android devices through
// serve-emu (scrcpy) and iOS simulators through serve-sim on loopback behind a
// token, and the window's way to it, a proxy that passes only the routes that
// show a device. It starts when the window opens, or with a simulator's first
// screenshot.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { MatterFailure } from "@matter/sdk";
import { Loopback, Processes, Quark } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { Simulators } from "./apple/simulators.js";
import { streamRates, type Viewer } from "./away-rate.js";
import { endCaptureCommand } from "./device-actions.js";
import { type Edge, makeEdge } from "./edge.js";
import {
  DeviceActionFailed,
  type Failing,
  HubFailed,
  type hubErrors,
  ScrcpyServerMissing,
} from "./errors.js";
import { keep, type Status } from "./kept.js";
import { phoneCaptures } from "./phone-captures.js";
import { announced, io, logged, pathKey } from "./programs.js";
import { heldProxy, type ProxyOptions } from "./proxy.js";
import { Roster } from "./roster.js";
import type { DevicesState } from "./service.js";
import { lookCommand, seenIn } from "./still-answers.js";
import { Toolchain } from "./toolchain/toolchain.js";

const require = createRequire(import.meta.url);
/** The hub's package, carried beside the backend by bundleExternals. */
const HUB_DIR = dirname(require.resolve("expo-device-hub/package.json"));
/** agent-device exports only `import`, so a require can't resolve it; the build
 * carries it into the same node_modules as the hub. */
export const AGENT_DEVICE_DIR = join(HUB_DIR, "..", "agent-device");
/** serve-emu's own word on where it looks for the scrcpy server. */
const SCRCPY_MODULE = join(HUB_DIR, "vendor", "serve-emu", "dist", "scrcpy-server.js");
const START = "30 seconds";
const END_CAPTURE = "15 seconds";
const LOOK = "2 seconds";

/** The hub's startup line: its address and the token it requires. */
const READY = /http:\/\/localhost:(\d+)\/\?token=([A-Za-z0-9._~-]+)/;
export function readyLine(line: string): { port: number; token: string } | undefined {
  const found = READY.exec(line);
  return found?.[1] && found[2] ? { port: Number(found[1]), token: found[2] } : undefined;
}

/** One screenshot request and its body share a cancellation scope. */
export const readScreenshot = Effect.fn(function* (
  hub: { readonly port: number; readonly token: string },
  udid: string,
  request: typeof fetch = fetch,
) {
  const failed = (cause: unknown) =>
    new DeviceActionFailed({
      description: "The iOS simulator didn't take a screenshot",
      said: String(cause).slice(0, 2000),
    });
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const signal = yield* Effect.abortSignal;
      const answer = yield* Effect.tryPromise({
        try: () =>
          request(
            `http://127.0.0.1:${hub.port}/vendor/serve-sim/api/screenshot?device=${encodeURIComponent(udid)}`,
            { method: "POST", headers: { authorization: `Bearer ${hub.token}` }, signal },
          ),
        catch: failed,
      });
      if (!answer.ok) return yield* failed(new Error(`HTTP ${answer.status}`));
      const bytes = yield* Effect.tryPromise({
        try: () => answer.arrayBuffer(),
        catch: failed,
      });
      return Buffer.from(bytes);
    }),
  );
});

type HubFailure = Failing<typeof hubErrors> | MatterFailure;
interface Running {
  readonly port: number;
  readonly token: string;
  /** The proxy's address, which the window's screens connect to. */
  readonly url: string;
  /** Whether it started with Android's tools: one that didn't has no adb. */
  readonly android: boolean;
  readonly exited: Effect.Effect<unknown>;
}

export class Hub extends Context.Service<
  Hub,
  {
    readonly state: Effect.Effect<DevicesState["hub"]>;
    /** Its state now, then each change. */
    readonly changes: Stream.Stream<DevicesState["hub"]>;
    /** Starts it unless it runs. */
    readonly open: Effect.Effect<void, HubFailure>;
    /** A simulator's screen as a PNG, straight from the hub (never through
     * the window's proxy). Android screens come from adb, which starts no capture. */
    readonly screenshot: (udid: string) => Effect.Effect<Buffer, HubFailure | DeviceActionFailed>;
  }
>()("@matter/devices/Hub") {
  static readonly layer = Layer.effect(Hub, make());
}

const shown = (status: Status<Running, HubFailure>): DevicesState["hub"] => {
  switch (status.state) {
    case "idle":
      return { kind: "off" };
    case "starting":
      return { kind: "starting" };
    case "running":
      return { kind: "ready", url: status.value.url, token: status.value.token };
    case "failed":
      return { kind: "failed", message: status.error.message };
    case "ended":
      return { kind: "failed", message: "The device view stopped." };
  }
};

function make() {
  return Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    const toolchain = yield* Toolchain;
    const roster = yield* Roster;
    const simulators = yield* Simulators;
    const processes = yield* Processes;
    const loopback = yield* Loopback;
    // Node's HTTP callbacks reach the run through its edge.
    const edge = yield* makeEdge;
    const scope = yield* Effect.scope;
    const toolsReady = Effect.map(toolchain.facts, (facts) => facts.tools.state === "ready");

    const captures = yield* phoneCaptures({
      isPhone: (serial) =>
        Effect.map(roster.devices, (devices) =>
          devices.some(
            (each) =>
              each.kind === "phone" &&
              each.state === "ready" &&
              each.screen.platform === "android" &&
              each.screen.serial === serial,
          ),
        ),
      end: (serial) =>
        roster
          .onDevice(
            endCaptureCommand(serial),
            "The phone didn't let Devices end its screen capture",
          )
          .pipe(
            Effect.timeout(END_CAPTURE),
            Effect.catch((error) =>
              Effect.logWarning("Devices couldn't end a phone's screen capture", error),
            ),
            Effect.asVoid,
          ),
    });
    /** The window starts a simulator's capture only while it's up and no Start
     * or Stop is under way: the hub would boot a stopped one. */
    const simulatorChanged = () =>
      simulators.refresh.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Devices couldn't read the simulator state", error),
        ),
      );
    const mayCapture = (udid: string) =>
      Effect.andThen(
        simulators.refresh,
        Effect.map(roster.devices, (devices) =>
          devices.some(
            (each) => each.id === udid && each.kind === "simulator" && each.state === "ready",
          ),
        ),
      ).pipe(
        Effect.catch((error) =>
          Effect.as(Effect.logWarning("Devices couldn't check the simulator", error), false),
        ),
      );

    /** The hub's own program, up and saying where it listens. */
    const hubProgram = Effect.gen(function* () {
      // Refused without its scrcpy server (`scripts/place-scrcpy.mjs` puts it
      // there at install): serve-emu would download one unverified into the
      // installed package, and Matter refuses a package that changed.
      const { SCRCPY_SERVER_PATH } = yield* io(
        () => import(pathToFileURL(SCRCPY_MODULE).href) as Promise<{ SCRCPY_SERVER_PATH: string }>,
      );
      if (!existsSync(SCRCPY_SERVER_PATH)) return yield* new ScrcpyServerMissing();
      const android = yield* toolsReady;
      const key = pathKey(process.env);
      const command = yield* processes.command(
        process.execPath,
        [
          join(HUB_DIR, "dist", "server", "cli.mjs"),
          "--require-token",
          "--stream-source",
          "scrcpy",
          "--transport",
          "h264",
        ],
        {
          env: {
            ...(android
              ? {
                  ...toolchain.env,
                  // serve-emu runs `adb` from PATH, whatever ANDROID_HOME says.
                  [key]: `${toolchain.paths.platformTools}${delimiter}${process.env[key] ?? ""}`,
                }
              : {}),
            ELECTRON_RUN_AS_NODE: "1",
            EXPO_DEVICE_HUB_STATE_DIR: join(dataDir, "hub"),
          },
        },
      );
      yield* command.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((text) => Effect.logInfo("hub", text.slice(0, 500))),
        Effect.ignore,
        Effect.forkScoped,
      );
      const address = yield* announced(
        command,
        readyLine,
        START,
        (why) => new HubFailed({ cause: new Error(why) }),
      );
      return { ...address, android, exited: Effect.exit(command.exited) };
    });
    /** A look that fails says nothing: the hub is asked instead, and says why. */
    const look = (serial: string) =>
      roster.onDevice(lookCommand(serial), "The device didn't say what it shows").pipe(
        Effect.map(seenIn),
        Effect.timeout(LOOK),
        Effect.catch(() => Effect.succeed(undefined)),
      );
    /** The window's way to the hub, on a loopback port of its own. */
    const proxyTo = (hub: { readonly port: number; readonly token: string }) =>
      Effect.gen(function* () {
        const rate = yield* streamRates(streamSettings(hub));
        return yield* heldProxy(
          {
            hubPort: hub.port,
            token: hub.token,
            look,
            ...proxyCallbacks(edge, scope, {
              warn: (what) =>
                Effect.logWarning(
                  "The window asked the hub for a route Devices doesn't pass",
                  what,
                ),
              mayCapture,
              simulatorChanged,
              capture: captures.use,
              rate,
            }),
          },
          edge,
        ).pipe(Effect.provideService(Loopback, loopback));
      });
    const kept = yield* keep<Running, HubFailure, never>({
      acquire: logged(
        Effect.gen(function* () {
          const hub = yield* hubProgram;
          return { ...hub, url: (yield* proxyTo(hub)).url };
        }),
      ),
      ended: (running) => running.exited,
    });
    // A hub started before Android's tools were there has no adb: once they
    // are, it starts again with them.
    yield* Stream.zipLatestWith(
      toolchain.changes,
      kept.changes,
      (facts, status) =>
        facts.tools.state === "ready" && status.state === "running" && !status.value.android,
    ).pipe(
      Stream.filter((stale) => stale),
      Stream.runForEach(() =>
        Effect.andThen(kept.end, kept.get).pipe(
          Effect.catch((error) => Effect.logWarning("The device view didn't start again", error)),
        ),
      ),
      Effect.forkScoped,
    );

    return Hub.of({
      state: Effect.map(kept.status, shown),
      changes: Stream.map(kept.changes, shown),
      open: Effect.asVoid(kept.get),
      screenshot: Effect.fn(function* (udid) {
        const hub = yield* kept.get;
        return yield* readScreenshot(hub, udid).pipe(Effect.onError(simulatorChanged));
      }),
    });
  });
}

/** How fast the hub sends an Android device's screen, read and changed. */
const streamSettings = (hub: { readonly port: number; readonly token: string }) => {
  const asked = (serial: string, rate?: number) =>
    Effect.tryPromise({
      try: async (signal) => {
        const answer = await fetch(
          `http://127.0.0.1:${hub.port}/vendor/serve-emu/api/stream-settings?device=${encodeURIComponent(serial)}`,
          {
            headers: {
              authorization: `Bearer ${hub.token}`,
              ...(rate === undefined ? {} : { "content-type": "application/json" }),
            },
            signal,
            ...(rate === undefined ? {} : { method: "PATCH", body: `{"h264Bitrate":${rate}}` }),
          },
        );
        if (!answer.ok) throw new Error(`Stream settings answered ${answer.status}`);
        const { h264Bitrate } = (await answer.json()) as { h264Bitrate?: unknown };
        if (typeof h264Bitrate !== "number") throw new Error("Stream settings said no rate");
        return h264Bitrate;
      },
      catch: (cause) => new HubFailed({ cause }),
    });
  return {
    read: (serial: string) => asked(serial),
    write: (serial: string, rate: number) => Effect.asVoid(asked(serial, rate)),
  };
};

/** The proxy's questions, each answered from the run through `edge`. A screen's
 * capture lasts until the proxy says it's over, in a scope of `scope`'s own, so
 * it ends with the run too. */
export function proxyCallbacks<E>(
  edge: Edge,
  scope: Scope.Scope,
  run: {
    readonly warn: (what: string) => Effect.Effect<void>;
    readonly mayCapture: (udid: string) => Effect.Effect<boolean>;
    readonly simulatorChanged: (udid: string) => Effect.Effect<void>;
    readonly capture: (serial: string) => Effect.Effect<void, E, Scope.Scope>;
    readonly rate: (serial: string, viewer: Viewer) => Effect.Effect<void, never, Scope.Scope>;
  },
): Pick<ProxyOptions<E>, "refused" | "mayCapture" | "simulatorChanged" | "androidDevice"> {
  return {
    refused: (what) => edge.tell(run.warn(what)),
    mayCapture: run.mayCapture,
    simulatorChanged: run.simulatorChanged,
    androidDevice: (serial, viewer) =>
      Effect.gen(function* () {
        const held = yield* Scope.fork(scope);
        yield* Scope.provide(
          Effect.andThen(run.capture(serial), viewer ? run.rate(serial, viewer) : Effect.void),
          held,
        ).pipe(Effect.onError(() => Scope.close(held, Exit.void)));
        return () => edge.tell(Scope.close(held, Exit.void));
      }),
  };
}
