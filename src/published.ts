// What the window reads, computed from what each owner knows whenever one of
// them changes; nothing here is kept beside its owner.
import { Quark, Setup, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AgentDevice } from "./agent.js";
import { Adb } from "./android/link.js";
import { Simulators } from "./apple/simulators.js";
import { Hub } from "./hub.js";
import { Roster } from "./roster.js";
import { type DevicesState, devicesService } from "./service.js";
import { type Facts, guidance, setupNeeds, usbHelp } from "./toolchain/guidance.js";
import { Computer } from "./toolchain/host.js";
import { Toolchain } from "./toolchain/toolchain.js";

/** The live state members, kept current for the run. */
export const published = Effect.gen(function* () {
  const host = yield* Computer;
  const toolchain = yield* Toolchain;
  const adb = yield* Adb;
  const simulators = yield* Simulators;
  const roster = yield* Roster;
  const hub = yield* Hub;
  const agent = yield* AgentDevice;

  const facts = Effect.gen(function* (): Effect.fn.Return<Facts> {
    const [tools, android, apple] = yield* Effect.all([
      toolchain.facts,
      adb.facts,
      simulators.facts,
    ]);
    return {
      host,
      tools: tools.tools,
      emulator: tools.emulator,
      accel: tools.accel,
      xcode: apple.xcode,
      ios: apple.ios,
      adb: android.link,
      adbPath: toolchain.offer.systemAdb ? tools.adb : undefined,
    };
  });
  const now = Effect.gen(function* (): Effect.fn.Return<DevicesState> {
    const driving = yield* agent.driving;
    return {
      hub: yield* hub.state,
      devices: yield* roster.devices,
      guidance: guidance(yield* facts),
      usbHelp: usbHelp(host.os) ?? null,
      drivers: driving,
    };
  });
  const state = yield* State.memory(devicesService.state, yield* now);

  const changes = Stream.mergeAll(
    [
      Stream.map(roster.changes, () => undefined),
      Stream.map(hub.changes, () => undefined),
      Stream.map(agent.changes, () => undefined),
    ],
    { concurrency: "unbounded" },
  );
  // A publisher that broke would leave the window reading the past: it fails the run instead.
  yield* Quark.background(changes.pipe(Stream.runForEach(() => Effect.flatMap(now, state.set))));
  // Said when it changes, not with every tick of a download.
  yield* Quark.background(
    changes.pipe(
      Stream.mapEffect(() => Effect.map(facts, setupNeeds)),
      Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      Stream.runForEach((needs) =>
        Setup.needs(needs).pipe(
          Effect.catch((error) => Effect.logWarning("Matter didn't take Devices' needs", error)),
        ),
      ),
    ),
  );
  return { state, guidance: Effect.map(facts, guidance) };
});
