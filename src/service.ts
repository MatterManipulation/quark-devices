// What Devices' window and agents reach: its live state, its tools, and the
// window's own methods. The window imports this file, so it holds no Node.
import { defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { DeviceSummary, idleDeviceState } from "../public/devices.js";
import { views } from "../ui/views.js";
import {
  AdbUnavailable,
  ConnectFailed,
  copyErrors,
  DeviceNotFound,
  followErrors,
  GlanceGone,
  hubErrors,
  InvalidInput,
  IoFailed,
  LogClosed,
  logErrors,
  NotAnApp,
  NotOnThisComputer,
  onDeviceErrors,
  PairingRefused,
  pageErrors,
  refreshErrors,
  shotErrors,
  startErrors,
  stopErrors,
  useErrors,
} from "./errors.js";
import { LARGEST, LEAST, MAX_SIZES } from "./size.js";
import { startResult } from "./started.js";

const MAX_ENTRIES = 20;
export const toolchainRecordSchema = Schema.Struct({
  licenses: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(100)),
      sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
    }),
  ).check(Schema.isMaxLength(MAX_ENTRIES)),
  installed: Schema.Record(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(200)),
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
  ).check(Schema.makeFilter((installed) => Object.keys(installed).length <= MAX_ENTRIES)),
});

const text = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxCodePoints(max));
const id = DeviceSummary.fields.id;
/** A size the person gives a device on the stage: its long side in CSS pixels. */
const size = Schema.Int.check(Schema.isBetween({ minimum: LEAST, maximum: LARGEST }));
/** The person's size for each device they sized, by its id. A device that
 * isn't here fits its window. */
const sizesSchema = Schema.Record(id, size).check(
  Schema.makeFilter((sizes) => Object.keys(sizes).length <= MAX_SIZES),
);
export type Sizes = typeof sizesSchema.Type;

const path = text(4096);
const address = text(100);

export const APPEARANCES = ["light", "dark"] as const;
const AppearanceSchema = Schema.Literals(APPEARANCES);

/** Only a ready device has a screen. */
const ScreenSchema = Schema.Union([
  Schema.Struct({
    platform: Schema.Literal("android"),
    serial: id,
    booting: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({ platform: Schema.Literal("ios"), udid: id }),
]);
const deviceFields = {
  id,
  kind: DeviceSummary.fields.kind,
  name: DeviceSummary.fields.name,
  detail: Schema.optionalKey(Schema.String),
  /** Devices starts and stops it: its own emulators and Xcode's simulators. */
  startable: Schema.Boolean,
  tablet: Schema.Boolean,
};
const DeviceSchema = Schema.Union([
  Schema.Struct({ ...deviceFields, state: Schema.Literal("ready"), screen: ScreenSchema }),
  Schema.Struct({
    ...deviceFields,
    state: idleDeviceState,
  }),
]);

/** What the guidance's buttons do in the backend, which takes only an action's
 * id and works out what it opens from its own facts, never from the window. */
export const BACKEND_ACTIONS = [
  "get-tools",
  "get-emulator",
  "get-ios",
  "check-xcode",
  "check-adb",
  "open-xcode",
  "open-windows-features",
  "reconnect-adb",
  "cancel-download",
] as const;
const ActionSchema = Schema.Union([
  Schema.Struct({ id: Schema.Literals(BACKEND_ACTIONS) }),
  /** The one the window does itself: a link it opens. */
  Schema.Struct({ id: Schema.Literal("open-app-store"), url: path }),
]);
const StepSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("command"), text: Schema.String, command: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("link"),
    text: Schema.String,
    label: Schema.String,
    url: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("action"),
    text: Schema.String,
    label: Schema.String,
    action: ActionSchema,
  }),
]);
const helpFields = { line: Schema.String, steps: Schema.Array(StepSchema) };
const SectionSchema = Schema.Union([
  /** `line`: what it works through, where the person chose it (the system's adb). */
  Schema.Struct({ state: Schema.Literal("ready"), line: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ state: Schema.Literal("unavailable"), line: Schema.String }),
  Schema.Struct({ state: Schema.Literal("needs"), ...helpFields }),
  Schema.Struct({
    state: Schema.Literal("working"),
    line: Schema.String,
    progress: Schema.optionalKey(Schema.Struct({ done: Schema.Finite, total: Schema.Finite })),
    cancel: Schema.optionalKey(ActionSchema),
  }),
]);
/** A computer that runs none of it says so once: it has no sections to repeat it in. */
const GuidanceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unsupported"), title: Schema.String, line: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("sections"),
    phones: SectionSchema,
    emulators: SectionSchema,
    simulators: SectionSchema,
  }),
]);
const DevicesStateSchema = Schema.Struct({
  /** The device view: the address and token the window's screens connect with. */
  hub: Schema.Union([
    Schema.Struct({ kind: Schema.Literals(["off", "starting"]) }),
    Schema.Struct({ kind: Schema.Literal("ready"), url: Schema.String, token: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("failed"), message: Schema.String }),
  ]),
  devices: Schema.Array(DeviceSchema),
  guidance: GuidanceSchema,
  /** What a phone on USB that adb can't use needs, on this kind of computer. */
  usbHelp: Schema.NullOr(Schema.Struct(helpFields)),
  /** Who drives each device that has a driver: agents, from their first command
   * until a minute after their last, or the person, who took it from them. */
  drivers: Schema.Record(id, Schema.Literals(["agents", "person"])),
});
const NumberedLogLineSchema = Schema.Struct({
  at: Schema.Finite,
  level: Schema.Literals(["debug", "info", "warn", "error"]),
  source: Schema.String,
  message: Schema.String,
  seq: Schema.Int,
});
/** A followed log as the window reads it: `follow` names this follow, so a page
 * of another never joins it, and `seq` is its newest line's number. Its lines
 * are pulled (`logLines`). */
