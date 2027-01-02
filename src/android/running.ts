// The emulators Devices runs. Each is a program in a scope of its own, on a
// console port Devices picked, and it owns its boot: it counts as ready once
// Android has finished starting, and one that doesn't get there is ended.
import { randomUUID } from "node:crypto";
import type { MatterFailure } from "@matter/sdk";
import { type Command, Processes } from "@matter/sdk/backend";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type AdbUnavailable, EmulatorDidntStart, NoPort } from "../errors.js";
import { reported } from "../programs.js";
import { loopbackPortTaken } from "../toolchain/checks.js";
import { Toolchain } from "../toolchain/toolchain.js";
import { bootWaitArgs, emulatorArgs, freePort, serialOf } from "./emulators.js";
import { Adb } from "./link.js";

/** How long an emulator may take to boot before its start counts as failed. */
const BOOT = "5 minutes";
/** How long Android gets to write what it holds to its disk before a Stop. */
const WRITE_OUT = "10 seconds";
/** How long one asked to quit gets before Matter ends it. */
const QUIT = "15 seconds";

export interface RunningEmulator {
  readonly port: number;
  readonly phase: "starting" | "ready" | "stopping";
}
/** How a boot ends when it doesn't succeed: the emulator's own failure, or adb's. */
type BootFailure = EmulatorDidntStart | AdbUnavailable | MatterFailure;
interface Held extends RunningEmulator {
  readonly scope: Scope.Closeable;
  readonly booted: Deferred.Deferred<void, BootFailure>;
  readonly exited: Effect.Effect<unknown>;
}

export class Emulators extends Context.Service<
  Emulators,
  {
    /** Those running, by their profile's name. */
    readonly running: Effect.Effect<ReadonlyMap<string, RunningEmulator>>;
    /** Those running now, then each change. */
    readonly changes: Stream.Stream<ReadonlyMap<string, RunningEmulator>>;
    /** Starts profile `avd`'s emulator unless it runs, and waits until it has booted. */
    readonly start: (avd: string) => Effect.Effect<void, NoPort | BootFailure>;
    /** Has Android write out what it holds, asks the emulator to quit, then ends
     * it. The roster runs one at a time for an emulator, to its end. */
    readonly stop: (avd: string) => Effect.Effect<void>;
  }
>()("@matter/devices/Emulators") {
  static readonly layer = Layer.effect(Emulators, make());
}

