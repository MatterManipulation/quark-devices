// The one list of devices, and what is done to one of them: starting and
// stopping an emulator or simulator, and running adb or Apple's tools on it.
// A device's starts and stops take turns, and a Stop ends its Starts under way.
// A device has one Stop at a time, which runs to its end in the run, holding
// the device's turn: a Stop meanwhile joins it, a Start waits for it.
import type { MatterFailure } from "@matter/sdk";
import { type Call, type Command, type Person, Processes } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { serialOf } from "./android/emulators.js";
import { Adb } from "./android/link.js";
import { Emulators } from "./android/running.js";
import { Simulators } from "./apple/simulators.js";
import type { DeviceCommand } from "./device-actions.js";
import { composeDevices, emulatorId } from "./devices.js";
import {
  AdbUnavailable,
  DeviceActionFailed,
  DeviceGone,
  DeviceNotFound,
  DeviceNotReady,
  DeviceStopped,
  EmulatorUnreachable,
  type Failing,
  type IoFailed,
  NoAcceleration,
  NotStartable,
  SimulatorDidntStart,
  StartStopped,
  type startErrors,
  type stopErrors,
} from "./errors.js";
import { type Ran, run } from "./programs.js";
import type { Device, Screen } from "./service.js";
import { Toolchain } from "./toolchain/toolchain.js";

const XCRUN = "/usr/bin/xcrun";
/** How long a started device may take to show ready in the list. */
const LISTED = "30 seconds";
/** How long a call waits for a list that has yet to name its device. */
const FOUND = "20 seconds";
const tick = <A>(changes: Stream.Stream<A>): Stream.Stream<void> =>
  Stream.map(changes, () => undefined);

/** Who sent a Stop: the person in the window, or an agent. */
export type StoppedBy = StartStopped["by"];
/** A Start under way, which shows its device starting until it ends or a Stop
 * ends it, saying whose. */
interface Start {
  readonly id: string;
  readonly stopped: Deferred.Deferred<StoppedBy>;
}
type StopFailure = Failing<typeof stopErrors> | MatterFailure;
interface Moving {
  readonly starts: ReadonlySet<Start>;
  /** Those of them whose device has started and which wait for the list to
   * say so: their device no longer shows as starting for their sake. */
  readonly listing: ReadonlySet<Start>;
  /** Each device's Stop under way, by its id, and how it ends. */
  readonly stops: ReadonlyMap<string, Deferred.Deferred<void, StopFailure>>;
}

export interface DeviceSnapshot {
  readonly devices: readonly Device[];
  /** No source is still starting, refreshing or reconnecting. */
  readonly complete: boolean;
}

type OnDeviceFailure = AdbUnavailable | DeviceActionFailed | MatterFailure;

export class Roster extends Context.Service<
  Roster,
  {
    readonly devices: Effect.Effect<readonly Device[]>;
    readonly snapshot: Effect.Effect<DeviceSnapshot>;
    /** The list now, then each change. */
    readonly changes: Stream.Stream<readonly Device[]>;
    /** Reads what only a read tells: Devices' emulators and Xcode's simulators. */
    readonly refresh: Effect.Effect<void, IoFailed | MatterFailure>;
    readonly find: (id: string) => Effect.Effect<Device, DeviceNotFound>;
    /** A ready device's screen, or the coded reason it isn't ready. */
    readonly screenOf: (
      id: string,
    ) => Effect.Effect<Screen, DeviceNotFound | DeviceNotReady | IoFailed | MatterFailure>;
    /** Starts an emulator or simulator and answers it once it is ready. A
     * first emulator asks for Google's license, in the call, and downloads. */
    readonly start: (
      id: string,
    ) => Effect.Effect<Device, Failing<typeof startErrors> | MatterFailure, Call | Person>;
    /** Stops an emulator or simulator, ending its Starts under way. Begun, it
     * finishes whether or not its caller stays; a Stop meanwhile joins it. */
    readonly stop: (id: string, by: StoppedBy) => Effect.Effect<void, StopFailure>;
    /** Runs adb or Apple's tools for a device action and says how it went. */
    readonly run: (command: DeviceCommand) => Effect.Effect<Ran, AdbUnavailable | MatterFailure>;
    /** The same, answering what it printed; one that fails is coded with what it said. */
    readonly onDevice: (
      command: DeviceCommand,
      description: string,
    ) => Effect.Effect<string, OnDeviceFailure>;
    /** Starts one whose output is read as it runs. */
    readonly command: (
      command: DeviceCommand,
    ) => Effect.Effect<Command, AdbUnavailable | MatterFailure, Scope.Scope>;
  }
