// What each part of Devices needs before it works, in the person's words and
// with the button that gets them there. Pure: a set of facts in, the words out.
import type { SetupNeed } from "@matter/sdk";
import { KIND_TITLES } from "../kind-titles.js";
import type { Action, Guidance, Help, Section, Step } from "../service.js";
import type { Accel, WindowsVirtualization } from "./checks.js";
import { type Host, type Offer, type Os, offered } from "./host.js";
import { type Progress, size } from "./install.js";
import type { Archive } from "./pins.js";
import type { XcodeState } from "./xcode.js";

/** A download Devices runs and records: `failed` carries the failure's
 * message and guidance, as its CodedError has them. */
export type Install =
  /** `left`: the archives still to download, those already in place kept. */
  | { state: "missing"; left: readonly Archive[] }
  | { state: "installing"; left: readonly Archive[]; progress: Progress }
  | { state: "ready" }
  | { state: "failed"; message: string; guidance?: string };

/** Xcode's iOS download, which Xcode records itself once it's done. */
export type IosDownload =
  | { state: "idle" }
  | { state: "running" }
  | { state: "failed"; message: string; guidance?: string };

/** adb on its standard port, which Devices shares: running (its own or another
 * program's), stopped unexpectedly, or another program's of a protocol Devices' adb
 * can't talk to (Devices never stops another program's adb). */
export type AdbLink =
  | { state: "off" }
  | { state: "connected" }
  | { state: "stopped" }
  | { state: "incompatible" };

export interface Facts {
  host: Host;
  tools: Install;
  /** The emulator and its system image, got together. */
  emulator: Install;
  accel: Accel;
  /** None until the first check answers, and off macOS. */
  xcode: XcodeState | undefined;
  ios: IosDownload;
  /** Devices' link to adb, which it shares with the person's other Android tools. */
  adb: AdbLink;
  /** The system's adb Devices runs, where Google makes none: its real path. */
  adbPath: string | undefined;
}

const XCODE_IN_APP_STORE = "macappstore://apps.apple.com/app/id497799835";
const MAKER_DRIVERS = "https://developer.android.com/studio/run/oem-usb";
// Gives the person at the computer the USB interface every phone's debugging
// offers (class ff, subclass 42, protocol 01), whoever made the phone.
const LINUX_USB_RULE = [
  `echo 'SUBSYSTEM=="usb", ENV{ID_USB_INTERFACES}=="*:ff4201:*", MODE="0660", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/51-android.rules`,
  "sudo udevadm control --reload-rules",
].join("\n");

const READY: Section = { state: "ready" };
const text = (text: string): Step => ({ kind: "text", text });
const act = (text: string, label: string, action: Action): Step => ({
  kind: "action",
  text,
  label,
  action,
});
const needs = (line: string, steps: readonly Step[]): Section => ({ state: "needs", line, steps });
const retry = (failed: { message: string; guidance?: string }, action: Action): Section =>
  needs(failed.message, [act(failed.guidance ?? "", "Try again", action)]);
/** Stops an Android download under way, keeping what it finished. */
const CANCEL_DOWNLOAD: Action = { id: "cancel-download" };
const checkAgain = act("Then come back here.", "Check again", { id: "check-xcode" });
const checkAdb = act("Then come back here.", "Check again", { id: "check-adb" });

/** Said once, by a computer that runs none of it. */
const UNSUPPORTED: Guidance = {
  kind: "unsupported",
  title: "Devices can't run on this computer",
  line: `Google makes no Android tools for its kind of processor, and ${KIND_TITLES.simulator} need a Mac.`,
};

export function guidance(facts: Facts): Guidance {
  const offer = offered(facts.host);
  if (!offer.tools && !offer.systemAdb && !offer.simulator) return UNSUPPORTED;
  return {
    kind: "sections",
    phones: phonesSection(facts, offer),
    emulators: emulatorsSection(facts, offer),
    simulators: simulatorsSection(facts, offer),
  };
}

/** What Matter offers to set up: one need while nothing at all can be shown.
 * Everything finer shows in Devices' own window, in the section it concerns,
 * and a computer that runs none of it has nothing to set up. */
export function setupNeeds(facts: Facts): SetupNeed[] {
  const shown = guidance(facts);
  if (shown.kind === "unsupported") return [];
  if (facts.tools.state === "ready" || shown.simulators.state === "ready") return [];
  return [
    {
      page: "setup",
      label: offered(facts.host).systemAdb
        ? "Install adb"
        : offered(facts.host).simulator
          ? "Get Android tools or set up Xcode"
          : "Get Android tools",
    },
  ];
}