const LogFollowSchema = Schema.Struct({ follow: Schema.String, seq: Schema.Int });

export type Screen = typeof ScreenSchema.Type;
export type Device = typeof DeviceSchema.Type;
export type DevicesState = typeof DevicesStateSchema.Type;
export type Guidance = DevicesState["guidance"];
export type Section = typeof SectionSchema.Type;
export type Step = typeof StepSchema.Type;
export type Action = typeof ActionSchema.Type;
export type Help = NonNullable<DevicesState["usbHelp"]>;
export type LogFollow = typeof LogFollowSchema.Type;
export type NumberedLogLine = typeof NumberedLogLineSchema.Type;
export type CopiedFile = typeof CopiedFileSchema.Type;
export type Appearance = (typeof APPEARANCES)[number];
export type BackendAction = (typeof BACKEND_ACTIONS)[number];

const CopiedFileSchema = Schema.Struct({ name: Schema.String, place: Schema.String });
const args = Schema.Array(Schema.String.check(Schema.isMaxCodePoints(4000)))
  .check(Schema.isMinLength(1), Schema.isMaxLength(40))
  .annotate({
    description:
      'One agent-device command and its arguments, the command first, such as ["press", "@e3", "--settle"]; ["help"] lists every command.',
  });
// The agents' tools name a device as list does.
const device = id.annotate({ description: "A device's id, as matter_devices_list gives it." });

