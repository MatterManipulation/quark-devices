// What Devices' window shows beside its list. Pure, so it's tested.
import { KIND_TITLES } from "../src/kind-titles.js";
import type { Device, Guidance, Screen, Section } from "../src/service.js";

/** The guidance of a computer that runs some of it: one section per list section. */
export type Sections = Extract<Guidance, { kind: "sections" }>;

/** The list's sections, in the order the list and the stage show them. */
export const SECTIONS = [
  { kind: "phone", title: KIND_TITLES.phone, guide: "phones" },
  { kind: "emulator", title: KIND_TITLES.emulator, guide: "emulators" },
  { kind: "simulator", title: KIND_TITLES.simulator, guide: "simulators" },
] as const;

/** What the frame says while a device can't show its screen, in the person's words. */
export const WAITING: Record<Exclude<Device["state"], "ready" | "off">, string> = {
  starting: "Starting…",
  stopping: "Stopping…",
  unauthorized: "Unlock your phone and tap Allow",
  "no-permission": "This computer needs a USB rule first",
  offline: "Not answering. Plug it in again, or turn its Wireless debugging off and on.",
};

interface Listed {
  readonly id: string;
  readonly kind: (typeof SECTIONS)[number]["kind"];
  readonly tablet?: boolean;
  readonly state: string;
}

/** The devices the stage shows side by side, in the list's order (by section, a
 * section's phones before its tablets): every emulator and simulator that's on,
 * and the person's pick while it's off. A real phone only while the person has
 * picked it or it has a driver (`driven`: an agent works on it, or the person
 * took it from one): showing one streams its screen,
 * the person's own, where agents' pictures of Matter can see it, so being plugged
 * in isn't enough. A pick that's no longer listed is `gone`, which the
 * stage says rather than dropping it. */
export function onStage<D extends Listed>(
  devices: readonly D[],
  picked: string | undefined,
  driven: ReadonlySet<string>,
): { shown: D[]; gone: boolean } {
  const rank = (device: D) =>
    SECTIONS.findIndex((section) => section.kind === device.kind) * 2 + (device.tablet ? 1 : 0);
  const shows = (device: D) =>
    device.id === picked ||
    (device.kind === "phone" ? driven.has(device.id) : device.state !== "off");
  const shown = devices.filter(shows).sort((a, b) => rank(a) - rank(b));
  return { shown, gone: picked !== undefined && !devices.some((device) => device.id === picked) };
}

/** Expo Go's package on Android, where nothing says it runs React Native. */
const EXPO_GO_ANDROID = "host.exp.exponent";

/** Whether the app in front takes React Native's Reload and dev menu. A simulator
 * says so; on Android a debuggable app or Expo Go is the closest sign, and on a
 * debuggable app that isn't React Native the two do nothing. */
export function takesReload(
  platform: Screen["platform"],
  app: { id: string; isReactNative?: boolean; debuggable?: boolean } | null,
): boolean {
  if (!app) return false;
  return platform === "ios"
    ? app.isReactNative === true
    : app.debuggable === true || app.id === EXPO_GO_ANDROID;
}

type SectionState = Pick<Section, "state">;

/** Which side of the list shrinks to one line: one nobody has set up, with nothing
 * on, while the other side is in use. Someone who builds for one platform isn't
 * asked about the other, and someone with neither set up sees both to choose from. */
export function quietSides(
  sections: {
    readonly phones: SectionState;
    readonly emulators: SectionState;
    readonly simulators: SectionState;
  },
  devices: readonly Pick<Listed, "kind" | "state">[],
): { android: boolean; ios: boolean } {
  const inUse = (states: readonly SectionState[], kinds: readonly Listed["kind"][]) =>
    states.some(({ state }) => state === "ready" || state === "working") ||
    devices.some((device) => kinds.includes(device.kind) && device.state !== "off");
  const android = [sections.phones, sections.emulators];
  const ios = [sections.simulators];
  const usingAndroid = inUse(android, ["phone", "emulator"]);
  const usingIos = inUse(ios, ["simulator"]);
  const offersSetup = (states: readonly SectionState[]) =>
    states.some(({ state }) => state === "needs");
  return {
    android: usingIos && !usingAndroid && offersSetup(android),
    ios: usingAndroid && !usingIos && offersSetup(ios),
  };
}

/** What the welcome offers to start: the first emulator, unless Android is the
 * side nobody has set up, where that would mean a download nobody asked for. */
export function firstToStart<D extends Listed & { readonly startable: boolean }>(
  devices: readonly D[],
  androidQuiet: boolean,
): D | undefined {
  const kind = androidQuiet ? "simulator" : "emulator";
  return devices.find((device) => device.kind === kind && device.startable && !device.tablet);
}

/** Both Android sections await one tools download or tools failure. */
export function sharedTools(sections: Sections): boolean {
  const emulator = sections.emulators;
  return (
    (sections.phones.state === "working" && emulator.state === "working") ||
    (emulator.state === "needs" &&
      emulator.steps.some((step) => step.kind === "action" && step.action.id === "get-tools"))
  );
}
