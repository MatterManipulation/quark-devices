// Agents drive a device through agent-device. Its daemon runs in the
// foreground under Matter, so it ends with Devices, and each command attaches
// to it by address and token, so none starts a daemon of its own. A device has
// one driver at a time: agents while their commands run there, or the person,
// whose first input takes it from them until Resume or the device goes.
import { mkdir, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { MatterFailure } from "@matter/sdk";
import { Processes, Quark } from "@matter/sdk/backend";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  commandAnswer,
  commandArgs,
  commandOutput,
  commandSaid,
  screenAfter,
  type Target,
} from "./agent-device.js";
import { endRunners, reapRunners } from "./apple/runners.js";
import { sessionOf } from "./devices.js";
import {
  CommandFailed,
  CommandRefused,
  DaemonFailed,
  type DeviceNotFound,
  type Failing,
  PersonTookOver,
  PersonUsing,
  type useErrors,
} from "./errors.js";
import { AGENT_DEVICE_DIR } from "./hub.js";
import { keep } from "./kept.js";
import { announced, io, logged, pathKey, run } from "./programs.js";
import { Roster } from "./roster.js";
import { Toolchain } from "./toolchain/toolchain.js";

const START = "30 seconds";
/** How long a device stays the agents' after their last command on it: they
 * think between commands, and the person's input in that time takes it over. */
export const AGENTS_LINGER = "1 minute";
const Registration = Schema.fromJsonString(
  Schema.Struct({ token: Schema.String, pid: Schema.Int }),
);

/** Who drives each device that has a driver, by its id: agents, from their
 * first command until a minute after their last, or the person, who took it
 * from them and holds it until they give it back. */
export type Driving = Readonly<Record<string, "agents" | "person">>;
/** An agent's command under way, by its own identity: `taken` ends it. */
interface Command {
  readonly taken: Deferred.Deferred<void>;
}
/** A device's driver: agents, with their commands under way (none during the
 * minute after their last), or the person. */
type Driver =
  | { readonly kind: "agents"; readonly commands: ReadonlySet<Command> }
  | { readonly kind: "person" };

