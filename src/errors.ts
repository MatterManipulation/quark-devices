// Every failure Devices can answer, and which of them each kind of work can
// end in: a method's `errors` is made of the lists at the end, never all of them.
import { CodedError } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { KIND_TITLES } from "./kind-titles.js";

const said = { said: Schema.optionalKey(Schema.String) };
/** Where an agent finds what the device's own tool said of a failure. */
const SAID = "detail.said, when it's there, is what the device's own tool said.";

export class IoFailed extends CodedError<IoFailed>()("IO_FAILED", {
  fields: { cause: Schema.Defect() },
  message: "Devices couldn't read or save its files.",
  guidance: "Try again. Devices' Log has the details.",
}) {}
export class InvalidInput extends CodedError<InvalidInput>()("INVALID_INPUT", {
  fields: { description: Schema.String },
  message: ({ description }) => description,
}) {}

export class DeviceNotFound extends CodedError<DeviceNotFound>()("DEVICE_NOT_FOUND", {
  fields: { id: Schema.String },
  message: "Devices can't find that device.",
  guidance: "An unplugged Android phone or a removed iOS simulator leaves the list.",
  agentGuidance: "List the devices again and use an id exactly as listed.",
}) {}
/** Work on a ready device ends as soon as the roster loses that readiness. */
export class DeviceStopped extends CodedError<DeviceStopped>()("DEVICE_STOPPED", {
  fields: { device: Schema.String },
  message: ({ device }) => `${device} was stopped.`,
  agentGuidance:
    "The command ended; what it did before that is unknown. List devices again. Start it again only if you started it and still need it.",
}) {}
export class DeviceGone extends CodedError<DeviceGone>()("DEVICE_GONE", {
  fields: { device: Schema.String },
  message: ({ device }) => `${device} is gone.`,
  agentGuidance:
    "The command ended; what it did before that is unknown. List devices again. Devices' window shows what a disconnected phone needs.",
}) {}
export class DevicesNotReady extends CodedError<DevicesNotReady>()("DEVICES_NOT_READY", {
  message: "Devices hasn't finished finding your devices.",
  guidance: "Open Devices to check the connection and setup.",
}) {}
/** What a device that isn't ready is doing instead, in the person's words. */
const NOT_READY = {
  off: "is off",
  starting: "is still starting",
  stopping: "is stopping",
  unauthorized: "is waiting for you to allow this computer",
  "no-permission": "can't be used over USB yet",
  offline: "isn't answering",
} as const;
export class DeviceNotReady extends CodedError<DeviceNotReady>()("DEVICE_NOT_READY", {
  fields: { device: Schema.String, state: Schema.Literals(Object.keys(NOT_READY) as Waiting[]) },
  message: ({ device, state }) => `${device} ${NOT_READY[state]}.`,
  guidance: "Start it if it's off. Devices' window shows what a phone needs.",
  agentGuidance:
    "off needs start. For any other state, Devices' window shows the person what to do: tell them.",
}) {}
type Waiting = keyof typeof NOT_READY;
export class NotStartable extends CodedError<NotStartable>()("NOT_STARTABLE", {
  fields: { device: Schema.String },
  message: ({ device }) =>
    `Devices starts and stops its own ${KIND_TITLES.emulator} and Xcode's ${KIND_TITLES.simulator}, not ${device}.`,
}) {}
export class StartStopped extends CodedError<StartStopped>()("START_STOPPED", {
  /** `by`: who stopped it, the person in Devices' window or an agent. */
  fields: { device: Schema.String, by: Schema.Literals(["person", "agent"]) },
  message: ({ device }) => `${device} was stopped before it finished starting.`,
  agentGuidance: "Someone stopped it. Ask the person before starting it again.",
}) {}

export class AdbUnavailable extends CodedError<AdbUnavailable>()("ADB_UNAVAILABLE", {
  message: "Devices can't reach your Android devices now.",
  guidance: `The ${KIND_TITLES.phone} section of Devices' list says what it needs.`,
  agentGuidance: "Devices' window shows the person what it needs: tell them.",
}) {}
export class DeviceActionFailed extends CodedError<DeviceActionFailed>()("DEVICE_ACTION_FAILED", {
  fields: { description: Schema.String, ...said },
  message: ({ description }) => `${description}.`,
  agentGuidance: SAID,
}) {}
export class PairingRefused extends CodedError<PairingRefused>()("PAIRING_REFUSED", {
  message: "The phone didn't accept the pairing.",
  guidance: "Check the code and the address, then try again.",
}) {}
export class ConnectFailed extends CodedError<ConnectFailed>()("CONNECT_FAILED", {
  fields: said,
  message: ({ said }) =>
    said ? `The device didn't connect: ${said}` : "The device didn't answer at that address.",
  guidance:
    "Check the address and port the device shows (a phone's are on its Wireless debugging screen), and that both are on the same network.",
}) {}