/** The downloads use the same names in Setup and the device's row. */
const DOWNLOAD_NAMES: Record<Archive["kind"], string> = {
  tools: "tools",
  emulator: "emulator",
  image: "system image",
};
function downloads(archives: readonly Archive[]): string {
  const names = [...new Set(archives.map((archive) => DOWNLOAD_NAMES[archive.kind]))];
  return `Google's ${names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}`;
}
function downloadNeeds(archives: readonly Archive[], action: Action): Section {
  const bytes = archives.reduce((sum, archive) => sum + archive.size, 0);
  return needs(`Needs ${downloads(archives)} (${size(bytes)}).`, [act("", "Download", action)]);
}
function toolsSection(install: Install, tools: Archive): Section | undefined {
  const get: Action = { id: "get-tools" };
  switch (install.state) {
    case "ready":
      return undefined;
    case "missing":
      return downloadNeeds([tools], get);
    case "installing":
      return {
        state: "working",
        line: `Downloading ${downloads(install.left)}`,
        progress: install.progress,
        cancel: CANCEL_DOWNLOAD,
      };
    case "failed":
      return retry(install, get);
  }
}

/** The system's adb, where Google makes none, while it doesn't answer. */
function systemAdbSection(install: Install): Section | undefined {
  switch (install.state) {
    case "ready":
      return undefined;
    case "missing":
    case "installing":
      return needs("Needs adb from this computer's system.", [
        {
          kind: "command",
          text: "Install adb: on Debian or Ubuntu, run this in a terminal, then enter your password.",
          command: "sudo apt install adb",
        },
        checkAdb,
      ]);
    case "failed":
      return needs(install.message, [
        ...(install.guidance ? [text(install.guidance)] : []),
        checkAdb,
      ]);
  }
}

function phonesSection(facts: Facts, offer: Offer): Section {
  const tools = offer.tools
    ? toolsSection(facts.tools, offer.tools)
    : systemAdbSection(facts.tools);
  if (tools) return tools;
  const reconnect: Action = { id: "reconnect-adb" };
  switch (facts.adb.state) {
    case "stopped":
      return needs("Devices lost its connection to Android devices.", [
        act("", "Reconnect", reconnect),
      ]);
    case "incompatible":
      return needs(
        "Another program is connected to your Android devices in a way Devices can't share.",
        [
          text("Close the program that started it, such as Android Studio."),
          act("", "Reconnect", reconnect),
        ],
      );
    case "off":
    case "connected":
      break;
  }
  return READY;
}

const GET_EMULATOR: Action = { id: "get-emulator" };

function emulatorsSection(facts: Facts, offer: Offer): Section {
  if (!offer.emulator || !offer.tools)
    return {
      state: "unavailable",
      line: offer.systemAdb
        ? "Devices can't get or start them on this computer's kind of processor. One already running is listed."
        : "Emulators don't run on this computer's kind of processor.",
    };
  if (facts.tools.state === "missing")
    return downloadNeeds(
      [...facts.tools.left, ...(facts.emulator.state === "missing" ? facts.emulator.left : [])],
      GET_EMULATOR,
    );
  return (
    toolsSection(facts.tools, offer.tools) ?? emulatorPart(facts.emulator) ?? accelSection(facts)
  );
}

/** The emulator's own download, unless it is in place. */
function emulatorPart(emulator: Install): Section | undefined {
  switch (emulator.state) {
    case "missing":
      return downloadNeeds(emulator.left, GET_EMULATOR);
    case "installing":
      return {
        state: "working",
        line: `Downloading ${downloads(emulator.left)}`,
        progress: emulator.progress,
        cancel: CANCEL_DOWNLOAD,
      };
    case "failed":
      return retry(emulator, GET_EMULATOR);
    case "ready":
      return undefined;
  }
}

/** Whether this computer lets the emulator use its processor's virtualization. */
function accelSection(facts: Facts): Section {
  switch (facts.accel.state) {
    case "pending":
      return { state: "working", line: "Checking that this computer can run emulators" };
    case "ok":
      return READY;
    case "failed":
      return accelHelp(facts.host.os, facts.accel.windows);
  }
}

function accelHelp(os: Os, windows: WindowsVirtualization | undefined): Section {
  switch (os) {
    case "macos":
      return { state: "unavailable", line: "Emulators can't run on this Mac." };
    case "windows":
      return windowsAccelHelp(windows ?? { firmware: null, platform: null });
    case "linux":
      return needs("Emulators need access to this computer's virtualization.", [
        {
          kind: "command",
          text: "Give your account access: run this in a terminal, then enter your password.",
          command: "sudo usermod -aG kvm $USER",
        },
        text("Sign out and sign in again."),
        text(
          "If emulators still can't start, turn on virtualization (Intel VT-x or AMD-V) in your computer's firmware settings.",
        ),
      ]);
  }
}

