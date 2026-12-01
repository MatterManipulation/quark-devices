// adb on its standard port, which Devices shares with the person's other
// Android tools (Android Studio, Expo, Gradle). It joins a server that answers
// there, or starts its own when none does, and reads its stream of devices. A
// server another program runs is never stopped, and no client command runs
// against one of another protocol: adb's client would replace it.
import { connect as connectTo } from "node:net";
import type { MatterFailure } from "@matter/sdk";
import { type Command, Poller, Processes } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import {
  AdbUnavailable,
  ConnectFailed,
  DeviceActionFailed,
  InvalidInput,
  PairingRefused,
} from "../errors.js";
import { keep } from "../kept.js";
import { type Ran, run } from "../programs.js";
import { ADB_DEFAULT_PORT } from "../toolchain/checks.js";
import type { AdbLink } from "../toolchain/guidance.js";
import { Toolchain } from "../toolchain/toolchain.js";
import { type AdbDevice, parseAddress, parseDeviceLines, takeFrames } from "./adb.js";

/** The adb protocol of the pinned platform-tools (`host:version` answers 0x29). */
export const ADB_PROTOCOL = 41;
/** How long Devices' own server has to answer once started, and how often it's asked. */
const SERVER_START = "15 seconds";
const SERVER_ASK = "100 millis";
/** How much of the end of what its server printed Devices' Log says when it didn't answer. */
const SERVER_SAID = 500;
/** Another program restarting its adb ends the link: Devices joins again once, after this. */
const REJOIN_AFTER = "1 second";
/** How long an agent's list waits on a link just made for its first devices. */
const FIRST_DEVICES = "3 seconds";
const CONNECT_WAIT = "10 seconds";
/** One shared boot-property check for pending emulators, paused off screen. */
export const ANDROID_BOOT_GAP = "10 seconds";

/** What a server's `host:version` answer says: OKAY, four hex digits of
 * length, then its protocol in hex; anything else is no answer. */
export function parseProtocol(said: string): number | undefined {
  const found = /^OKAY[0-9a-fA-F]{4}([0-9a-fA-F]{4})/.exec(said);
  return found?.[1] ? Number.parseInt(found[1], 16) : undefined;
}

/** The adb server on the standard port, as its socket answers. */
export class AdbPort extends Context.Service<
  AdbPort,
  {
    /** Its protocol, or none when nothing answers there. */
    readonly protocol: Effect.Effect<number | undefined>;
  }
>()("@matter/devices/AdbPort") {
  static readonly layer = Layer.succeed(AdbPort, {
    protocol: Effect.callback<number | undefined>((resume) => {
      const socket = connectTo(ADB_DEFAULT_PORT, "127.0.0.1");
      let said = "";
      const done = (value: number | undefined) => resume(Effect.succeed(value));
      socket.on("error", () => done(undefined));
      socket.on("end", () => done(parseProtocol(said)));
      socket.on("connect", () => socket.write("000chost:version"));
      socket.on("data", (chunk) => {
        said += chunk.toString("latin1");
        if (said.length >= 12) done(parseProtocol(said));
      });
      return Effect.sync(() => socket.destroy());
    }).pipe(
      Effect.timeoutOrElse({ duration: "3 seconds", orElse: () => Effect.succeed(undefined) }),
    ),
  });
}

class AdbIncompatible extends Schema.TaggedError<AdbIncompatible>()("AdbIncompatible", {
  version: Schema.Int,
}) {}

export interface AdbFacts {
  readonly link: AdbLink;
  /** A connection or its first list is pending, including the one queued reconnect. */
  readonly discovering: boolean;
  readonly devices: readonly AdbDevice[];
  /** Each device's own name (AVD or Settings), by serial. */
  readonly names: ReadonlyMap<string, string>;
  /** Each one's Android version ("Android 16"), by serial. */
  readonly versions: ReadonlyMap<string, string>;
  /** Ready adb transports whose Android has not yet reported boot complete. */
  readonly booting: ReadonlySet<string>;
}
type Seen = Omit<AdbFacts, "link" | "booting" | "discovering"> & {
  readonly listed: boolean;
  /** The arriving record binds an answer to that connection, even if its
   * serial disconnects and returns while the read is in flight. */
  readonly connections: ReadonlyMap<string, AdbDevice>;
  readonly pending: ReadonlyMap<string, AdbDevice>;
};
type Frames = ReturnType<typeof takeFrames>;

