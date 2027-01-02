import { Call, defineQuark, Gluons, implement, Quark, State } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { devices as contract } from "../public/devices.js";
import { AgentDevice } from "./agent.js";
import { Adb } from "./android/link.js";
import { Simulators } from "./apple/simulators.js";
import { describeCalls } from "./describing.js";
import * as Actions from "./device-actions.js";
import { deviceLines } from "./devices.js";
import { CommandFailed, DeviceActionFailed, InvalidInput, StartStopped } from "./errors.js";
import { Files } from "./files.js";
import { DeviceGluon, deviceHolders } from "./gluons.js";
import { Hub } from "./hub.js";
import { KIND_TITLES } from "./kind-titles.js";
import { Logs } from "./logs.js";
import { outside, owners } from "./owners.js";
import { Pages } from "./page.js";
import { run } from "./programs.js";
import { published } from "./published.js";
import { Roster, whileReady } from "./roster.js";
import { type BackendAction, devicesService as Devices } from "./service.js";
import { Shots } from "./shots.js";
import { resized } from "./size.js";
import { Toolchain } from "./toolchain/toolchain.js";

/** What the person does in the window and then takes back shows nothing: a
 * license they declined, a download they cancelled, a Start they stopped. An
 * agent's call still fails with it, and a Start an agent stopped says so. */
const quietly = <A, E extends { readonly _tag: string }, R>(work: Effect.Effect<A, E, R>) =>
  work.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (error) =>
        error._tag === "DECLINED" ||
        error._tag === "DOWNLOAD_CANCELLED" ||
        (error instanceof StartStopped && error.by === "person"),
      () => Effect.void,
    ),
  );