>()("@matter/devices/Roster") {
  static readonly layer = Layer.effect(Roster, make());
}

/** Keeps a device operation inside its readiness lifetime. Subscribe before
 * starting work, and end the work's scope before answering a lost device. */
export const whileReady = <A, E, R>(
  roster: Pick<typeof Roster.Service, "find" | "changes">,
  id: string,
  work: Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const device = yield* roster.find(id);
      if (device.state !== "ready")
        return yield* new DeviceNotReady({ device: device.name, state: device.state });
      const ended = (state: Device["state"] | undefined) =>
        state === "off" || state === "stopping"
          ? new DeviceStopped({ device: device.name })
          : new DeviceGone({ device: device.name });
      const watching = yield* Deferred.make<void>();
      const lost = roster.changes.pipe(
        Stream.runForEach((devices) => {
          const now = devices.find((each) => each.id === id);
          if (now?.state === "ready") return Deferred.succeed(watching, undefined);
          return Effect.fail(ended(now?.state));
        }),
        Effect.andThen(Effect.never),
      );
      // A refresh inside the work can see the loss before the stream does.
      const guarded = work.pipe(
        Effect.mapError((error) =>
          error instanceof DeviceNotReady
            ? ended(error.state)
            : error instanceof DeviceNotFound
              ? ended(undefined)
              : error,
        ),
      );
      return yield* Effect.raceFirst(lost, Effect.andThen(Deferred.await(watching), guarded));
    }),
  );