export class AgentDevice extends Context.Service<
  AgentDevice,
  {
    readonly driving: Effect.Effect<Driving>;
    /** Who drives now, then each change. */
    readonly changes: Stream.Stream<Driving>;
    /** Runs one agent-device command on a ready device and answers what it said;
     * refused while the person holds the device, and ended if they take it. */
    readonly use: (
      id: string,
      args: readonly string[],
    ) => Effect.Effect<string, Failing<typeof useErrors> | MatterFailure>;
    /** Runs an agent's `work` on device `id` as its commands run there: refused
     * while the person holds the device, and ended if they take it. */
    readonly during: <A, E, R>(
      id: string,
      work: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | PersonTookOver | PersonUsing | DeviceNotFound, R>;
    /** Refuses an agent's start or stop of device `id` while the person holds it. */
    readonly unlessHeld: (id: string) => Effect.Effect<void, PersonUsing | DeviceNotFound>;
    /** The person takes device `id` from the agents driving it: their commands
     * there end, and their next are refused until `resume`. Nothing happens
     * to a device no agent drives. */
    readonly takeOver: (id: string) => Effect.Effect<void>;
    /** The person gives device `id` back. */
    readonly resume: (id: string) => Effect.Effect<void>;
  }
>()("@matter/devices/AgentDevice") {
  static readonly layer = Layer.effect(AgentDevice, make());
}

function make() {
  return Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    const toolchain = yield* Toolchain;
    const roster = yield* Roster;
    const processes = yield* Processes;
    const provided = Effect.provideService(Processes, processes);
    const state = join(dataDir, "agent-device");
    // agent-device keeps its logs, device claims and iOS runner builds in the
    // home folder: it gets one in Devices' data, so nothing lands in the person's.
    const home = join(state, "home");
    const leases = join(state, "runner-leases");
    const key = pathKey(process.env);
    const env = {
      ...toolchain.env,
      [key]: `${toolchain.paths.platformTools}${delimiter}${process.env[key] ?? ""}`,
      HOME: home,
      USERPROFILE: home,
      ELECTRON_RUN_AS_NODE: "1",
      AGENT_DEVICE_STATE_DIR: state,
      AGENT_DEVICE_IOS_RUNNER_LEASE_DIR: leases,
      AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
    };

    /** The daemon, up: what a command's environment needs to attach to it. */
    const daemon = Effect.gen(function* () {
      yield* io(() => mkdir(home, { recursive: true }));
      // Runners an earlier run left go before this run's daemon leases any.
      if (toolchain.offer.simulator)
        yield* reapRunners(leases, run).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Devices couldn't end an earlier iOS runner", error),
          ),
        );
      const since = yield* Clock.currentTimeMillis;
      const command = yield* processes.command(
        process.execPath,
        [join(AGENT_DEVICE_DIR, "dist", "src", "internal", "daemon.js")],
        {
          env: {
            ...env,
            AGENT_DEVICE_DAEMON_SERVER_MODE: "http",
            AGENT_DEVICE_DAEMON_IDLE_TIMEOUT_MS: "0",
          },
        },
      );
      // What it says of itself is the detail a failed start points the person to.
      yield* command.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((text) => Effect.logInfo("agent-device", text.slice(0, 500))),
        Effect.ignore,
        Effect.forkScoped,
      );
      const port = yield* announced(
        command,
        (line) => /^AGENT_DEVICE_DAEMON_HTTP_PORT=(\d+)$/.exec(line.trim())?.[1],
        START,
        (why) => new DaemonFailed({ said: why }),
      );
      const { token, pid } = yield* Effect.tryPromise(() =>
        readFile(join(state, "daemon.json"), "utf8"),
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Registration)),
        Effect.mapError(() => new DaemonFailed({ said: "It wrote no registration." })),
      );
      // Registered after the daemon, so it runs before the daemon is ended.
      if (toolchain.offer.simulator)
        yield* Effect.addFinalizer(() =>
          endRunners(leases, { pid, since }, run).pipe(
            Effect.catch((error) => Effect.logWarning("Devices couldn't end an iOS runner", error)),
          ),
        );
      return {
        attach: {
          AGENT_DEVICE_DAEMON_BASE_URL: `http://127.0.0.1:${port}`,
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: token,
        },
        exited: Effect.exit(command.exited),
      };
    }).pipe(provided);
    const kept = yield* keep({ acquire: logged(daemon), ended: ({ exited }) => exited });

    const owner = yield* Scope.Scope;
    const drivers = yield* SubscriptionRef.make<ReadonlyMap<string, Driver>>(new Map());
    const drivingOf = (now: ReadonlyMap<string, Driver>): Driving =>
      Object.fromEntries([...now].map(([id, driver]) => [id, driver.kind]));
    const without = (now: ReadonlyMap<string, Driver>, id: string) => {
      const next = new Map(now);
      next.delete(id);
      return next;
    };
    /** Puts `command` among device `id`'s, unless the person holds it. */
    const claim = (id: string, command: Command, device: string) =>
      Effect.flatMap(
        SubscriptionRef.modify(drivers, (now) => {
          const at = now.get(id);
          if (at?.kind === "person") return [false, now];
          const commands = new Set(at?.kind === "agents" ? at.commands : []).add(command);
          return [true, new Map(now).set(id, { kind: "agents", commands })];
        }),
        (claimed) => (claimed ? Effect.void : Effect.fail(new PersonUsing({ device }))),
      );
    /** Takes `command` off device `id`'s, and nothing it doesn't hold. The last
     * leaves the device the agents' for a minute more, unless one comes. */
    const letGo = (id: string, command: Command) =>
      Effect.gen(function* () {
        const idle = yield* SubscriptionRef.modify(drivers, (now) => {
          const at = now.get(id);
          if (at?.kind !== "agents" || !at.commands.has(command)) return [undefined, now];
          const commands = new Set(at.commands);
          commands.delete(command);
          const left: Driver = { kind: "agents", commands };
          return [commands.size === 0 ? left : undefined, new Map(now).set(id, left)];
        });
        if (!idle) return;
        yield* Effect.sleep(AGENTS_LINGER).pipe(
          Effect.andThen(
            SubscriptionRef.update(drivers, (now) =>
              now.get(id) === idle ? without(now, id) : now,
            ),
          ),
          Effect.forkIn(owner, { startImmediately: true }),
        );
      });
    /** Runs `work` on device `id` as `command`: taken over, it is ended there,
     * as a call that's cancelled is, before the takeover is answered. */
    const running = <A, E, R>(id: string, work: Effect.Effect<A, E, R>, command: Command) =>
      Effect.scoped(
        Effect.gen(function* () {
          const ran = yield* Effect.forkScoped(work);
          const done = yield* Effect.raceFirst(
            Effect.asSome(Fiber.join(ran)),
            Effect.as(Deferred.await(command.taken), Option.none()),
          );
          if (Option.isSome(done)) return done.value;
          yield* Fiber.interrupt(ran);
          return yield* new PersonTookOver({ device: (yield* roster.find(id)).name });
        }),
      );

    const during = Effect.fn(function* <A, E, R>(id: string, work: Effect.Effect<A, E, R>) {
      const { name } = yield* roster.find(id);
      const command: Command = { taken: yield* Deferred.make<void>() };
      // One step: a call cancelled between the claim and its release can't
      // leave the device the agents'.
      return yield* Effect.acquireUseRelease(
        claim(id, command, name),
        () => running(id, work, command),
        () => letGo(id, command),
      );
    });

    // A device that leaves, or is no longer ready, has no driver.
    yield* roster.changes.pipe(
      Stream.runForEach((devices) =>
        SubscriptionRef.update(drivers, (now) => {
          const gone = [...now].filter(
            ([id]) => !devices.some((device) => device.id === id && device.state === "ready"),
          );
          return gone.reduce((next, [id]) => without(next, id), now);
        }),
      ),
      Effect.forkScoped,
    );

    return AgentDevice.of({
      driving: Effect.map(SubscriptionRef.get(drivers), drivingOf),
      changes: Stream.map(SubscriptionRef.changes(drivers), drivingOf).pipe(
        Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      ),
      during,
      use: Effect.fn(function* (id, args) {
        const screen = yield* roster.screenOf(id);
        const target: Target =
          screen.platform === "android"
            ? { platform: "android", serial: screen.serial, session: sessionOf(id) }
            : { platform: "ios", udid: screen.udid, session: sessionOf(id) };
        const built = commandArgs(target, args);
        if ("refused" in built) return yield* new CommandRefused({ reason: built.refused });
        const { code, said } = yield* during(
          id,
          Effect.gen(function* () {
            const { attach } = yield* kept.get;
            const cli = (words: readonly string[]) =>
              run(process.execPath, [join(AGENT_DEVICE_DIR, "bin", "agent-device.mjs"), ...words], {
                env: { ...env, ...attach },
              }).pipe(provided);
            const ran = yield* cli(built.args);
            const said = commandSaid(ran);
            const after = screenAfter(target, built.args, ran.code === 0);
            if (!after) return { code: ran.code, said };
            const still = !after.wait || (yield* cli(after.wait)).code === 0;
            const screen = commandSaid(yield* cli(after.read));
            const now = still ? "The screen now:" : "The screen, still changing:";
            return { code: ran.code, said: `${said.trimEnd()}\n${now}\n${screen}` };
          }),
        );
        const output = commandOutput(said);
        if (code !== 0) return yield* new CommandFailed({ output });
        return commandAnswer(args, output);
      }),
      unlessHeld: Effect.fn(function* (id) {
        if ((yield* SubscriptionRef.get(drivers)).get(id)?.kind !== "person") return;
        return yield* new PersonUsing({ device: (yield* roster.find(id)).name });
      }),
      takeOver: Effect.fn(function* (id) {
        const taken = yield* SubscriptionRef.modify(drivers, (now) => {
          const at = now.get(id);
          if (at?.kind !== "agents") return [[], now];
          return [[...at.commands], new Map(now).set(id, { kind: "person" } as const)];
        });
        yield* Effect.forEach(taken, (command) => Deferred.succeed(command.taken, undefined), {
          discard: true,
        });
      }),
      resume: (id) =>
        SubscriptionRef.update(drivers, (now) =>
          now.get(id)?.kind === "person" ? without(now, id) : now,
        ),
    });
  });
}