const serve = Effect.gen(function* () {
  const toolchain = yield* Toolchain;
  const adb = yield* Adb;
  const simulators = yield* Simulators;
  const roster = yield* Roster;
  const hub = yield* Hub;
  const agent = yield* AgentDevice;
  const logs = yield* Logs;
  const shots = yield* Shots;
  const files = yield* Files;
  const pages = yield* Pages;
  const { state, guidance } = yield* published;
  const sizes = yield* State.stored(Devices.sizes, { file: "sizes.json", initial: {} });

  yield* Quark.background(
    roster.changes.pipe(
      Stream.mapEffect(() => roster.snapshot),
      Stream.changesWith((before, after) => JSON.stringify(before) === JSON.stringify(after)),
      Stream.runForEach(() => Gluons.changed("device")),
    ),
  );

  /** The window's guidance buttons. Getting a part runs on in the quark, its
   * progress and any failure on its guidance line, so its button's call
   * answers once it has begun. */
  const act = Effect.fn(function* (action: BackendAction) {
    switch (action) {
      case "get-tools":
        return yield* (yield* toolchain.get("tools")).begin;
      case "get-emulator":
        return yield* (yield* toolchain.get("emulator")).begin;
      case "get-ios":
        return yield* simulators.ios.begin;
      case "cancel-download":
        return yield* toolchain.cancel;
      case "check-xcode":
        return yield* simulators.refresh;
      case "check-adb":
        return yield* roster.refresh;
      case "open-xcode":
        return yield* simulators.openXcode;
      case "open-windows-features":
        return yield* Effect.asVoid(run("optionalfeatures.exe", []));
      case "reconnect-adb":
        return yield* adb.connect;
    }
  });

  // At the start, only what Setup's one need takes beyond toolchain.json: Xcode,
  // on a Mac, and the system's `adb version` where Google makes no tools (the
  // Toolchain asks it as it is built). adb is linked, and an emulator's
  // acceleration checked, at the first window (`open`) or agent's `list`.
  yield* Quark.background(
    simulators.refresh.pipe(
      Effect.catch((error) => Effect.logWarning("Devices couldn't read Xcode", error)),
    ),
  );
  return [
    implement(contract.v1, {
      list: () =>
        Effect.map(state.get, (now) =>
          now.devices.map(({ id, name, kind, state }) => ({ id, name, kind, state })),
        ),
    }),
    implement(DeviceGluon, deviceHolders(roster.snapshot)),
    implement(
      Devices,
      {
        state,
        toolchain: toolchain.record,
        sizes,

        list: Effect.fn(function* () {
          yield* roster.refresh;
          yield* adb.firstListed;
          const shown = yield* guidance;
          if (shown.kind === "unsupported") return `${shown.title}. ${shown.line}`;
          const { devices, complete } = yield* roster.snapshot;
          const { phones } = shown;
          const lines = [
            ...(complete || devices.length > 0 ? [deviceLines(devices)] : []),
            ...(complete ? [] : ["Not every device is listed yet: list again."]),
            // Why there are no phones.
            ...("line" in phones ? [`${KIND_TITLES.phone}: ${phones.line}`] : []),
          ].join("\n");
          // Said with the list, the first thing an agent reads, so it hears this
          // before building an app it can't yet put on a device.
          if (!(yield* Quark.allowed("use")))
            return `${lines}\n“Use your devices” is off, so nothing above can be used yet: only the person turns it on, on Matter's card when you first use one (unless they kept it off) or in Settings → Allowed actions.`;
          // The adb an agent may use beside Devices, on the link they share:
          // another's client, of another protocol, would replace its server.
          const { adb: program } = yield* toolchain.facts;
          return program !== undefined && (yield* adb.facts).link.state === "connected"
            ? `${lines}\nadb: ${program}`
            : lines;
        }),
        start: ({ id }) =>
          Effect.andThen(
            agent.unlessHeld(id),
            Effect.map(roster.start(id), (device) => ({ ready: device.name })),
          ),
        stop: Effect.fn(function* ({ id }) {
          yield* agent.unlessHeld(id);
          const device = yield* roster.find(id);
          yield* roster.stop(id, "agent");
          return `Stopped ${device.name}.`;
        }),
        use: ({ id, args }) => whileReady(roster, id, agent.use(id, args)),
        screenshot: Effect.fn(function* ({ id }) {
          const { scale = 1, ...picture } = yield* whileReady(roster, id, shots.forAgent(id));
          yield* Call.attach(picture);
          return scale === 1
            ? "The screen:"
            : `The screen, at ${scale} of its size: divide a point by that to press it.`;
        }),
        logs: (input) => whileReady(roster, input.id, logs.read(input)),
        page: ({ id, app, seconds = 3, args }) => {
          // One that failed did something all the same: the page is read after it too.
          const act =
            args &&
            Effect.catchIf(
              agent.use(id, args),
              (error) => error instanceof CommandFailed,
              ({ output }) => Effect.succeed(output),
            );
          return whileReady(roster, id, agent.during(id, pages.read(id, app, seconds, act)));
        },
        copy: ({ id, path }) => whileReady(roster, id, files.copy(id, path)),

        open: Effect.fn(function* () {
          // The screens don't wait on the lists: one that can't be read leaves them working.
          const [viewed, listed] = yield* Effect.all(
            [Effect.exit(hub.open), Effect.exit(roster.refresh)],
            { concurrency: 2 },
          );
          yield* viewed;
          yield* listed;
        }),
        discover: () => roster.refresh,
        power: ({ id, on }) => (on ? quietly(roster.start(id)) : roster.stop(id, "person")),
        act: ({ action }) => quietly(act(action)),
        pair: ({ address, code }) => adb.pair(address, code),
        connect: ({ address }) => adb.reach(address),
        install: ({ id, path }) => whileReady(roster, id, files.install(id, path)),
        copyFile: ({ id, path }) => whileReady(roster, id, files.copy(id, path)),
        openLink: ({ id, url }) =>
          whileReady(
            roster,
            id,
            Effect.gen(function* () {
              const link = Actions.parseLink(url.trim());
              if (!link)
                return yield* new InvalidInput({
                  description: "That isn't a link like https://example.com or myapp://home.",
                });
              const screen = yield* roster.screenOf(id);
              // A link to this computer's localhost reaches it from an Android device too.
              const reverse = Actions.reverseCommand(screen, link);
              if (reverse)
                yield* roster.onDevice(reverse, "The phone couldn't reach this computer");
              yield* roster.onDevice(
                Actions.openLinkCommand(screen, link),
                "The device didn't open the link",
              );
            }),
          ),
        takeOver: ({ id }) => agent.takeOver(id),
        resume: ({ id }) => agent.resume(id),
        resize: Effect.fn(function* ({ id, size }) {
          const device = yield* roster.find(id);
          yield* Effect.flatMap(sizes.get, (now) => sizes.set(resized(now, id, size)));
          return size === null
            ? `Fit ${device.name} to the window.`
            : `Resized ${device.name} to ${size} pixels on its long side.`;
        }),
        devMenu: ({ id }) =>
          whileReady(
            roster,
            id,
            Effect.gen(function* () {
              const screen = yield* roster.screenOf(id);
              yield* roster.onDevice(
                Actions.devMenuCommand(screen),
                "The device didn't open its menu",
              );
            }),
          ),
        appearance: ({ id }) =>
          whileReady(
            roster,
            id,
            Effect.gen(function* () {
              const screen = yield* roster.screenOf(id);
              const said = yield* roster.onDevice(
                Actions.readAppearanceCommand(screen),
                "The device didn't say whether it's light or dark",
              );
              const appearance = Actions.parseAppearance(screen, said);
              if (!appearance)
                return yield* new DeviceActionFailed({
                  description: "The device didn't say whether it's light or dark",
                  said: said.slice(0, 2000),
                });
              return { appearance };
            }),
          ),
        setAppearance: ({ id, appearance }) =>
          whileReady(
            roster,
            id,
            Effect.gen(function* () {
              const screen = yield* roster.screenOf(id);
              yield* roster.onDevice(
                Actions.setAppearanceCommand(screen, appearance),
                "The device didn't change its appearance",
              );
            }),
          ),
        takeScreenshot: ({ id }) => whileReady(roster, id, shots.take(id)),
        glance: ({ id, ...of }) => shots.glance(id, of),
        saveScreenshot: ({ from, to }) => shots.save(from, to),
        // Open while a window reads it: the follow's lines live in the scope
        // Matter gives it, and its work reads the log into them.
        logFollow: Effect.fn(function* ({ id, app }) {
          const follow = yield* logs.open(id, app);
          const state = yield* State.memory(Devices.logFollow, { follow: follow.id, seq: 0 });
          return {
            state,
            work: whileReady(
              roster,
              id,
              logs.feed(follow, (now) => state.set(now)),
            ),
          };
        }),
        logLines: ({ follow, after }) => logs.lines(follow, after),
      },
      { describe: describeCalls(roster) },
    ),
  ];
});

export default defineQuark({
  services: [Devices, contract.v1, DeviceGluon],
  // What reaches past Devices' own programs: tests stand in for it.
  provide: outside,
  // The owners live for the run: they are built in its scope, then served.
  start: Effect.flatMap(Layer.build(owners), (built) => Effect.provideContext(serve, built)),
});
