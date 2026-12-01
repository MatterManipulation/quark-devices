// The one list of devices the window and agents see, composed from adb's
// stream, Devices' own emulators and Xcode's simulators. Pure, so it's tested
// without any of them.
import { createHash } from "node:crypto";
import type { AdbDevice } from "./android/adb.js";
import type { Simulator } from "./apple/simulators.js";
import type { Device } from "./service.js";

/** An emulator profile Devices made, and the emulator running it, if one is. */
export interface OwnEmulator {
  avd: string;
  name: string;
  running?: { serial: string; state: "starting" | "ready" | "stopping" };
}

export const emulatorId = (avd: string) => `avd:${avd}`;

/** agent-device's session for a device: one per device, from its id. */
export const sessionOf = (id: string) =>
  `devices-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;

const withDetail = (detail: string | undefined) => (detail ? { detail } : {});

export function composeDevices(input: {
  adb: readonly AdbDevice[];
  /** The names Android devices give themselves (their Device name setting), by serial. */
  names: ReadonlyMap<string, string>;
  /** Each Android device's version ("Android 16"), by serial. */
  versions: ReadonlyMap<string, string>;
  androidBooting: ReadonlySet<string>;
  emulators: readonly OwnEmulator[];
  simulators: readonly Simulator[];
  /** The emulators (by id) and simulators (by udid) a Start is under way for. */
  booting: ReadonlySet<string>;
  /** The simulators (by udid) a Stop is under way for; an emulator says so itself. */
  stopping: ReadonlySet<string>;
}): Device[] {
  const ours = new Set(
    input.emulators.flatMap((each) => (each.running ? [each.running.serial] : [])),
  );
  const list: Device[] = [];
  for (const each of input.adb) {
    if (ours.has(each.serial)) continue;
    // An emulator adb has offline is starting or stopping: Devices' own show that
    // from their records, and another program's shows once it's up.
    if (each.serial.startsWith("emulator-") && each.state === "offline") continue;
    // An emulator another program started (Android Studio's) shows, but isn't Devices' to start or stop.
    const kind = each.serial.startsWith("emulator-") ? "emulator" : "phone";
    const base = {
      id: each.serial,
      kind,
      // A phone that hasn't allowed this computer yet tells adb no model.
      name:
        input.names.get(each.serial) ??
        each.model ??
        (kind === "emulator" ? "Android emulator" : "Android phone"),
      ...withDetail(input.versions.get(each.serial)),
      startable: false,
      tablet: false,
    } as const;
    list.push(
      each.state === "ready"
        ? {
            ...base,
            state: "ready",
            screen: {
              platform: "android",
              serial: each.serial,
              ...(kind === "emulator" && input.androidBooting.has(each.serial)
                ? { booting: true as const }
                : {}),
            },
          }
        : { ...base, state: each.state },
    );
  }
  for (const each of input.emulators) {
    const base = {
      id: emulatorId(each.avd),
      kind: "emulator",
      name: each.name,
      ...withDetail(each.running && input.versions.get(each.running.serial)),
      startable: true,
      tablet: false,
    } as const;
    const running = each.running;
    const answering =
      running && input.adb.some((d) => d.serial === running.serial && d.state === "ready");
    list.push(
      running?.state === "ready" && answering
        ? { ...base, state: "ready", screen: { platform: "android", serial: running.serial } }
        : {
            ...base,
            // Asked to start, it's starting while Devices still gets the emulator.
            state: running
              ? running.state === "ready"
                ? "starting"
                : running.state
              : input.booting.has(base.id)
                ? "starting"
                : "off",
          },
    );
  }
  for (const sim of input.simulators) {
    const base = {
      id: sim.udid,
      kind: "simulator",
      name: sim.name,
      detail: sim.os,
      startable: true,
      tablet: sim.tablet,
    } as const;
    list.push(
      input.stopping.has(sim.udid)
        ? { ...base, state: "stopping" }
        : input.booting.has(sim.udid)
          ? { ...base, state: "starting" }
          : sim.booted
            ? { ...base, state: "ready", screen: { platform: "ios", udid: sim.udid } }
            : { ...base, state: "off" },
    );
  }
  return list;
}

/** One line per device, which is all an agent reads of the list: no key repeats. */
export const deviceLines = (
  devices: readonly Pick<Device, "id" | "kind" | "name" | "detail" | "state">[],
): string =>
  devices
    .map(
      ({ id, kind, name, detail, state }) =>
        `${kind} ${id} ${name}${detail ? ` (${detail})` : ""}: ${state}`,
    )
    .join("\n") || "No devices.";