export class NotOnThisComputer extends CodedError<NotOnThisComputer>()("NOT_ON_THIS_COMPUTER", {
  fields: { what: Schema.String },
  message: ({ what }) => `${what} don't run on this kind of computer.`,
}) {}
export class DownloadCancelled extends CodedError<DownloadCancelled>()("DOWNLOAD_CANCELLED", {
  message: "The download was cancelled.",
  agentGuidance: "The person cancelled it. Start it again only if they ask.",
}) {}
export class NotEnoughSpace extends CodedError<NotEnoughSpace>()("NOT_ENOUGH_SPACE", {
  fields: { needed: Schema.String, free: Schema.String },
  message: ({ needed, free }) => `Devices needs ${needed} free for this, and the disk has ${free}.`,
  guidance: "Free up space on the disk, then try again.",
}) {}
export class DownloadMismatch extends CodedError<DownloadMismatch>()("DOWNLOAD_MISMATCH", {
  fields: { archive: Schema.String },
  message: ({ archive }) => `The download of ${archive} isn't what Google published.`,
  guidance: "Try the download again.",
}) {}
export class DownloadFailed extends CodedError<DownloadFailed>()("DOWNLOAD_FAILED", {
  fields: { archive: Schema.String, cause: Schema.Defect() },
  message: ({ archive }) => `Devices couldn't download ${archive}.`,
  guidance: "Check your internet connection, then try again.",
}) {}
export class UnpackFailed extends CodedError<UnpackFailed>()("UNPACK_FAILED", {
  fields: { archive: Schema.String, cause: Schema.Defect() },
  message: ({ archive }) => `Devices couldn't unpack ${archive}.`,
  guidance: "Try again.",
}) {}
export class InstallFailed extends CodedError<InstallFailed>()("INSTALL_FAILED", {
  fields: {
    archive: Schema.String,
    cause: Schema.Defect(),
    restored: Schema.optionalKey(Schema.Boolean),
  },
  unsent: ["restored"],
  message: ({ archive, restored }) =>
    restored === undefined
      ? `Devices couldn't set up ${archive}.`
      : `Devices couldn't put the new copy of ${archive} in place.${restored ? " The previous copy was put back." : ""}`,
  guidance: "Try again.",
}) {}
export class InstallRestoreFailed extends CodedError<InstallRestoreFailed>()(
  "INSTALL_RESTORE_FAILED",
  {
    fields: { archive: Schema.String, backup: Schema.String, cause: Schema.Defect() },
    message: ({ archive }) => `Devices couldn't replace ${archive} or put the previous copy back.`,
    guidance: ({ backup }) => `The previous copy is at ${backup}. Put it back before trying again.`,
    agentGuidance: "Restore the previous installation from detail.backup before retrying.",
  },
) {}
export class NoSpace extends CodedError<NoSpace>()("NO_SPACE", {
  fields: { archive: Schema.String, cause: Schema.Defect() },
  message: ({ archive }) => `There isn't enough free space for ${archive}.`,
  guidance: "Free up some disk space, then try again.",
}) {}
export class EmulatorProfileFailed extends CodedError<EmulatorProfileFailed>()(
  "EMULATOR_PROFILE_FAILED",
  {
    fields: { cause: Schema.Defect() },
    message: "Devices couldn't make its Android emulator.",
    guidance: "Try again. Devices' Log has the details.",
  },
) {}
export class IosDownloadFailed extends CodedError<IosDownloadFailed>()("IOS_DOWNLOAD_FAILED", {
  fields: said,
  message: "Xcode couldn't download iOS.",
  guidance: "Check your internet connection and free disk space, then try again.",
}) {}

