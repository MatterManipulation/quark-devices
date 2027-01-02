// The one device list, and what the window's conveniences run on a device.
import { expect, test } from "vitest";
import { bootWaitArgs } from "../src/android/emulators.js";
import {
  appGroupsCommand,
  appInfoCommand,
  devMenuCommand,
  freeName,
  installable,
  installCommand,
  jpegShotCommand,
  logDumpCommand,
  logStreamCommand,
  NAME_TAKEN,
  openLinkCommand,
  parseAppearance,
  parseAppInfo,
  parseFilesFolder,
  parseLink,
  placeCommand,
  pushCommand,
  reverseCommand,
  setAppearanceCommand,
  shellQuote,
} from "../src/device-actions.js";
import { composeDevices, emulatorId, sessionOf } from "../src/devices.js";
import type { LogFilter } from "../src/log-lines.js";

const PHONE = { serial: "R3CN90TEST1", state: "ready", model: "SM S911B" } as const;

test("a phone, Devices' own emulator, another program's emulator and a simulator each show once, as what they are", () => {
  const list = composeDevices({
    adb: [
      PHONE,
      { serial: "emulator-5560", state: "ready", model: "sdk gphone64 arm64" },
      { serial: "emulator-5554", state: "ready", model: "sdk gphone64 x86 64" },
    ],
    emulators: [
      {
        avd: "pixel",
        name: "Android 16 phone",
        running: { serial: "emulator-5560", state: "ready" },
      },
    ],
    simulators: [
      { udid: "SIM-1", name: "iPhone 17 Pro", os: "iOS 26.0", booted: false, tablet: false },
    ],
    names: new Map([["R3CN90TEST1", "Sam's Galaxy S23"]]),
    versions: new Map([
      ["R3CN90TEST1", "Android 16"],
      ["emulator-5560", "Android 17"],
    ]),
    androidBooting: new Set(),
    booting: new Set(),
    stopping: new Set(),
  });
  expect(list).toEqual([
    {
      id: "R3CN90TEST1",
      kind: "phone",
      name: "Sam's Galaxy S23",
      detail: "Android 16",
      startable: false,
      tablet: false,
      state: "ready",
      screen: { platform: "android", serial: "R3CN90TEST1" },
    },
    {
      id: "emulator-5554",
      kind: "emulator",
      name: "sdk gphone64 x86 64",
      startable: false,
      tablet: false,
      state: "ready",
      screen: { platform: "android", serial: "emulator-5554" },
    },
    {
      id: emulatorId("pixel"),
      kind: "emulator",
      name: "Android 16 phone",
      detail: "Android 17",
      startable: true,
      tablet: false,
      state: "ready",
      screen: { platform: "android", serial: "emulator-5560" },
    },
    {
      id: "SIM-1",
      kind: "simulator",
      name: "iPhone 17 Pro",
      detail: "iOS 26.0",
      startable: true,
      tablet: false,
      state: "off",
    },
  ]);
});

test("an emulator shows as starting until it has booted and adb sees it ready", () => {
  const compose = (adbState: "ready" | "offline" | undefined, state: "starting" | "ready") =>
    composeDevices({
      adb: adbState ? [{ serial: "emulator-5560", state: adbState, model: undefined }] : [],
      emulators: [{ avd: "a", name: "A", running: { serial: "emulator-5560", state } }],
      simulators: [],
      names: new Map(),
      versions: new Map(),
      androidBooting: new Set(),
      booting: new Set(),
      stopping: new Set(),
    })[0]?.state;
  expect(compose(undefined, "starting")).toBe("starting");
  expect(compose("offline", "ready")).toBe("starting");
  expect(compose("ready", "starting")).toBe("starting");
  expect(compose("ready", "ready")).toBe("ready");
});

test("a simulator being booted shows as starting, one being stopped as stopping, a booted one as ready", () => {
  const sims = [
    { udid: "A", name: "iPhone A", os: "iOS 26.0", booted: false, tablet: false },
    { udid: "B", name: "iPad B", os: "iOS 26.0", booted: true, tablet: true },
    { udid: "C", name: "iPhone C", os: "iOS 26.0", booted: true, tablet: false },
  ];
  const list = composeDevices({
    adb: [],
    emulators: [],
    simulators: sims,
    names: new Map(),
    versions: new Map(),
    androidBooting: new Set(),
    booting: new Set(["A"]),
    stopping: new Set(["C"]),
  });
  expect(list.map((d) => [d.id, d.state])).toEqual([
    ["A", "starting"],
    ["B", "ready"],
    // Still booted while its Stop runs: it has no screen to start a capture on.
    ["C", "stopping"],
  ]);
});