export class Adb extends Context.Service<
  Adb,
  {
    readonly facts: Effect.Effect<AdbFacts>;
    /** The facts now, then each change. */
    readonly changes: Stream.Stream<AdbFacts>;
    /** Links to adb once its tools are in place, unless it is linked; how that
     * went is in the facts. */
    readonly connect: Effect.Effect<void>;
    /** Waits, while adb is linked, for what that link first lists: anything, on
     * a server that ran already; a device, on one Devices started, which may
     * not have found its devices yet. Three seconds from the link at most, or
     * until it ends. */
    readonly firstListed: Effect.Effect<void>;
    /** Succeeds while adb is linked, linking it first if it can. */
    readonly linked: Effect.Effect<void, AdbUnavailable>;
    /** Runs an adb client command on the linked server, to its end. */
    readonly run: (args: readonly string[]) => Effect.Effect<Ran, AdbUnavailable | MatterFailure>;
    /** Starts one whose output is read as it runs. */
    readonly command: (
      args: readonly string[],
    ) => Effect.Effect<Command, AdbUnavailable | MatterFailure, Scope.Scope>;
    /** Pairs with a phone over Wi-Fi, by the address and code it shows. */
    readonly pair: (
      address: string,
      code: string,
    ) => Effect.Effect<void, InvalidInput | AdbUnavailable | PairingRefused | MatterFailure>;
    /** Connects to a paired phone's Wireless debugging address. */
    readonly reach: (
      address: string,
    ) => Effect.Effect<void, InvalidInput | AdbUnavailable | ConnectFailed | MatterFailure>;
  }
>()("@matter/devices/Adb") {
  static readonly layer = Layer.effect(Adb, make());
}

const LINKS: Record<"idle" | "starting" | "ended", AdbLink> = {
  idle: { state: "off" },
  starting: { state: "off" },
  // Devices joins again by itself: nothing is asked of the person unless that fails.
  ended: { state: "off" },
};