function make() {
  return Effect.gen(function* () {
    const toolchain = yield* Toolchain;
    const adb = yield* Adb;
    const processes = yield* Processes;
    const owner = yield* Scope.Scope;
    const held = yield* SubscriptionRef.make<ReadonlyMap<string, Held>>(new Map());
    // One start reserves its port and puts its emulator in the list at a time.
    const turn = yield* Semaphore.make(1);

    /** Lets go of `emulator` unless another took its place, and ends it. */
    const leave = (avd: string, emulator: Held) =>
      SubscriptionRef.update(held, (now) => {
        if (now.get(avd)?.scope !== emulator.scope) return now;
        const next = new Map(now);
        next.delete(avd);
        return next;
      }).pipe(Effect.andThen(Scope.close(emulator.scope, Exit.void)));
    /** Moves `emulator` on, never back: one a Stop reached stays stopping
     * though its boot finishes meanwhile. */
    const phase = (avd: string, emulator: Held, next: "ready" | "stopping") =>
      SubscriptionRef.update(held, (now) => {
        const at = now.get(avd);
        return at?.scope === emulator.scope && (next === "stopping" || at.phase === "starting")
          ? new Map(now).set(avd, { ...emulator, phase: next })
          : now;
      });

    /** A console port for a new emulator: ports another program holds are
     * skipped in this search only, since it may let go. */
    const reservePort = Effect.gen(function* () {
      const skipped = new Set([...(yield* SubscriptionRef.get(held)).values()].map((e) => e.port));
      for (;;) {
        const port = freePort(skipped);
        if (port === undefined) return yield* new NoPort();
        skipped.add(port);
        const taken = yield* loopbackPortTaken(port).pipe(
          Effect.flatMap((taken) => (taken ? Effect.succeed(true) : loopbackPortTaken(port + 1))),
          Effect.orElseSucceed(() => true),
        );
        if (!taken) return port;
      }
    });

    /** The device itself says when Android has booted and its storage takes files. */
    const boot = (port: number) =>
      adb.run(bootWaitArgs(serialOf(port), `.devices-ready-${randomUUID()}`)).pipe(
        Effect.flatMap((ran) => (ran.code === 0 ? Effect.void : new EmulatorDidntStart())),
        Effect.timeoutOrElse({ duration: BOOT, orElse: () => new EmulatorDidntStart() }),
      );
    /** An emulator's life once started: it boots, runs until it ends, and is
     * then let go. One that doesn't boot is ended. */
    const life = (avd: string, emulator: Held) =>
      Effect.gen(function* () {
        // None: the emulator ended before it had booted.
        const booted = yield* Effect.raceFirst(
          Effect.exit(boot(emulator.port)),
          Effect.as(emulator.exited, undefined),
        );
        if (booted && Exit.isSuccess(booted)) {
          yield* phase(avd, emulator, "ready");
          yield* Deferred.succeed(emulator.booted, undefined);
          yield* emulator.exited;
        }
        // Its Start hears why, however letting it go went: what the boot
        // failed with, a defect included. A cleanup that breaks still breaks this.
        yield* leave(avd, emulator).pipe(
          Effect.ensuring(
            booted && Exit.isFailure(booted)
              ? Deferred.failCause(emulator.booted, booted.cause)
              : Deferred.fail(emulator.booted, new EmulatorDidntStart()),
          ),
        );
      });
    /** Quitting ends the machine at once: a file saved seconds before is empty
     * at the next start, unless Android wrote it out first. */
    const writeOut = (emulator: Held) =>
      adb
        .run(["-s", serialOf(emulator.port), "shell", "sync"])
        .pipe(Effect.raceFirst(emulator.exited), Effect.timeout(WRITE_OUT), Effect.ignore);
    /** Asks it to quit and gives it time, then ends it. */
    const quit = (avd: string, emulator: Held) =>
      adb
        .run(["-s", serialOf(emulator.port), "emu", "kill"])
        .pipe(
          Effect.andThen(emulator.exited),
          Effect.timeoutOrElse({ duration: QUIT, orElse: () => Effect.void }),
          Effect.ignore,
          Effect.andThen(leave(avd, emulator)),
        );
    const said = (command: Command) =>
      Effect.all(
        [
          Stream.runDrain(command.stdout),
          command.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach((text) => Effect.logInfo("emulator", text.slice(0, 500))),
          ),
        ],
        { concurrency: 2, discard: true },
      ).pipe(Effect.ignore);

    const begin = (avd: string) =>
      Effect.gen(function* () {
        const running = (yield* SubscriptionRef.get(held)).get(avd);
        if (running) return running;
        const port = yield* reservePort;
        const scope = yield* Scope.fork(owner);
        const command = yield* processes
          .command(toolchain.paths.emulator, emulatorArgs(avd, port), { env: toolchain.env })
          .pipe(
            Scope.provide(scope),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
        const emulator: Held = {
          port,
          phase: "starting",
          scope,
          booted: yield* Deferred.make<void, BootFailure>(),
          exited: Effect.exit(command.exited),
        };
        yield* SubscriptionRef.update(held, (now) => new Map(now).set(avd, emulator));
        yield* Effect.forkIn(said(command), scope);
        yield* Effect.forkIn(
          life(avd, emulator).pipe(reported("Devices couldn't let an emulator go")),
          owner,
        );
        return emulator;
      }).pipe(Effect.uninterruptible, turn.withPermit);

    const shown = (now: ReadonlyMap<string, Held>): ReadonlyMap<string, RunningEmulator> =>
      new Map([...now].map(([avd, { port, phase }]) => [avd, { port, phase }]));
    return Emulators.of({
      running: SubscriptionRef.get(held).pipe(Effect.map(shown)),
      changes: SubscriptionRef.changes(held).pipe(Stream.map(shown)),
      start: (avd) => Effect.flatMap(begin(avd), (emulator) => Deferred.await(emulator.booted)),
      stop: Effect.fn(function* (avd) {
        const emulator = (yield* SubscriptionRef.get(held)).get(avd);
        if (!emulator) return;
        yield* phase(avd, emulator, "stopping");
        if (emulator.phase === "ready") yield* writeOut(emulator);
        yield* quit(avd, emulator);
      }),
    });
  });
}