test("each device has a session of its own, even when ids differ only in punctuation", () => {
  expect(sessionOf("192.168.1.2:5555")).not.toBe(sessionOf("192.168.1.2-5555"));
  expect(sessionOf("A")).toBe(sessionOf("A"));
  expect(sessionOf("A")).toMatch(/^devices-[0-9a-f]{16}$/);
});

const ANDROID = { platform: "android", serial: "emulator-5560" } as const;
const IOS = { platform: "ios", udid: "SIM-1" } as const;

test("a link reaches the Android shell as one quoted argument, whatever it holds", () => {
  const sneaky = "myapp://x'; rm -rf /sdcard; echo '";
  expect(openLinkCommand(ANDROID, sneaky).args.at(-1)).toBe(
    `am start -a android.intent.action.VIEW -d ${shellQuote(sneaky)}`,
  );
  expect(shellQuote("a'b")).toBe(`'a'\\''b'`);
  expect(openLinkCommand(IOS, "myapp://home")).toEqual({
    tool: "xcrun",
    args: ["simctl", "openurl", "SIM-1", "myapp://home"],
  });
});

test("an Android link to this computer's localhost reaches the computer; others go as they are", () => {
  expect(reverseCommand(ANDROID, "exp://127.0.0.1:8090")).toEqual({
    tool: "adb",
    args: ["-s", "emulator-5560", "reverse", "tcp:8090", "tcp:8090"],
  });
  expect(reverseCommand(ANDROID, "http://localhost:5173/a")?.args.at(-1)).toBe("tcp:5173");
  expect(reverseCommand(ANDROID, "http://localhost/")?.args.at(-1)).toBe("tcp:80");
  expect(reverseCommand(ANDROID, "exp://localhost/")).toBeUndefined();
  expect(reverseCommand(ANDROID, "https://example.com:8443")).toBeUndefined();
  expect(reverseCommand(IOS, "exp://127.0.0.1:8090")).toBeUndefined();
});