function make() {
  return Effect.gen(function* () {
    const toolchain = yield* Toolchain;
    const port = yield* AdbPort;
    const processes = yield* Processes;
    /** The adb that runs, once it's in place: Google's, or the system's. */
    const toolProgram = Effect.flatMap(toolchain.facts, (facts) =>
      facts.tools.state === "ready" && facts.adb !== undefined
        ? Effect.succeed(facts.adb)
        : Effect.fail(new AdbUnavailable()),
    );
    const options = { env: toolchain.env };
    // adb's server aborts on this address ("listening on specified hostname
    // currently unsupported"), Google's 33 and 37 as the system's 34: it listens
    // where ADB_SERVER_SOCKET says. Without ADB_MDNS=0 it also listens for mDNS
    // on every network.
    const { ANDROID_ADB_SERVER_ADDRESS: _address, ...serverEnv } = toolchain.env;
    const serverOptions = { env: { ...serverEnv, ADB_MDNS: "0" } };
    const client = (args: readonly string[]) => [
      "-H",
      "127.0.0.1",
      "-P",
      String(ADB_DEFAULT_PORT),
      ...args,
    ];
    const seen = yield* SubscriptionRef.make<Seen>({
      listed: false,
      devices: [],
      names: new Map(),
      versions: new Map(),
      connections: new Map(),
      pending: new Map(),
    });

    yield* Poller.every(
      ANDROID_BOOT_GAP,
      Effect.gen(function* () {
        const { pending } = yield* SubscriptionRef.get(seen);
        if (pending.size === 0) return;
        const program = yield* toolProgram;
        yield* Effect.forEach(
          [...pending],
          ([serial, connection]) =>
            Effect.gen(function* () {
              const failure = () =>
                new DeviceActionFailed({ description: "The device didn't report its boot state" });
              const said = yield* run(
                program,
                client(["-s", serial, "shell", "getprop sys.boot_completed"]),
                options,
              ).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: failure }));
              if (said.code !== 0) return yield* failure();
              if (said.stdout.trim() !== "1") return;
              yield* SubscriptionRef.update(seen, (now) => {
                if (now.pending.get(serial) !== connection) return now;
                const pending = new Map(now.pending);
                pending.delete(serial);
                return { ...now, pending };
              });
            }),
          { concurrency: 2, discard: true },
        );
      }).pipe(Effect.provideService(Processes, processes)),
    ).pipe(Effect.asVoid);

    /** An emulator's AVD name comes from its boot property, a phone's name
     * from Settings. Either may be missing; then adb's model shows. */
    const readName = (program: string, connection: AdbDevice) =>
      Effect.gen(function* () {
        const { serial } = connection;
        const read = (command: string) =>
          run(program, client(["-s", serial, "shell", command]), options).pipe(
            Effect.map((ran) => (ran.code === 0 ? ran.stdout.trim() : "")),
          );
        const [name, release] = yield* Effect.all(
          [
            read(
              serial.startsWith("emulator-")
                ? "getprop ro.boot.qemu.avd_name"
                : "settings get global device_name",
            ),
            read("getprop ro.build.version.release"),
          ],
          { concurrency: 2 },
        );
        yield* SubscriptionRef.update(seen, (now) =>
          now.connections.get(serial) !== connection
            ? now
            : {
                ...now,
                names: name && name !== "null" ? new Map(now.names).set(serial, name) : now.names,
                versions: release
                  ? new Map(now.versions).set(serial, `Android ${release}`)
                  : now.versions,
              },
        );
      }).pipe(Effect.catch((error) => Effect.logWarning("A device didn't say its name", error)));
    const listed = (program: string, devices: readonly AdbDevice[]) =>
      Effect.gen(function* () {
        const before = yield* SubscriptionRef.getAndUpdate(seen, (now) => {
          const ready = new Set(
            devices.filter((each) => each.state === "ready").map((each) => each.serial),
          );
          const known = new Set(
            now.devices.filter((each) => each.state === "ready").map((each) => each.serial),
          );
          const connections = new Map(
            devices
              .filter((each) => each.state === "ready")
              .map((each) => [each.serial, now.connections.get(each.serial) ?? each] as const),
          );
          const pending = new Map([...now.pending].filter(([serial]) => ready.has(serial)));
          for (const each of devices)
            if (
              each.state === "ready" &&
              each.serial.startsWith("emulator-") &&
              !known.has(each.serial)
            )
              pending.set(each.serial, each);
          return {
            ...now,
            listed: true,
            devices,
            pending,
            connections,
            names: new Map([...now.names].filter(([serial]) => ready.has(serial))),
            versions: new Map([...now.versions].filter(([serial]) => ready.has(serial))),
          };
        });
        const known = new Set(
          before.devices.filter((each) => each.state === "ready").map((each) => each.serial),
        );
        yield* Effect.forEach(
          devices.filter((each) => each.state === "ready" && !known.has(each.serial)),
          (each) => Effect.forkScoped(readName(program, each)),
          { discard: true },
        );
      });

    /** Devices' own server, started because none answered, answering now: its
     * protocol, or none when it ended or never answered in time. A client
     * command run before a server listens would start one of its own, outside
     * Matter's hold. This asks a local socket of a program just started, not
     * an upstream: the wait is bounded and ends with the program. */
    const ownServer = Effect.fn(function* (program: string) {
      const server = yield* processes.command(
        program,
        ["-P", String(ADB_DEFAULT_PORT), "nodaemon", "server"],
        serverOptions,
      );
      const said = yield* Ref.make("");
      yield* Effect.forkScoped(Effect.ignore(Stream.runDrain(server.stdout)));
      const reading = yield* Effect.forkScoped(
        server.stderr.pipe(
          Stream.runForEach((bytes) =>
            Ref.update(said, (now) =>
              `${now}${Buffer.from(bytes).toString("utf8")}`.slice(-SERVER_SAID),
            ),
          ),
          Effect.ignore,
        ),
      );
      const answering: Effect.Effect<number> = Effect.flatMap(port.protocol, (protocol) =>
        protocol === undefined
          ? Effect.andThen(Effect.sleep(SERVER_ASK), answering)
          : Effect.succeed(protocol),
      );
      const protocol = yield* answering.pipe(
        // Should another program have taken the port, this one can't listen and exits.
        Effect.raceFirst(Effect.andThen(Effect.exit(server.exited), port.protocol)),
        Effect.timeoutOrElse({ duration: SERVER_START, orElse: () => Effect.succeed(undefined) }),
      );
      if (protocol === undefined) {
        // What it printed last may still be on its way when it has ended.
        yield* Fiber.await(reading).pipe(Effect.timeoutOption(SERVER_ASK));
        yield* Effect.logWarning(
          `adb's server didn't answer: ${(yield* Ref.get(said)).trim() || "it said nothing"}`,
        );
      }
      return { protocol, exited: Effect.exit(server.exited) };
    });

    const link = Effect.gen(function* () {
      const program = yield* toolProgram;
      const found = yield* port.protocol;
      const own = found === undefined ? yield* ownServer(program) : undefined;
      const protocol = found ?? own?.protocol;
      if (protocol === undefined) return yield* new AdbUnavailable();
      if (protocol !== ADB_PROTOCOL) return yield* new AdbIncompatible({ version: protocol });
      const tracker = yield* processes.command(program, client(["track-devices", "-l"]), options);
      yield* Effect.addFinalizer(() =>
        SubscriptionRef.set(seen, {
          listed: false,
          devices: [],
          names: new Map(),
          versions: new Map(),
          connections: new Map(),
          pending: new Map(),
        }),
      );
      yield* Effect.forkScoped(Stream.runDrain(tracker.stderr).pipe(Effect.ignore));
      const lost = yield* Deferred.make<void>();
      const first = yield* Deferred.make<void>();
      const answered = Deferred.succeed(first, undefined);
      yield* Effect.addFinalizer(() => answered);
      yield* Effect.forkScoped(Effect.andThen(Effect.sleep(FIRST_DEVICES), answered));
      yield* tracker.stdout.pipe(
        Stream.map((bytes) => Buffer.from(bytes).toString("latin1")),
        Stream.mapAccum(
          () => "",
          (buffer: string, chunk: string): readonly [string, readonly Frames[]] => {
            const taken = takeFrames(buffer + chunk);
            return ["lost" in taken ? "" : taken.rest, [taken]];
          },
        ),
        Stream.runForEach((taken) => {
          // A stream that lost its place ends the link.
          if ("lost" in taken) return Deferred.succeed(lost, undefined);
          const frame = taken.frames.at(-1);
          if (frame === undefined) return Effect.void;
          const devices = parseDeviceLines(frame);
          const told = listed(program, devices);
          return own === undefined || devices.length > 0 ? Effect.andThen(told, answered) : told;
        }),
        Effect.ignore,
        Effect.forkScoped,
      );
      return {
        first: Deferred.await(first),
        ended: Effect.raceAll([
          Deferred.await(lost),
          Effect.exit(tracker.exited),
          ...(own ? [own.exited] : []),
        ]),
      };
    });

    const kept = yield* keep({ acquire: link, ended: ({ ended }) => ended });
    const rejoining = yield* SubscriptionRef.make(false);
    const toolsReady = Effect.map(toolchain.facts, (facts) => facts.tools.state === "ready");
    const connect = Effect.gen(function* () {
      if (yield* toolsReady)
        yield* kept.get.pipe(Effect.catch((error) => Effect.logWarning("adb didn't link", error)));
    });
    /** The adb that runs, once linked. */
    const linkedProgram = Effect.gen(function* () {
      const program = yield* toolProgram;
      yield* Effect.mapError(kept.get, () => new AdbUnavailable());
      return program;
    });

    // It links once its tools come into place after a download. Tools already
    // there at the start wait for the first window or agent's list (`connect`).
    yield* toolchain.changes.pipe(
      Stream.map((facts) => facts.tools.state === "ready"),
      Stream.changes,
      Stream.drop(1),
      Stream.filter((ready) => ready),
      Stream.runForEach(() => connect),
      Effect.forkScoped,
    );
    // A link that ends says so while it lets go and again once it has: one rejoin.
    yield* kept.changes.pipe(
      Stream.map((status) => status.state),
      Stream.changes,
      Stream.filter((state) => state === "ended"),
      Stream.runForEach(() =>
        SubscriptionRef.set(rejoining, true).pipe(
          Effect.andThen(Effect.sleep(REJOIN_AFTER)),
          Effect.andThen(connect),
          Effect.ensuring(SubscriptionRef.set(rejoining, false)),
        ),
      ),
      Effect.forkScoped,
    );

    const factsOf = (
      status: Effect.Success<typeof kept.status>,
      { pending, listed, ...now }: Seen,
      rejoining: boolean,
    ): AdbFacts => ({
      ...now,
      booting: new Set(pending.keys()),
      discovering:
        rejoining ||
        status.state === "starting" ||
        status.state === "ended" ||
        (status.state === "running" && !listed),
      link:
        status.state === "running"
          ? { state: "connected" }
          : status.state === "failed"
            ? status.error._tag === "AdbIncompatible"
              ? { state: "incompatible" }
              : { state: "stopped" }
            : LINKS[status.state],
    });
    const address = (text: string, example: string) => {
      const at = parseAddress(text);
      return at
        ? Effect.succeed(`${at.host}:${at.port}`)
        : Effect.fail(new InvalidInput({ description: `That isn't an address like ${example}` }));
    };
    const runClient = (args: readonly string[]) =>
      Effect.flatMap(linkedProgram, (program) => run(program, client(args), options)).pipe(
        Effect.provideService(Processes, processes),
      );

    return Adb.of({
      facts: Effect.all([
        kept.status,
        SubscriptionRef.get(seen),
        SubscriptionRef.get(rejoining),
      ]).pipe(Effect.map(([status, seen, rejoining]) => factsOf(status, seen, rejoining))),
      changes: Stream.zipLatestAll(
        kept.changes,
        SubscriptionRef.changes(seen),
        SubscriptionRef.changes(rejoining),
      ).pipe(Stream.map(([status, seen, rejoining]) => factsOf(status, seen, rejoining))),
      connect,
      firstListed: Effect.flatMap(kept.status, (status) =>
        status.state === "running" ? status.value.first : Effect.void,
      ),
      linked: Effect.asVoid(linkedProgram),
      run: runClient,
      command: (args) =>
        Effect.flatMap(linkedProgram, (program) =>
          processes.command(program, client(args), options),
        ),
      pair: Effect.fn(function* (typed, code) {
        const at = yield* address(typed, "192.168.1.20:37123");
        if ((yield* runClient(["pair", at, code])).code !== 0) return yield* new PairingRefused();
      }),
      reach: Effect.fn(function* (typed) {
        const serial = yield* address(typed, "192.168.1.20:41237");
        // adb answers 0 whether or not it connected: its stream of devices says,
        // and what it printed is shown as it is when the device never comes.
        const ran = yield* runClient(["connect", serial]);
        const said = `${ran.stdout}${ran.stderr}`.trim().slice(0, 2000);
        yield* SubscriptionRef.changes(seen).pipe(
          Stream.filter((now) => now.devices.some((each) => each.serial === serial)),
          Stream.runHead,
          Effect.timeoutOrElse({
            duration: CONNECT_WAIT,
            orElse: () => new ConnectFailed(said ? { said } : {}),
          }),
        );
      }),
    });
  });
}
