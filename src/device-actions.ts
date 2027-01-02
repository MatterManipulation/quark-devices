// What Devices runs for the window's conveniences on a device: install an app,
// open a link, read and set light or dark. Arguments only, so they're tested;
// anything that reaches the Android device's shell is quoted for it.
import { logStreamOwner } from "./apple/log-stream.js";
import { type LogFilter, searchText } from "./log-lines.js";
import type { Appearance, Screen } from "./service.js";

/** One argument for the device's shell (`adb shell` joins its arguments into a command line). */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** A link the person typed, as the device takes it: any scheme, deep links included. */
export function parseLink(text: string): string | undefined {
  try {
    const url = new URL(text.trim());
    return /^[a-z][a-z0-9+.-]*:$/i.test(url.protocol) ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export type DeviceCommand = { tool: "adb" | "xcrun"; args: string[] };

export function installCommand(screen: Screen, path: string): DeviceCommand {
  return screen.platform === "android"
    ? { tool: "adb", args: ["-s", screen.serial, "install", "-r", path] }
    : { tool: "xcrun", args: ["simctl", "install", screen.udid, path] };
}

/** The kind of app file each platform installs. */
export function installable(platform: Screen["platform"], path: string): boolean {
  return platform === "android" ? /\.apk$/i.test(path) : /\.app\/?$/i.test(path);
}

/** Where a file copied to a device lands, in the person's words. */
export const COPY_PLACE: Record<Screen["platform"], string> = {
  android: "Downloads",
  ios: "the Files app",
};

/** The name a copied file takes, so it never replaces one already there:
 * `report.pdf`, then `report 2.pdf`. */
export function freeName(name: string, taken: readonly string[]): string {
  // A device's shared storage and a Mac's disk both tell names apart without case.
  const used = new Set(taken.map((each) => each.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 2; ; n += 1) {
    const candidate = `${stem} ${n}${extension}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

/** Where the hub's scrcpy server runs from on a device (expo-device-hub's serve-emu,
 * its `working` jar): the CLASSPATH that tells its capture from any other scrcpy. */
export const HUB_SERVER_JAR = "/data/local/tmp/serve-emu-scrcpy-";

/** Ends the hub's screen capture on a phone, and no scrcpy started any other way
 * (another expo-device-hub's runs from the same path, and ends too).
 * The patterns are bracketed so the shell running this doesn't match itself. */
export function endCaptureCommand(serial: string): DeviceCommand {
  return {
    tool: "adb",
    args: [
      "-s",
      serial,
      "shell",
      `for p in $(pgrep -f 'genymobile[.]scrcpy[.]Server'); do tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep -q '^CLASSPATH=${HUB_SERVER_JAR}' && kill $p; done; true`,
    ],
  };
}

/** A device's screen as a PNG on stdout, without the hub: no capture starts for it. */
export function screencapCommand(serial: string): DeviceCommand {
  return { tool: "adb", args: ["-s", serial, "exec-out", "screencap", "-p"] };
}

/** The same screen's own pixels, for `agentPicture`: packed where the device has gzip
 * (Android 8 on), as they are where it doesn't. What screencap warns of on a phone
 * with two screens would be among them. */
export function rawScreencapCommand(serial: string): DeviceCommand {
  return {
    tool: "adb",
    args: ["-s", serial, "exec-out", "screencap 2>/dev/null | (gzip -1 2>/dev/null || cat)"],
  };
}

/** Names what's in an Android device's Downloads, the hidden files too: a copy
 * called `.env` replaces one there just the same. */
export function listDownloadsCommand(serial: string): DeviceCommand {
  return { tool: "adb", args: ["-s", serial, "shell", "ls -1A /sdcard/Download"] };
}

/** Copies a file to an Android device's Downloads under `staged`, a name of Devices' own. */
export function pushCommand(serial: string, path: string, staged: string): DeviceCommand {
  return { tool: "adb", args: ["-s", serial, "push", path, `/sdcard/Download/${staged}`] };
}

/** The exit `placeCommand` gives when `name` was taken meanwhile. */
export const NAME_TAKEN = 17;

/** Gives the staged copy its name, never over a file or into a folder that took the
 * name meanwhile: `mv -nT` then leaves the staged copy for the next name, and the
 * exit says so. A move that failed otherwise fails as itself. */
export function placeCommand(serial: string, staged: string, name: string): DeviceCommand {
  const from = shellQuote(`/sdcard/Download/${staged}`);
  const to = shellQuote(`/sdcard/Download/${name}`);
  return {
    tool: "adb",
    args: [
      "-s",
      serial,
      "shell",
      `mv -nT ${from} ${to}; if [ -e ${from} ]; then if [ -e ${to} ]; then exit ${NAME_TAKEN}; fi; exit 1; fi`,
    ],
  };
}

/** Removes a staged copy that never got its name. */
export function unstageCommand(serial: string, staged: string): DeviceCommand {
  return {
    tool: "adb",
    args: ["-s", serial, "shell", `rm -f ${shellQuote(`/sdcard/Download/${staged}`)}`],
  };
}

/** Says where a simulator's Files app keeps what's "On My iPhone". */
export function appGroupsCommand(udid: string): DeviceCommand {
  return {
    tool: "xcrun",
    args: ["simctl", "get_app_container", udid, "com.apple.DocumentsApp", "groups"],
  };
}

/** That folder, from what `appGroupsCommand` printed. */
export function parseFilesFolder(said: string): string | undefined {
  const [, folder] = /^group\.com\.apple\.FileProvider\.LocalStorage\s+(.+)$/m.exec(said) ?? [];
  return folder ? `${folder.trim()}/File Provider Storage` : undefined;
}

/** Takes a simulator's screenshot as a JPEG: a busy wallpaper makes a PNG too big
 * for an agent to be shown. */
export function jpegShotCommand(udid: string, path: string): DeviceCommand {
  return { tool: "xcrun", args: ["simctl", "io", udid, "screenshot", "--type=jpeg", path] };
}

/** An Android device's localhost is the device itself: a link to this computer's
 * localhost has its port reversed first, so it reaches the computer, as a
 * simulator's does (a dev server such as Expo's or Vite's). */
const DEFAULT_PORTS: Record<string, string | undefined> = { "http:": "80", "https:": "443" };

export function reverseCommand(screen: Screen, url: string): DeviceCommand | undefined {
  if (screen.platform !== "android") return undefined;
  const { protocol, hostname, port } = new URL(url);
  // A URL leaves out its scheme's own port: http's and https's are known.
  const effective = port || DEFAULT_PORTS[protocol];
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname) || !effective) return undefined;
  return {
    tool: "adb",
    args: ["-s", screen.serial, "reverse", `tcp:${effective}`, `tcp:${effective}`],
  };
}

export function openLinkCommand(screen: Screen, url: string): DeviceCommand {
  return screen.platform === "android"
    ? {
        tool: "adb",
        args: [
          "-s",
          screen.serial,
          "shell",
          `am start -a android.intent.action.VIEW -d ${shellQuote(url)}`,
        ],
      }
    : { tool: "xcrun", args: ["simctl", "openurl", screen.udid, url] };
}

export function readAppearanceCommand(screen: Screen): DeviceCommand {
  return screen.platform === "android"
    ? { tool: "adb", args: ["-s", screen.serial, "shell", "settings get secure ui_night_mode"] }
    : { tool: "xcrun", args: ["simctl", "ui", screen.udid, "appearance"] };
}

/** Android keeps night mode as a number (2 is dark), and answers `null`
 * until it has ever been set, which is light: a new emulator's. Its
 * automatic mode (0) says neither. simctl answers the word. */
export function parseAppearance(screen: Screen, stdout: string): Appearance | undefined {
  const said = stdout.trim();
  if (screen.platform === "android")
    return said === "2" ? "dark" : said === "1" || said === "null" ? "light" : undefined;
  return said === "dark" ? "dark" : said === "light" ? "light" : undefined;
}

export function setAppearanceCommand(screen: Screen, appearance: Appearance): DeviceCommand {
  return screen.platform === "android"
    ? {
        tool: "adb",
        args: [
          "-s",
          screen.serial,
          "shell",
          `cmd uimode night ${appearance === "dark" ? "yes" : "no"}`,
        ],
      }
    : { tool: "xcrun", args: ["simctl", "ui", screen.udid, "appearance", appearance] };
}

/** The foreground app's dev menu, for a React Native or Expo app: a menu key on
 * Android, a shake on a simulator. */
export function devMenuCommand(screen: Screen): DeviceCommand {
  return screen.platform === "android"
    ? { tool: "adb", args: ["-s", screen.serial, "shell", "input keyevent 82"] }
    : {
        tool: "xcrun",
        args: [
          "simctl",
          "spawn",
          screen.udid,
          "notifyutil",
          "-p",
          "com.apple.UIKit.SimulatorShake",
        ],
      };
}

/** What narrows a device's log to one app: Android's user ID for it, which outlives
 * its process, or a simulator's process name. Nothing, for the whole device. */
export type LogScope = { uid: string } | { process: string } | null;

/** What says an app's log scope: its entry in Android's packages, or a simulator's app info. */
export function appInfoCommand(screen: Screen, app: string): DeviceCommand {
  return screen.platform === "android"
    ? {
        tool: "adb",
        args: ["-s", screen.serial, "shell", `pm list packages -U ${shellQuote(app)}`],
      }
    : { tool: "xcrun", args: ["simctl", "appinfo", screen.udid, app] };
}

/** What `appInfoCommand` printed says of an app: its log scope, that it isn't
 * there, or nothing understood. */
export type AppInfo =
  | { readonly kind: "found"; readonly scope: NonNullable<LogScope> }
  | { readonly kind: "absent" }
  | { readonly kind: "unread" };

/** An app's log scope from what `appInfoCommand` printed. `pm` lists every
 * package whose name holds the text, so only the exact package counts, and a
 * list of others says the app isn't there. A simulator's answer without the
 * app's program says nothing either way. */
export function parseAppInfo(screen: Screen, app: string, said: string): AppInfo {
  if (screen.platform === "android") {
    for (const line of said.split(/\r?\n/).filter((each) => each.trim() !== "")) {
      const [, name, uid] = /^package:(\S+) uid:(\d+)/.exec(line.trim()) ?? [];
      if (!name || !uid) return { kind: "unread" };
      if (name === app) return { kind: "found", scope: { uid } };
    }
    return { kind: "absent" };
  }
  const process = /^\s*CFBundleExecutable = "?([^";]+)"?;\s*$/m.exec(said)?.[1];
  return process ? { kind: "found", scope: { process } } : { kind: "unread" };
}

function iosPredicate(scope: LogScope): string[] {
  if (!scope || !("process" in scope)) return [];
  const name = scope.process.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  // One app's own lines, as Android Studio's package:mine: Apple's frameworks in its
  // process log far more than it does. The whole device still has them.
  return ["--predicate", `process == "${name}" AND NOT subsystem BEGINSWITH "com.apple."`];
}

const uidArgs = (scope: LogScope) => (scope && "uid" in scope ? [`--uid=${scope.uid}`] : []);
/** Each line carries its time as epoch seconds, whatever the device's clock zone. */
const LOGCAT_FORMAT = ["-v", "threadtime", "-v", "epoch"];

/** Follows a device's log from about now, until its reader closes stdin. */
export function logStreamCommand(screen: Screen, scope: LogScope): DeviceCommand {
  return screen.platform === "android"
    ? {
        tool: "adb",
        args: ["-s", screen.serial, "logcat", ...LOGCAT_FORMAT, "-T", "1", ...uidArgs(scope)],
      }
    : {
        tool: "xcrun",
        args: [
          "simctl",
          "spawn",
          screen.udid,
          ...logStreamOwner,
          "log",
          "stream",
          "--style",
          "ndjson",
          "--level",
          "info",
          ...iosPredicate(scope),
        ],
      };
}

/** More lines than logcat's banners (`--------- beginning of main`), one for each of its buffers. */
const BANNERS_MAX = 10;

/** The part of a search the phone looks for, as every line `logMatches` passes
 * holds it: the search's longest run of ASCII without `i` and `k`, which other
 * letters (`İ`, the kelvin sign) also lower to. */
const searchOnPhone = (wanted: string) =>
  wanted.split(/[^ -hjl-~]+/).reduce((best, run) => (run.length > best.length ? run : best));
/** A shorter part is in so many lines that looking for it takes the phone longer
 * than sending them all. */
const PART_MIN = 3;

/** An app's log is cut by the phone's shell, as logcat counts back the whole
 * device's lines before it picks any out. What grep finds isn't cut there, as it
 * is more than what matches; it finds errors sooner than logcat's own filter. */
function logcatDump(scope: LogScope, keep: number, filter: LogFilter): string {
  const logcat = ["logcat", "-d", ...LOGCAT_FORMAT, ...uidArgs(scope)].join(" ");
  const wanted = searchText(filter);
  if (!filter.errors && !wanted)
    return scope ? `${logcat} | tail -n ${keep + BANNERS_MAX}` : `${logcat} -t ${keep}`;
  const part = searchOnPhone(wanted);
  const finds = [
    ...(filter.errors ? ["-aF -e ' E ' -e ' F '"] : []),
    ...(part.length >= PART_MIN ? [`-aiF -e ${shellQuote(part)}`] : []),
  ];
  // toybox's grep, as `grep` is another on Android 7 to 10, whose -i passes over
  // matches in upper case. It exits 1 when nothing matches, which is no failure.
  return [logcat, ...finds.map((find) => `{ toybox grep ${find} || [ $? -eq 1 ]; }`)].join(" | ");
}

/** The phone's last line once the whole answer is out: adb exits 0 when its
 * connection drops in the middle, and whatever happened on Android 6 and older.
 * No line of a log is this, as each starts with its time. */
export const LOGCAT_END = "end of log";

/** Reads what a device's log holds now: of Android's, at least the newest `keep`
 * lines that pass `filter`, or a simulator's last minutes, one for the whole
 * device, which logs a great deal. */
export function logDumpCommand(
  screen: Screen,
  scope: LogScope,
  keep: number,
  filter: LogFilter = {},
): DeviceCommand {
  return screen.platform === "android"
    ? {
        tool: "adb",
        args: [
          "-s",
          screen.serial,
          "shell",
          `set -o pipefail; ${logcatDump(scope, keep, filter)} && echo '${LOGCAT_END}'`,
        ],
      }
    : {
        tool: "xcrun",
        args: [
          "simctl",
          "spawn",
          screen.udid,
          "log",
          "show",
          "--last",
          scope ? "5m" : "1m",
          "--style",
          "ndjson",
          "--info",
          ...iosPredicate(scope),
        ],
      };
}