test("links take any scheme, deep links included; text that isn't one is refused", () => {
  expect(parseLink("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
  expect(parseLink(" myapp://home ")).toBe("myapp://home");
  expect(parseLink("example.com")).toBeUndefined();
  expect(parseLink("not a link")).toBeUndefined();
});

test("each platform installs its own kind of app file", () => {
  expect(installable("android", "/tmp/app-debug.apk")).toBe(true);
  expect(installable("android", "/tmp/App.app")).toBe(false);
  expect(installable("ios", "/tmp/App.app/")).toBe(true);
  expect(installable("ios", "/tmp/app.apk")).toBe(false);
  expect(installCommand(ANDROID, "/tmp/a.apk").args).toEqual([
    "-s",
    "emulator-5560",
    "install",
    "-r",
    "/tmp/a.apk",
  ]);
});

test("light or dark reads as each platform says it and sets back", () => {
  expect(parseAppearance(ANDROID, "2\n")).toBe("dark");
  expect(parseAppearance(ANDROID, "1\n")).toBe("light");
  expect(parseAppearance(IOS, "dark\n")).toBe("dark");
  expect(parseAppearance(IOS, "light")).toBe("light");
  expect(setAppearanceCommand(ANDROID, "dark").args.at(-1)).toBe("cmd uimode night yes");
  expect(setAppearanceCommand(IOS, "light").args).toEqual([
    "simctl",
    "ui",
    "SIM-1",
    "appearance",
    "light",
  ]);
});

test("an emulator adb has offline doesn't show as another device, while an offline phone does", () => {
  // Just stopped: adb still lists Devices' emulator, offline, after its record went.
  const list = composeDevices({
    adb: [
      { serial: "emulator-5560", state: "offline", model: undefined },
      { serial: "192.168.1.20:41237", state: "offline", model: undefined },
    ],
    emulators: [{ avd: "phone", name: "Android phone", running: undefined }],
    simulators: [],
    names: new Map(),
    versions: new Map(),
    androidBooting: new Set(),
    booting: new Set(),
    stopping: new Set(),
  });
  expect(list.map(({ id, name, state }) => ({ id, name, state }))).toEqual([
    // Not allowed yet, a phone tells adb no model: it isn't named by its address.
    { id: "192.168.1.20:41237", name: "Android phone", state: "offline" },
    { id: "avd:phone", name: "Android phone", state: "off" },
  ]);
});

test("a device's log narrows to an app by its user ID on Android, its process on a simulator", () => {
  expect(logStreamCommand(ANDROID, { uid: "10235" }).args.slice(2)).toEqual([
    "logcat",
    "-v",
    "threadtime",
    "-v",
    "epoch",
    "-T",
    "1",
    "--uid=10235",
  ]);
  expect(logStreamCommand(ANDROID, null).args).toEqual(expect.arrayContaining(["-T", "1"]));
  expect(logStreamCommand(ANDROID, null).args).not.toContain("--uid=10235");
  const stream = logStreamCommand(IOS, { process: 'Expo "Go"' }).args;
  expect(stream.slice(stream.indexOf("--predicate"))).toEqual([
    "--predicate",
    'process == "Expo \\"Go\\"" AND NOT subsystem BEGINSWITH "com.apple."',
  ]);
  expect(logStreamCommand(IOS, null).args).not.toContain("--predicate");
  // A read of the whole simulator reaches back less: it logs a great deal.
  expect(logDumpCommand(IOS, null, 100).args).toContain("1m");
  expect(logDumpCommand(IOS, { process: "App" }, 100).args).toContain("5m");
});

test("an Android phone picks the log lines asked for, and only those cross adb", () => {
  const dump = (scope: { uid: string } | null, filter?: LogFilter) => {
    const [shell, line] = logDumpCommand(ANDROID, scope, 100, filter).args.slice(2);
    expect(shell).toBe("shell");
    return line;
  };
  const logcat = "set -o pipefail; logcat -d -v threadtime -v epoch";
  const done = "&& echo 'end of log'";
  // Android 7 to 10 have another program as `grep`, whose -i misses "x MANAGER" for "manager".
  const found = (find: string) => `{ toybox grep ${find} || [ $? -eq 1 ]; }`;
  const errors = found("-aF -e ' E ' -e ' F '");
  expect(dump(null)).toBe(`${logcat} -t 100 ${done}`);
  expect(dump(null, { search: "  ", errors: false })).toBe(dump(null));
  // logcat's own count is of the whole device's lines, before any are picked out.
  expect(dump({ uid: "1" })).toBe(`${logcat} --uid=1 | tail -n 110 ${done}`);
  // What the phone finds on the phone may be more than what matches, so it isn't cut there.
  expect(dump(null, { errors: true })).toBe(`${logcat} | ${errors} ${done}`);
  expect(dump({ uid: "1" }, { errors: true, search: " It's $(HOT); " })).toBe(
    `${logcat} --uid=1 | ${errors} | ${found("-aiF -e 't'\\''s $(hot);'")} ${done}`,
  );
  // Too little to look for there: every line crosses, and is matched here.
  for (const search of ["Kiki", "on"]) expect(dump(null, { search })).toBe(`${logcat} ${done}`);
});

test("the phone's search finds every line that matches, whatever letters lower to ASCII", () => {
  const sought = (search: string) =>
    /grep -aiF -e '(.*)' /.exec(
      logDumpCommand(ANDROID, null, 1, { search }).args.at(-1) ?? "",
    )?.[1];
  expect(sought("ActivityTaskManager")).toBe("manager");
  expect(sought("größer Fehler")).toBe("er fehler");
  for (let code = 0x80; code <= 0x10ffff; code += 1)
    for (const letter of String.fromCodePoint(code).toLowerCase())
      if (letter < "\x80") expect(sought(`abc${letter}def`)).toBe("abc");
});

test("an app's scope comes from what the device prints, for exactly that app", () => {
  expect(appInfoCommand(ANDROID, "it's").args.at(-1)).toBe(`pm list packages -U 'it'\\''s'`);
  expect(
    parseAppInfo(
      ANDROID,
      "host.exp.exponent",
      "package:host.exp.exponent.other uid:10001\r\npackage:host.exp.exponent uid:10235\r\n",
    ),
  ).toEqual({ kind: "found", scope: { uid: "10235" } });
  expect(
    parseAppInfo(
      IOS,
      "host.exp.Exponent",
      '{\n    CFBundleDisplayName = "Expo Go";\n    CFBundleExecutable = "Expo Go";\n}\n',
    ),
  ).toEqual({ kind: "found", scope: { process: "Expo Go" } });
  expect(parseAppInfo(IOS, "com.app", "{\n    CFBundleExecutable = App;\n}\n")).toEqual({
    kind: "found",
    scope: { process: "App" },
  });
});

test("an app is said to be missing only when the device's list says so", () => {
  // pm lists every package whose name holds the text: none is exactly it.
  expect(parseAppInfo(ANDROID, "com.app", "package:com.app.other uid:10001\n")).toEqual({
    kind: "absent",
  });
  expect(parseAppInfo(ANDROID, "com.app", "")).toEqual({ kind: "absent" });
  // What isn't understood is a lookup that failed, not a missing app.
  expect(parseAppInfo(ANDROID, "com.app", "Error: unknown option -U\n")).toEqual({
    kind: "unread",
  });
  expect(parseAppInfo(IOS, "com.app", "An error was encountered")).toEqual({ kind: "unread" });
});

test("the dev menu is a menu key on Android and a shake on a simulator", () => {
  expect(devMenuCommand(ANDROID).args.at(-1)).toBe("input keyevent 82");
  expect(devMenuCommand(IOS).args).toContain("com.apple.UIKit.SimulatorShake");
});

test("a file goes to Android's Downloads, or the Files app's own folder on a simulator", () => {
  expect(pushCommand("emulator-5560", "/tmp/my notes.txt", "my notes.txt").args).toEqual([
    "-s",
    "emulator-5560",
    "push",
    "/tmp/my notes.txt",
    "/sdcard/Download/my notes.txt",
  ]);
  expect(appGroupsCommand("SIM-1").args).toContain("com.apple.DocumentsApp");
  expect(
    parseFilesFolder(
      "group.com.apple.DocumentManager\t/sim/AppGroup/1A00\ngroup.com.apple.FileProvider.LocalStorage\t/sim/AppGroup/635A\ngroup.com.apple.tipsnext\t/sim/AppGroup/A452\n",
    ),
  ).toBe("/sim/AppGroup/635A/File Provider Storage");
  expect(parseFilesFolder("group.com.apple.tipsnext\t/sim/AppGroup/A452\n")).toBeUndefined();
});

test("a simulator's screenshot for an agent is a JPEG", () => {
  expect(jpegShotCommand("SIM-1", "/tmp/shot.jpeg").args).toEqual([
    "simctl",
    "io",
    "SIM-1",
    "screenshot",
    "--type=jpeg",
    "/tmp/shot.jpeg",
  ]);
});

test("a copied file never replaces one already there", () => {
  expect(freeName("report.pdf", ["other.pdf"])).toBe("report.pdf");
  expect(freeName("report.pdf", ["report.pdf"])).toBe("report 2.pdf");
  expect(freeName("report.pdf", ["report.pdf", "report 2.pdf"])).toBe("report 3.pdf");
  expect(freeName("report.pdf", ["REPORT.PDF"])).toBe("report 2.pdf");
  expect(freeName("notes", ["notes"])).toBe("notes 2");
  expect(freeName(".env", [".env"])).toBe(".env 2");
});

test("a copy takes its name only if it's still free, keeping the staged copy for the next name", () => {
  const [, , , script] = placeCommand("R5CW1", ".devices-copy-1", "it's.pdf").args;
  const from = "'/sdcard/Download/.devices-copy-1'";
  const to = "'/sdcard/Download/it'\\''s.pdf'";
  expect(script).toBe(
    `mv -nT ${from} ${to}; if [ -e ${from} ]; then if [ -e ${to} ]; then exit ${NAME_TAKEN}; fi; exit 1; fi`,
  );
});

test("a boot's storage check writes and removes only a file of its own", () => {
  const script = bootWaitArgs("emulator-5554", ".devices-ready-1").at(-1) ?? "";
  expect(script).toContain("touch '/sdcard/Download/.devices-ready-1'");
  expect(script).toContain("rm -f '/sdcard/Download/.devices-ready-1'");
});

test("an unreadable appearance is unknown, rather than assumed light", () => {
  for (const said of ["", "0\n", "3\n", "Permission denied\n"])
    expect(parseAppearance(ANDROID, said)).toBeUndefined();
  expect(parseAppearance(IOS, "unknown\n")).toBeUndefined();
});

test("an Android whose night mode was never set is light", () => {
  // What a new emulator answers until someone changes its theme.
  expect(parseAppearance(ANDROID, "null\n")).toBe("light");
});