export const devicesService = defineService("devices", {
  state: DevicesStateSchema,
  toolchain: toolchainRecordSchema,
  sizes: sizesSchema,

  // Agents' tools. Starting, stopping and using a device act as the person.
  list: {
    output: Schema.String,
    errors: refreshErrors,
    tool: {
      title: "List devices",
      description:
        "Lists Android phones and emulators, and iOS simulators, one a line: kind, id, name and state; then why there are no phones, and the adb that Devices uses. Call it first: the other tools take its ids, and a ready device can be used.",
      read: true,
    },
  },
  start: {
    input: { id: device },
    output: startResult,
    errors: startErrors,
    permission: "use",
    // A first emulator's start downloads it, about 2.5 GB.
    timeout: "1 hour",
    tool: {
      title: "Start an Android emulator or iOS simulator",
      describes: true,
      description:
        "Starts an off Android emulator or iOS simulator and answers once it's ready. The first emulator waits for the person to accept Google's license and a download of about 2.5 GB.",
      card: views.started,
    },
  },
  stop: {
    input: { id: device },
    output: Schema.String,
    errors: stopErrors,
    permission: "use",
    timeout: "2 minutes",
    tool: {
      title: "Stop an Android emulator or iOS simulator",
      describes: true,
      description:
        "Stops an Android emulator or iOS simulator. Prefer stopping one you started when it's no longer needed.",
    },
  },
  use: {
    input: { id: device, args },
    output: Schema.String,
    errors: useErrors,
    permission: "use",
    // A first command on an iPhone simulator may build agent-device's test runner.
    timeout: "10 minutes",
    tool: {
      title: "Use a device",
      describes: true,
      description:
        "Runs one agent-device command on a device and answers its output: open an app, press, fill, scroll, wait, check. Read Devices' skill first for the loop that works.",
    },
  },
  screenshot: {
    input: { id: device },
    output: Schema.String,
    errors: [...shotErrors, IoFailed],
    permission: "use",
    tool: {
      title: "See a device's screen",
      description:
        "Answers a running device's screen as an image, at the scale it says. Use it to see how something looks; matter_devices_use's diffs and checks tell what's on screen for less.",
      read: true,
    },
  },
  logs: {
    input: {
      id: device,
      app: Schema.optionalKey(text(300)).annotate({
        description:
          "Only this app's lines: its Android package or iOS bundle id. On an iOS simulator an app's log reaches back five minutes, the whole device's one.",
      }),
      search: Schema.optionalKey(Schema.String.check(Schema.isMaxCodePoints(300))).annotate({
        description: "Only lines holding this text within their first 2,000 characters.",
      }),
      errors: Schema.optionalKey(Schema.Boolean).annotate({ description: "Only errors." }),
      limit: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
      ).annotate({ description: "How many of the newest lines; 100 if not given." }),
    },
    output: Schema.String,
    errors: logErrors,
    permission: "use",
    timeout: "2 minutes",
    tool: {
      title: "Read a device's log",
      describes: true,
      description:
        "Reads the newest lines of a device's log, from the device now. Use it when an app crashes, freezes or misbehaves.",
    },
  },
  page: {
    input: {
      id: device,
      app: Schema.String.check(
        Schema.isPattern(/^[A-Za-z]\w*(\.\w+)+$/),
        Schema.isMaxCodePoints(200),
      ).annotate({ description: "The app's Android package, such as com.example.app." }),
      seconds: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
      ).annotate({
        description:
          "How long to watch its requests, 3 if not given; after args, less once they are answered. Those before are listed without status or time.",
      }),
      args: Schema.optionalKey(args).annotate({
        description:
          "What to do on the page, as matter_devices_use's args: it runs once the page is watched, and its answer comes first.",
      }),
    },
    output: Schema.String,
    errors: pageErrors,
    permission: "use",
    timeout: "10 minutes",
    tool: {
      title: "Read an Android app's web page",
      describes: true,
      description:
        "Reads the console, requests and load timing of a debuggable Android app's visible web page. It takes the seconds watched and up to a few thousand tokens: for how a page looks, use a screenshot.",
    },
  },
  copy: {
    input: {
      id: device,
      path: path.annotate({ description: "The file's absolute path on this computer." }),
    },
    output: CopiedFileSchema,
    errors: copyErrors,
    permission: "use",
    timeout: "10 minutes",
    tool: {
      title: "Copy a file to a device",
      describes: true,
      description:
        "Copies a file from this computer to a device, where its apps' file pickers find it, and answers its name and place there. To install an app, use matter_devices_use with install.",
    },
  },

  // The window's own: what the person does there is theirs, with no allowed action.
  open: { errors: [...refreshErrors, ...hubErrors] },
  /** Finds the computer's devices, as `open` does, without the device view:
   * for a list of another computer's window, which shows no screen. */
  discover: { errors: refreshErrors },
  power: {
    input: { id, on: Schema.Boolean },
    errors: [...startErrors, ...stopErrors],
    timeout: "1 hour",
  },
  act: {
    input: { action: Schema.Literals(BACKEND_ACTIONS) },
    errors: [NotOnThisComputer, IoFailed],
  },
  pair: {
    input: { address, code: Schema.String.check(Schema.isPattern(/^\d{6}$/)) },
    errors: [InvalidInput, AdbUnavailable, PairingRefused],
  },
  connect: { input: { address }, errors: [InvalidInput, AdbUnavailable, ConnectFailed] },
  install: {
    input: { id, path },
    output: Schema.Struct({ installed: Schema.String }),
    errors: [...onDeviceErrors, NotAnApp],
    timeout: "10 minutes",
  },
  copyFile: {
    input: { id, path },
    output: CopiedFileSchema,
    errors: copyErrors,
    timeout: "10 minutes",
  },
  openLink: { input: { id, url: path }, errors: [...onDeviceErrors, InvalidInput] },
  devMenu: { input: { id }, errors: onDeviceErrors },
  /** The person's first input on a device an agent drives: the agent's
   * commands there end, and its next wait for Resume. */
  takeOver: { input: { id } },
  /** Gives a device the person took over back to agents. */
  resume: { input: { id } },
  /** The size a device is drawn at on the stage, or null to fit it to the
   * window again: the person's handle, and an agent's tool. */
  resize: {
    output: Schema.String,
    errors: [DeviceNotFound],
    input: {
      id: device,
      size: Schema.NullOr(size).annotate({
        description: "Its long side in CSS pixels, 240 to 1200; null fits it to its window again.",
      }),
    },
    tool: {
      title: "Resize a device in Devices' window",
      describes: true,
      description:
        "Sets how large a device is drawn in Devices' window, or lets it fit the window again. Only its picture changes, never the device's own screen.",
    },
  },
  appearance: {
    input: { id },
    output: Schema.Struct({ appearance: AppearanceSchema }),
    errors: onDeviceErrors,
  },
  setAppearance: { input: { id, appearance: AppearanceSchema }, errors: onDeviceErrors },
  takeScreenshot: {
    input: { id },
    output: Schema.Struct({ path: Schema.String }),
    errors: [...shotErrors, IoFailed],
  },
  /** Its screen for a phone's list and page, in base64: an answer and no file,
   * at most one taken in 30 seconds however many windows ask, but for a `fresh`
   * one, which the person asked for. One too big for an answer comes in `parts`:
   * the first, then the `rest` of the same `taking`, or none once that is gone. */
  glance: {
    input: {
      id,
      fresh: Schema.optionalKey(Schema.Literal(true)),
      rest: Schema.optionalKey(Schema.Struct({ taking: Schema.String, part: Schema.Int })),
    },
    output: Schema.Struct({
      taking: Schema.String,
      parts: Schema.Int,
      image: Schema.String,
      mimeType: Schema.Literals(["image/png", "image/jpeg"]),
    }),
    errors: [...shotErrors, IoFailed, GlanceGone],
  },
  saveScreenshot: { input: { from: path, to: path }, errors: [InvalidInput, IoFailed] },
  /** A device's log, of an app or of the whole device, followed while a window reads it. */
  logFollow: {
    input: { id, app: Schema.NullOr(text(300)) },
    state: LogFollowSchema,
    errors: followErrors,
  },
  /** The lines of follow `follow` after `after`, oldest first, a bounded page at a time. */
  logLines: {
    input: {
      follow: text(100),
      after: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    },
    output: Schema.Struct({ lines: Schema.Array(NumberedLogLineSchema) }),
    errors: [LogClosed],
  },
});