export class NoPort extends CodedError<NoPort>()("NO_PORT", {
  message: "Devices found no free port for the Android emulator.",
  guidance:
    "Stop an Android emulator, or another program on ports 5560 to 5681, then start this one again.",
}) {}
export class NoAcceleration extends CodedError<NoAcceleration>()("NO_ACCELERATION", {
  message: "This computer doesn't let the Android emulator use its processor's virtualization.",
  guidance: "Devices' Setup page shows what this computer needs.",
  agentGuidance: "Tell the person: Devices' Setup page shows what this computer needs.",
}) {}
export class EmulatorDidntStart extends CodedError<EmulatorDidntStart>()("EMULATOR_DIDNT_START", {
  message: "The Android emulator didn't finish starting.",
  guidance: "Start it again.",
  agentGuidance: "Start it again. matter_log for Devices has what the emulator said.",
}) {}
/** Booted, yet adb, which lists the rest, never listed it: it runs, unreachable. */
export class EmulatorUnreachable extends CodedError<EmulatorUnreachable>()("EMULATOR_UNREACHABLE", {
  fields: { device: Schema.String },
  message: ({ device }) => `${device} started, but Devices can't reach it.`,
  guidance: "Stop it and start it again.",
  agentGuidance: "It still runs: stop it, then start it again.",
}) {}
export class SimulatorDidntStart extends CodedError<SimulatorDidntStart>()(
  "SIMULATOR_DIDNT_START",
  {
    fields: said,
    message: "The iOS simulator didn't start.",
    guidance: "Start it again.",
    agentGuidance: SAID,
  },
) {}
export class SimulatorDidntStop extends CodedError<SimulatorDidntStop>()("SIMULATOR_DIDNT_STOP", {
  fields: said,
  message: "The iOS simulator didn't stop.",
  agentGuidance: SAID,
}) {}

export class ScrcpyServerMissing extends CodedError<ScrcpyServerMissing>()(
  "SCRCPY_SERVER_MISSING",
  { message: "Part of Devices is missing.", guidance: "Install Devices again." },
) {}
export class HubFailed extends CodedError<HubFailed>()("HUB_FAILED", {
  fields: { cause: Schema.Defect() },
  message: "The device view didn't start.",
  guidance: "Try again. Devices' Log has the details.",
}) {}

export class CommandRefused extends CodedError<CommandRefused>()("COMMAND_REFUSED", {
  fields: { reason: Schema.String },
  message: ({ reason }) => reason,
}) {}
export class CommandFailed extends CodedError<CommandFailed>()("COMMAND_FAILED", {
  fields: { output: Schema.String },
  message: "The command on the device failed.",
  agentGuidance: "detail.output is what the command said.",
}) {}
export class DaemonFailed extends CodedError<DaemonFailed>()("DAEMON_FAILED", {
  fields: said,
  message: "Devices couldn't start its device controls.",
  guidance: "Try again. Devices' Log has the details.",
}) {}

export class NotAnApp extends CodedError<NotAnApp>()("NOT_AN_APP", {
  fields: { platform: Schema.Literals(["android", "ios"]) },
  message: ({ platform }) =>
    platform === "android"
      ? "Android installs .apk files."
      : "An iOS simulator installs .app folders.",
}) {}
export class NotAFile extends CodedError<NotAFile>()("NOT_A_FILE", {
  fields: { file: Schema.String },
  message: ({ file }) => `${file} isn't a file Devices can copy.`,
  agentGuidance: "Give the absolute path of one file: Devices doesn't copy folders.",
}) {}
export class AppNotFound extends CodedError<AppNotFound>()("APP_NOT_FOUND", {
  fields: { app: Schema.String },
  message: ({ app }) => `${app} isn't on this device.`,
  agentGuidance:
    "matter_devices_use with apps lists what's on it. Leave app out of a log's call for the whole device's.",
}) {}
export class LogUnreadable extends CodedError<LogUnreadable>()("LOG_UNREADABLE", {
  fields: said,
  message: "The device's log couldn't be read.",
  agentGuidance: SAID,
}) {}
/** A followed log's stream ended while it was read: the device stopped, or adb went. */
export class LogStopped extends CodedError<LogStopped>()("LOG_STOPPED", {
  message: "The device's log stopped.",
  guidance: "Try again.",
}) {}
/** A page of a follow that isn't open any more: its last reader left. */
export class LogClosed extends CodedError<LogClosed>()("LOG_CLOSED", {
  message: "That log is no longer followed.",
}) {}

