// Xcode's iPhone and iPad simulators, through Apple's simctl. Devices boots
// them without Simulator's window: the hub streams the booted device.
import type { MatterFailure } from "@matter/sdk";
import { Poller, Processes } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  DeviceActionFailed,
  type IoFailed,
  IosDownloadFailed,
  SimulatorDidntStart,
  SimulatorDidntStop,
} from "../errors.js";
import { run } from "../programs.js";
import { type Shared, shared } from "../shared.js";
import type { IosDownload } from "../toolchain/guidance.js";
import { Computer, offered } from "../toolchain/host.js";
import { downloadIos, type XcodeState, xcodeState } from "../toolchain/xcode.js";

export interface Simulator {
  udid: string;
  name: string;
  /** "iOS 26.0", from the runtime's identifier. */
  os: string;
  booted: boolean;
  /** An iPad, by its device type (simctl's deviceTypeIdentifier). */
  tablet: boolean;
}

interface SimctlDevice {
  udid?: unknown;
  name?: unknown;
  state?: unknown;
  isAvailable?: unknown;
  deviceTypeIdentifier?: unknown;
}

/** The available iPhones and iPads of `xcrun simctl list -j devices available`,
 * newest iOS first, in Xcode's order within one. */
export function parseSimulators(json: string): Simulator[] {
  const parsed = JSON.parse(json) as { devices?: Record<string, SimctlDevice[]> };
  const runtimes = Object.entries(parsed.devices ?? {})
    .map(([runtime, devices]) => ({ version: /\.iOS-(\d+)-(\d+)/.exec(runtime), devices }))
    .filter((each) => each.version)
    .sort((a, b) => version(b.version) - version(a.version));
  const simulators: Simulator[] = [];
  for (const { version: found, devices } of runtimes) {
    const os = `iOS ${found?.[1]}.${found?.[2]}`;
    for (const device of devices) {
      const kind = String(device.deviceTypeIdentifier ?? "");
      if (device.isAvailable !== true || !/\.(iPhone|iPad)-/.test(kind)) continue;
      if (typeof device.udid !== "string" || typeof device.name !== "string") continue;
      simulators.push({
        udid: device.udid,
        name: device.name,
        os,
        booted: device.state === "Booted",
        tablet: /\.iPad-/.test(kind),
      });
    }
  }
  return simulators;
}

function version(found: RegExpExecArray | null): number {
  return Number(found?.[1] ?? 0) * 1000 + Number(found?.[2] ?? 0);
}

const XCRUN = "/usr/bin/xcrun";
/** simctl's JSON has no documented blocking state read. Matter pauses this
 * shared pace while no Devices window or Setup page is on screen. */
export const SIMULATOR_GAP = "10 seconds";

export interface AppleFacts {
  /** No check has answered yet; later refreshes keep the last answer while they run. */
  readonly discovering: boolean;
  /** None until the first check answers, and off Apple-silicon Macs. */
  readonly xcode: XcodeState | undefined;
  readonly ios: IosDownload;
  readonly simulators: readonly Simulator[];
}

export class Simulators extends Context.Service<
  Simulators,
  {
    readonly facts: Effect.Effect<AppleFacts>;
    /** The facts now, then each change. */
    readonly changes: Stream.Stream<AppleFacts>;
    /** Reads Xcode's state and its simulators. Xcode not listing them is a
     * state the person can act on, in the facts, not a failure of the read. */
    readonly refresh: Effect.Effect<void, IoFailed | MatterFailure>;
    /** Reads only the simulators once Xcode is ready, for an action and the
     * pace: a list that fails or is empty has it read Xcode's state too. */
    readonly relist: Effect.Effect<void, IoFailed | MatterFailure>;
    readonly boot: (udid: string) => Effect.Effect<void, SimulatorDidntStart | MatterFailure>;
    readonly shutdown: (udid: string) => Effect.Effect<void, SimulatorDidntStop | MatterFailure>;
    /** Xcode's download of iOS, about 8 GB, which every asker shares. */
    readonly ios: Shared<void, IosDownloadFailed | MatterFailure>;
    /** Opens the Xcode this Mac uses, as Devices found it. */
    readonly openXcode: Effect.Effect<void, MatterFailure>;
  }