/** Windows' steps for what Windows says is off: the firmware's virtualization,
 * Windows Hypervisor Platform, or both. */
function windowsAccelHelp({ firmware, platform }: WindowsVirtualization): Section {
  const firmwareSteps = [
    text(
      "Restart the computer and open its firmware settings: the key shows as it starts, often F2, F10, Del or Esc.",
    ),
    text("Turn on Intel Virtualization Technology, or SVM on AMD, then save and restart."),
  ];
  const platformSteps = [
    act("Open Turn Windows features on or off.", "Open Windows features", {
      id: "open-windows-features",
    }),
    text("Check Windows Hypervisor Platform, then select OK."),
    text("Restart your computer when Windows asks."),
  ];
  if (firmware === false)
    return needs(
      "Emulators need virtualization turned on in this computer's firmware settings.",
      platform === false ? [...firmwareSteps, ...platformSteps] : firmwareSteps,
    );
  if (platform !== true)
    return needs("Emulators need Windows Hypervisor Platform turned on.", [
      ...platformSteps,
      ...(firmware === null
        ? [
            text(
              "If emulators still can't start, turn on virtualization (Intel VT-x or AMD-V) in your computer's firmware settings.",
            ),
          ]
        : []),
    ]);
  // Both on, and the emulator still can't use it: Windows starts its hypervisor
  // only as it starts.
  return needs("Emulators can't use this computer's virtualization yet.", [
    text("Restart your computer, then start the emulator again."),
  ]);
}

function simulatorsSection(facts: Facts, offer: Offer): Section {
  if (!offer.simulator)
    return {
      state: "unavailable",
      line:
        facts.host.os === "macos"
          ? "Simulators in Devices need a Mac with Apple silicon, in Matter for Apple silicon."
          : "Simulators need a Mac.",
    };
  const { xcode } = facts;
  if (!xcode) return { state: "working", line: "Checking Xcode" };
  switch (xcode.kind) {
    case "none":
      return needs("Simulators need Xcode, Apple's free app for making apps.", [
        act(
          "Install Xcode from the App Store (over 10 GB) and open it once.",
          "Open the App Store",
          {
            id: "open-app-store",
            url: XCODE_IN_APP_STORE,
          },
        ),
        checkAgain,
      ]);
    case "not-selected":
      return needs("This Mac uses its command line tools instead of Xcode.", [
        act("", "Open Xcode", { id: "open-xcode" }),
        text("In Xcode's Settings, open Locations and choose Xcode under Command Line Tools."),
        checkAgain,
      ]);
    case "first-launch":
      return needs("Xcode needs to finish setting up.", [
        act("Let it install what it needs.", "Open Xcode", {
          id: "open-xcode",
        }),
        checkAgain,
      ]);
    case "failed":
      return needs("Devices couldn't read Xcode's simulators.", [
        act("", "Open Xcode", { id: "open-xcode" }),
        checkAgain,
      ]);
    case "no-runtime":
      return iosSection(facts.ios);
    case "ready":
      return READY;
  }
}

function iosSection(ios: IosDownload): Section {
  const get: Action = { id: "get-ios" };
  switch (ios.state) {
    case "idle":
      return needs("Xcode doesn't have iOS for its simulators yet.", [
        act("Download iOS from Apple (about 8 GB).", "Get iOS", get),
      ]);
    case "running":
      return { state: "working", line: "Getting iOS from Apple" };
    case "failed":
      return retry(ios, get);
  }
}

/** What to do when a phone on USB can't be used: on Linux when adb says it
 * has no permission, on Windows when no phone shows after the person chose
 * USB. macOS needs nothing. */
export function usbHelp(os: Os): Help | undefined {
  switch (os) {
    case "macos":
      return undefined;
    case "linux":
      return {
        line: "Linux needs a rule before Devices can use phones over USB.",
        steps: [
          {
            kind: "command",
            text: "Add Android's USB rule: run these in a terminal, then enter your password.",
            command: LINUX_USB_RULE,
          },
          text("Unplug the phone and plug it in again."),
          text("Or connect your phone over Wi-Fi."),
        ],
      };
    case "windows":
      return {
        line: "Some phones need their maker's USB driver on Windows.",
        steps: [
          {
            kind: "link",
            text: "Install the USB driver from your phone's maker.",
            label: "Find your maker's driver",
            url: MAKER_DRIVERS,
          },
          text("Or connect your phone over Wi-Fi."),
        ],
      };
  }
}