export class PageNotAndroid extends CodedError<PageNotAndroid>()("PAGE_NOT_ANDROID", {
  message: `Devices reads web pages on ${KIND_TITLES.phone} and ${KIND_TITLES.emulator}.`,
  agentGuidance: "On an iOS simulator, use logs and screenshots.",
}) {}
export class AppNotRunning extends CodedError<AppNotRunning>()("APP_NOT_RUNNING", {
  fields: { app: Schema.String },
  message: ({ app }) => `${app} isn't running.`,
  agentGuidance: "Open it with matter_devices_use, then read its page.",
}) {}
export class PageNotDebuggable extends CodedError<PageNotDebuggable>()("PAGE_NOT_DEBUGGABLE", {
  fields: { app: Schema.String },
  message: ({ app }) => `${app} shows no web page Devices can read.`,
  agentGuidance:
    "Only a page in an app's own WebView with debugging on is read: a debug build's, or one that calls setWebContentsDebuggingEnabled(true). Browsers' tabs aren't. Use a screenshot and logs.",
}) {}
export class PageNotVisible extends CodedError<PageNotVisible>()("PAGE_NOT_VISIBLE", {
  fields: { app: Schema.String },
  message: ({ app }) => `${app} shows no web page on the screen.`,
  agentGuidance: "Bring its page to the screen, then read it.",
}) {}
export class PagesVisible extends CodedError<PagesVisible>()("PAGES_VISIBLE", {
  fields: { app: Schema.String, count: Schema.Int },
  message: ({ app, count }) => `${app} shows ${count} web pages at once.`,
  agentGuidance: "Only one is read: bring the one you mean to the screen alone.",
}) {}
export class PageUnreadable extends CodedError<PageUnreadable>()("PAGE_UNREADABLE", {
  message: "The app's web page couldn't be read.",
  agentGuidance: "It may have closed or moved on: look at the screen, then try once more.",
}) {}
export class PageSilent extends CodedError<PageSilent>()("PAGE_SILENT", {
  message: "The app's web page didn't answer in time.",
  agentGuidance: "Its script may be busy, or a dialog waits on the screen: take a screenshot.",
}) {}
export class PageTooMuch extends CodedError<PageTooMuch>()("PAGE_TOO_MUCH", {
  message: "The app's web pages hold more than Devices reads.",
  agentGuidance: "Watch for fewer seconds, quiet its console, or close its other pages.",
}) {}

/** The person acted on a device while an agent's command ran there: it was ended. */
export class PersonTookOver extends CodedError<PersonTookOver>()("PERSON_TOOK_OVER", {
  fields: { device: Schema.String },
  message: ({ device }) => `The person took over ${device}.`,
  agentGuidance:
    "Your command was ended there, and what it did before that is unknown. Tell the person, and call use again once they have given the device back, from a fresh snapshot.",
}) {}
/** The person holds a device they took from an agent, until they press Resume. */
export class PersonUsing extends CodedError<PersonUsing>()("PERSON_USING", {
  fields: { device: Schema.String },
  message: ({ device }) => `The person is using ${device}.`,
  agentGuidance:
    "Tell the person, and call it again once they have given the device back, from a fresh snapshot.",
}) {}

/** Naming a device, and needing it ready. */
const device = [DeviceNotFound, DeviceNotReady, DeviceStopped, DeviceGone] as const;
/** Running adb or Apple's tools on a ready device. */
export const onDeviceErrors = [...device, AdbUnavailable, DeviceActionFailed, IoFailed] as const;
/** A download from Google, and what follows it. */
export const downloadErrors = [
  NotOnThisComputer,
  DownloadCancelled,
  NotEnoughSpace,
  DownloadMismatch,
  DownloadFailed,
  UnpackFailed,
  InstallFailed,
  InstallRestoreFailed,
  NoSpace,
  EmulatorProfileFailed,
  IoFailed,
] as const;
export const startErrors = [
  DeviceNotFound,
  PersonUsing,
  NotStartable,
  StartStopped,
  ...downloadErrors,
  AdbUnavailable,
  NoPort,
  NoAcceleration,
  EmulatorDidntStart,
  EmulatorUnreachable,
  SimulatorDidntStart,
] as const;
export const stopErrors = [DeviceNotFound, NotStartable, SimulatorDidntStop, PersonUsing] as const;
export const refreshErrors = [IoFailed] as const;
export const hubErrors = [ScrcpyServerMissing, HubFailed, IoFailed] as const;
export const useErrors = [
  ...device,
  PersonTookOver,
  PersonUsing,
  CommandRefused,
  CommandFailed,
  DaemonFailed,
  IoFailed,
] as const;
export const pageErrors = [
  ...onDeviceErrors,
  PersonTookOver,
  PersonUsing,
  CommandRefused,
  DaemonFailed,
  AppNotFound,
  PageNotAndroid,
  AppNotRunning,
  PageNotDebuggable,
  PageNotVisible,
  PagesVisible,
  PageUnreadable,
  PageSilent,
  PageTooMuch,
] as const;
export const logErrors = [...onDeviceErrors, AppNotFound, LogUnreadable] as const;
export const followErrors = [...logErrors, LogStopped] as const;
export const copyErrors = [...onDeviceErrors, NotAFile] as const;
/** A window that asked for the rest of it asks for a glance anew. */
export class GlanceGone extends CodedError<GlanceGone>()("GLANCE_GONE", {
  message: "The device's picture was gone before all of it came.",
  guidance: "Take a new picture.",
}) {}
export const shotErrors = [...onDeviceErrors, ...hubErrors] as const;

export type Failing<List extends readonly (abstract new (...args: never) => unknown)[]> =
  InstanceType<List[number]>;