>()("@matter/devices/Simulators") {
  static readonly layer = Layer.effect(Simulators, make());
}

function make() {
  return Effect.gen(function* () {
    const offer = offered(yield* Computer);
    const processes = yield* Processes;
    const provided = Effect.provideService(Processes, processes);
    const facts = yield* SubscriptionRef.make<AppleFacts>({
      discovering: offer.simulator,
      xcode: undefined,
      ios: { state: "idle" },
      simulators: [],
    });
    const change = (next: Partial<AppleFacts>) =>
      SubscriptionRef.update(facts, (now) => ({ ...now, ...next }));
    // Reads overlap (the window's, an agent's, a Start's own): they take turns,
    // so an older one never overwrites what a newer one found.
    const turn = yield* Semaphore.make(1);
    const list = run(XCRUN, ["simctl", "list", "-j", "devices", "available"]);
    const read = Effect.gen(function* () {
      if (!offer.simulator) return;
      const xcode = yield* xcodeState(run);
      if (xcode.kind !== "ready")
        return yield* change({
          discovering: false,
          xcode,
          ...(xcode.kind === "failed" ? {} : { simulators: [] }),
        });
      const listed = yield* list;
      yield* change(
        listed.code === 0
          ? { discovering: false, xcode, simulators: parseSimulators(listed.stdout) }
          : {
              discovering: false,
              xcode: { kind: "failed", app: xcode.app, detail: listed.stderr.slice(0, 2000) },
            },
      );
    });
    const refresh = read.pipe(provided, turn.withPermit);
    const relist = Effect.gen(function* () {
      if ((yield* SubscriptionRef.get(facts)).xcode?.kind !== "ready") return yield* read;
      const listed = yield* list;
      const simulators = listed.code === 0 ? parseSimulators(listed.stdout) : [];
      if (simulators.length === 0) return yield* read;
      yield* change({ simulators });
    }).pipe(provided, turn.withPermit);
    if (offer.simulator)
      yield* Poller.every(
        SIMULATOR_GAP,
        Effect.gen(function* () {
          yield* relist;
          const { xcode } = yield* SubscriptionRef.get(facts);
          if (xcode?.kind === "failed")
            return yield* new DeviceActionFailed({
              description: "Devices couldn't read the iOS simulators",
              said: xcode.detail,
            });
        }),
      ).pipe(Effect.asVoid);

    const ios = yield* shared(
      Effect.gen(function* () {
        yield* change({ ios: { state: "running" } });
        yield* downloadIos(run).pipe(
          Effect.tapError((error) =>
            change({ ios: { state: "failed", message: error.message, guidance: error.guidance } }),
          ),
        );
        yield* change({ ios: { state: "idle" } });
      }).pipe(Effect.ensuring(Effect.ignore(refresh)), provided),
      // Apple's download has no Cancel: Devices can't show it ends cleanly.
      () => new IosDownloadFailed({}),
    );

    return Simulators.of({
      facts: SubscriptionRef.get(facts),
      changes: SubscriptionRef.changes(facts),
      refresh,
      relist,
      // Booted without Simulator's window: the device view streams it.
      boot: Effect.fn(function* (udid) {
        const ran = yield* run(XCRUN, ["simctl", "bootstatus", udid, "-b"]).pipe(provided);
        if (ran.code !== 0)
          return yield* new SimulatorDidntStart({ said: ran.stderr.slice(0, 2000) });
      }),
      shutdown: Effect.fn(function* (udid) {
        const ran = yield* run(XCRUN, ["simctl", "shutdown", udid]).pipe(provided);
        // 149: it is shut down already.
        if (ran.code !== 0 && ran.code !== 149)
          return yield* new SimulatorDidntStop({ said: ran.stderr.slice(0, 2000) });
      }),
      ios,
      openXcode: Effect.gen(function* () {
        const { xcode } = yield* SubscriptionRef.get(facts);
        if (xcode && "app" in xcode) yield* run("/usr/bin/open", ["-a", xcode.app]).pipe(provided);
      }),
    });
  });
}