function make() {
  return Effect.gen(function* () {
    const toolchain = yield* Toolchain;
    const adb = yield* Adb;
    const emulators = yield* Emulators;
    const simulators = yield* Simulators;
    const processes = yield* Processes;
    const owner = yield* Scope.Scope;
    const moving = yield* SubscriptionRef.make<Moving>({
      starts: new Set(),
      listing: new Set(),
      stops: new Map(),
    });
    const turns = new Map<string, Semaphore.Semaphore>();
    /** One device's starts and stops, one at a time. */
    const turn = (id: string) => {
      const known = turns.get(id) ?? Semaphore.makeUnsafe(1);
      turns.set(id, known);
      return known;
    };

    const snapshot = Effect.gen(function* () {
      const [android, tools, running, apple, now] = yield* Effect.all([
        adb.facts,
        toolchain.facts,
        emulators.running,
        simulators.facts,
        SubscriptionRef.get(moving),
      ]);
      const devices = composeDevices({
        adb: android.devices,
        names: android.names,
        versions: android.versions,
        androidBooting: android.booting,
        emulators: tools.profiles.map(({ name, displayName }) => {
          const own = running.get(name);
          return {
            avd: name,
            name: displayName,
            ...(own ? { running: { serial: serialOf(own.port), state: own.phase } } : {}),
          };
        }),
        simulators: apple.simulators,
        booting: new Set(
          [...now.starts].filter((start) => !now.listing.has(start)).map((start) => start.id),
        ),
        stopping: new Set(now.stops.keys()),
      });
      return {
        devices,
        complete: (tools.tools.state !== "ready" || !android.discovering) && !apple.discovering,
      };
    });
    const devices = Effect.map(snapshot, (now) => now.devices);
    const refresh = Effect.all([toolchain.refresh, simulators.refresh, adb.connect], {
      concurrency: 3,
      discard: true,
    });
    const changes = Stream.mergeAll(
      [
        tick(adb.changes),
        tick(toolchain.changes),
        tick(emulators.changes),
        tick(simulators.changes),
        tick(SubscriptionRef.changes(moving)),
      ],
      { concurrency: "unbounded" },
    ).pipe(Stream.mapEffect(() => devices));
    /** The list read once in the run, for an id asked for before anything read it. */
    const firstRead = yield* Effect.cached(
      refresh.pipe(
        Effect.catch((error) => Effect.logWarning("Devices couldn't read its devices", error)),
        Effect.forkIn(owner),
      ),
    );
    const find = Effect.fn(function* (id: string) {
      const named = Effect.map(devices, (all) => all.find((each) => each.id === id));
      const known = yield* named;
      if (known) return known;
      // An agent keeps its ids over a restart, which leaves the list unread.
      yield* Effect.raceFirst(
        Effect.andThen(Effect.flatMap(firstRead, Fiber.await), adb.firstListed),
        changes.pipe(
          Stream.filter((all) => all.some((each) => each.id === id)),
          Stream.runHead,
        ),
      ).pipe(Effect.timeoutOption(FOUND));
      return (yield* named) ?? (yield* new DeviceNotFound({ id }));
    });

    /** A started device as the list has it once it is ready there too: an
     * emulator that booted is listed ready only when adb's own list has it. */
    const listedReady = Effect.fn(function* (started: Device) {
      const listed = yield* changes.pipe(
        Stream.map((all) => all.find((each) => each.id === started.id)),
        Stream.filter((each) => each?.state === "ready"),
        Stream.runHead,
        Effect.timeoutOption(LISTED),
      );
      const ready = Option.getOrUndefined(Option.flatten(listed));
      if (ready) return ready;
      if (started.kind === "simulator") return yield* new SimulatorDidntStart({});
      // adb lists the rest: only this emulator is missing, and it still runs.
      if ((yield* adb.facts).link.state === "connected")
        return yield* new EmulatorUnreachable({ device: started.name });
      return yield* new AdbUnavailable();
    });

    /** Runs a Start of `device`, which a Stop ends with START_STOPPED: `getting`
     * what it needs first, shared with every other Start that waits for it, so
     * a cancelled download ends them all; then `work`, in the device's turn;
     * then the list's own word that the device is ready, which it answers. */
    const starting = <A, E, R, E2, R2>(
      device: Device,
      getting: Effect.Effect<unknown, E2, R2>,
      work: Effect.Effect<A, E, R>,
    ) =>
      Effect.acquireUseRelease(
        Effect.gen(function* () {
          const start: Start = { id: device.id, stopped: yield* Deferred.make<StoppedBy>() };
          yield* SubscriptionRef.update(moving, (now) => ({
            ...now,
            starts: new Set(now.starts).add(start),
          }));
          return start;
        }),
        (start) =>
          Effect.raceFirst(
            Effect.gen(function* () {
              yield* getting;
              yield* turn(device.id).withPermit(work);
              yield* SubscriptionRef.update(moving, (now) => ({
                ...now,
                listing: new Set(now.listing).add(start),
              }));
              return yield* listedReady(device);
            }),
            Effect.flatMap(Deferred.await(start.stopped), (by) =>
              Effect.fail(new StartStopped({ device: device.name, by })),
            ),
          ),
        (start) =>
          SubscriptionRef.update(moving, (now) => {
            const starts = new Set(now.starts);
            const listing = new Set(now.listing);
            starts.delete(start);
            listing.delete(start);
            return { ...now, starts, listing };
          }),
      );
    /** Ends device `id`'s Starts under way and stops it with `work`, unless a
     * Stop of it is under way already, which this one joins. `work` runs in
     * the run's scope, in the device's turn: whoever leaves, it holds the
     * turn until it has ended, so nothing starts in its place meanwhile. */
    const stopping = (id: string, by: StoppedBy, work: Effect.Effect<void, StopFailure>) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const mine = yield* Deferred.make<void, StopFailure>();
          const [stop, starts] = yield* SubscriptionRef.modify(moving, (now) => {
            const under = now.stops.get(id);
            const next = under ? now : { ...now, stops: new Map(now.stops).set(id, mine) };
            return [[under ?? mine, now.starts] as const, next];
          });
          yield* Effect.forEach(
            [...starts].filter((start) => start.id === id),
            (start) => Deferred.succeed(start.stopped, by),
            { discard: true },
          );
          if (stop === mine)
            yield* turn(id)
              .withPermit(work)
              .pipe(
                Effect.onExit((exit) =>
                  Effect.andThen(
                    SubscriptionRef.update(moving, (now) => {
                      const stops = new Map(now.stops);
                      stops.delete(id);
                      return { ...now, stops };
                    }),
                    Deferred.done(mine, exit),
                  ),
                ),
                Effect.forkIn(owner),
              );
          return yield* restore(Deferred.await(stop));
        }),
      );
    /** The emulator profile a listed emulator's id names. */
    const profileOf = Effect.fn(function* (id: string) {
      const found = (yield* toolchain.facts).profiles.find((each) => emulatorId(each.name) === id);
      return found?.name ?? (yield* new DeviceNotFound({ id }));
    });
    const getEmulator = Effect.gen(function* () {
      yield* (yield* toolchain.get("emulator")).join;
    });
    const startEmulator = Effect.fn(function* (id: string) {
      const avd = yield* profileOf(id);
      // Its boot is watched with adb's client: only on a link Devices checked.
      yield* adb.linked;
      if ((yield* toolchain.facts).accel.state === "failed") return yield* new NoAcceleration();
      yield* emulators.start(avd);
    });

    const runOn = (command: DeviceCommand) =>
      command.tool === "adb"
        ? adb.run(command.args)
        : run(XCRUN, command.args).pipe(Effect.provideService(Processes, processes));

    return Roster.of({
      devices,
      snapshot,
      changes,
      refresh,
      find,
      screenOf: Effect.fn(function* (id) {
        if ((yield* find(id)).kind === "simulator") yield* simulators.refresh;
        const device = yield* find(id);
        if (device.state === "ready") return device.screen;
        return yield* new DeviceNotReady({ device: device.name, state: device.state });
      }),
      start: Effect.fn(function* (id) {
        const device = yield* find(id);
        if (!device.startable) return yield* new NotStartable({ device: device.name });
        return yield* device.kind === "simulator"
          ? starting(
              device,
              Effect.void,
              simulators.boot(id).pipe(Effect.ensuring(Effect.ignore(simulators.refresh))),
            )
          : starting(device, getEmulator, startEmulator(id));
      }),
      stop: Effect.fn(function* (id, by) {
        const device = yield* find(id);
        if (!device.startable) return yield* new NotStartable({ device: device.name });
        yield* stopping(
          id,
          by,
          Effect.gen(function* () {
            if (device.kind !== "simulator") return yield* emulators.stop(yield* profileOf(id));
            yield* simulators.shutdown(id).pipe(Effect.ensuring(Effect.ignore(simulators.refresh)));
          }),
        );
      }),
      run: runOn,
      onDevice: Effect.fn(function* (command, description) {
        const ran = yield* runOn(command);
        if (ran.code !== 0)
          return yield* new DeviceActionFailed({ description, said: ran.stderr.slice(0, 2000) });
        return ran.stdout;
      }),
      command: (command) =>
        command.tool === "adb" ? adb.command(command.args) : processes.command(XCRUN, command.args),
    });
  });
}
