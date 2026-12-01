// Simulators from simctl, emulator ports, agent-device's pinned commands, and
// the hub's startup line.
import { expect, test } from "vitest";
import { commandArgs, commandOutput } from "../src/agent-device.js";
import { emulatorArgs, freePort } from "../src/android/emulators.js";
import { parseSimulators } from "../src/apple/simulators.js";
import { deviceLines } from "../src/devices.js";
import { readyLine } from "../src/hub.js";

// The shape `xcrun simctl list -j devices available` prints (Apple's documented
// keys); not captured from a real Xcode: the Mac this was written on has none.
const SIMCTL = JSON.stringify({
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-18-6": [
      {
        udid: "OLD-1",
        name: "iPhone 16",
        state: "Shutdown",
        isAvailable: true,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16",
      },
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-0": [
      {
        udid: "NEW-1",
        name: "iPhone 17 Pro",
        state: "Booted",
        isAvailable: true,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
      },
      {
        udid: "NEW-2",
        name: "iPad Air 11-inch (M3)",
        state: "Shutdown",
        isAvailable: true,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Air-11-inch-M3",
      },
      {
        udid: "GONE",
        name: "iPhone 17",
        state: "Shutdown",
        isAvailable: false,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      },
    ],
    "com.apple.CoreSimulator.SimRuntime.watchOS-26-0": [
      {
        udid: "WATCH",
        name: "Apple Watch Series 11",
        state: "Shutdown",
        isAvailable: true,
        deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11-46mm",
      },
    ],
  },
});

test("simulators are the available iPhones and iPads, newest iOS first", () => {
  expect(parseSimulators(SIMCTL)).toEqual([
    { udid: "NEW-1", name: "iPhone 17 Pro", os: "iOS 26.0", booted: true, tablet: false },
    { udid: "NEW-2", name: "iPad Air 11-inch (M3)", os: "iOS 26.0", booted: false, tablet: true },
    { udid: "OLD-1", name: "iPhone 16", os: "iOS 18.6", booted: false, tablet: false },
  ]);
});

test("an emulator gets the first even console port whose pair is free", () => {
  expect(freePort(new Set())).toBe(5560);
  expect(freePort(new Set([5560]))).toBe(5562);
  expect(freePort(new Set([5563]))).toBe(5560);
  expect(freePort(new Set([5561]))).toBe(5562);
});

const ANDROID = { platform: "android", serial: "emulator-5560", session: "devices-a" } as const;

test("an agent's command runs on its device, in that device's session", () => {
  // After what the agent passes, so nothing of its own comes after them.
  expect(commandArgs(ANDROID, ["press", "@e3", "--settle"])).toEqual({
    args: [
      "press",
      "@e3",
      "--settle",
      "--platform",
      "android",
      "--serial",
      "emulator-5560",
      "--session",
      "devices-a",
    ],
  });
  expect(
    commandArgs({ platform: "ios", udid: "NEW-1", session: "devices-b" }, ["snapshot", "-i"]),
  ).toEqual({
    args: ["snapshot", "-i", "--platform", "ios", "--udid", "NEW-1", "--session", "devices-b"],
  });
  // Text that starts with a dash goes after --, and the pins stay pins.
  expect(commandArgs(ANDROID, ["type", "--", "-5"])).toEqual({
    args: [
      "type",
      "--platform",
      "android",
      "--serial",
      "emulator-5560",
      "--session",
      "devices-a",
      "--",
      "-5",
    ],
  });
  // react-devtools takes every device flag as text, and reaches the app through
  // its dev server, not a device: it gets the session alone.
  expect(commandArgs(ANDROID, ["react-devtools", "tree"])).toEqual({
    args: ["react-devtools", "tree", "--session", "devices-a"],
  });
});

test("help about agent-device itself runs without a device", () => {
  expect(commandArgs(ANDROID, ["help"])).toEqual({ args: ["help"] });
  expect(commandArgs(ANDROID, ["help", "fill"])).toEqual({ args: ["help", "fill"] });
  expect(commandArgs(ANDROID, ["fill", "--help"])).toEqual({ args: ["help", "fill"] });
  // After `--` it is text to type, not a flag: the command keeps its device and session.
  expect(commandArgs(ANDROID, ["type", "--", "--help"])).toEqual({
    args: [
      "type",
      "--platform",
      "android",
      "--serial",
      "emulator-5560",
      "--session",
      "devices-a",
      "--",
      "--help",
    ],
  });
});

const IOS = { platform: "ios", udid: "SIM-1", session: "s" } as const;
/** The steps a batch's arguments carry, as agent-device reads them. */
const stepsOf = (built: ReturnType<typeof commandArgs>) =>
  "args" in built ? JSON.parse(built.args[built.args.indexOf("--steps") + 1] ?? "") : undefined;

test("commands that would change Devices' connection, device or session are refused", () => {
  expect(commandArgs(ANDROID, ["daemon", "stop"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["connect", "proxy"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["snapshot", "--serial", "other"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["snapshot", "--state-dir=/tmp/x"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, [])).toHaveProperty("refused");
  // Flags before the command would hide it from the check.
  expect(commandArgs(ANDROID, ["--json", "shutdown"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["batch", "--steps", '[{"command":"boot"}]'])).toHaveProperty(
    "refused",
  );
  expect(commandArgs(ANDROID, ["proxy"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["BOOT"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["Shutdown"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["close", "--shutdown"])).toMatchObject({
    refused: "Devices stops devices itself, so --shutdown isn't taken: use stop.",
  });
  // Every other way agent-device has to pick a device, a session or a runner.
  for (const flag of [
    "--ios-simulator-device-set",
    "--ios-xctestrun-file",
    "--ios-xctest-derived-data-path",
    "--ios-xctest-env-dir",
    "--android-device-allowlist",
    "--session-lock",
    "--session-isolation",
    "--session-locked",
    "--session-lock-conflicts",
    // The device a proxy would lease.
    "--os",
    "--image-tag",
    "--device-mode",
    "--device-baseline",
    "--physical",
  ])
    expect(commandArgs(ANDROID, ["snapshot", flag, "x"]), flag).toHaveProperty("refused");
  // A hold of agent-device's own would shut every agent out of the device.
  expect(commandArgs(ANDROID, ["takeover", "hold"])).toMatchObject({
    refused: "Devices keeps who has a device itself, so takeover isn't available.",
  });
  expect(commandArgs(ANDROID, ["batch", "--steps", '[{"command":"takeover"}]'])).toHaveProperty(
    "refused",
  );
});

test("nothing an agent runs downloads or installs on this computer", () => {
  expect(commandArgs(ANDROID, ["cdp", "targets"])).toMatchObject({
    refused:
      "cdp isn't available: it downloads a program onto this computer. For a React Native app, use react-devtools, and logs for its log.",
  });
  expect(commandArgs(ANDROID, ["metro", "prepare"])).toMatchObject({
    refused:
      "metro prepare isn't available: it installs the project's packages and starts its dev server on this computer. Start the dev server with the project's own command, then use metro reload.",
  });
  expect(commandArgs(ANDROID, ["metro", "reload"])).toHaveProperty("args");
  expect(commandArgs(ANDROID, ["install-from-source", "--url", "https://x"])).toMatchObject({
    refused:
      "install-from-source isn't available: it downloads builds onto this computer. Build or download the app yourself, then use install <path>.",
  });
  expect(commandArgs(ANDROID, ["web", "setup"])).toHaveProperty("refused");
  for (const step of ['[{"command":"cdp"}]', '[{"command":"metro","input":{"action":"prepare"}}]'])
    expect(commandArgs(ANDROID, ["batch", "--steps", step]), step).toHaveProperty("refused");
});

test("a batch runs inline, each step checked as its command would be alone", () => {
  const steps = [
    { command: "press", input: { ref: "@e12", settle: true } },
    { command: "fill", input: { ref: "@e3", text: "142.5" } },
  ];
  const allowed = commandArgs(ANDROID, [
    "batch",
    "--steps",
    JSON.stringify(steps),
    "--on-error",
    "stop",
  ]);
  expect(allowed).toHaveProperty("args");
  if (!("args" in allowed)) return;
  expect(stepsOf(allowed)).toEqual(steps);
  expect(allowed.args).toEqual(
    expect.arrayContaining(["--on-error", "stop", "--serial", ANDROID.serial, "--session"]),
  );
  for (const refused of [
    '[{"command":"shutdown"}]',
    // agent-device trims and lowers a step's command: these would reach it unchecked.
    '[{"command":"BOOT"}]',
    '[{"command":" shutdown "}]',
    '[{"command":"OPEN","input":{}}]',
    '[{"command":"replay"}]',
    '[{"command":"batch","input":{}}]',
    // A device's selection, however deep, stays Devices'.
    '[{"command":"press","input":{"serial":"other"}}]',
    '[{"command":"press","input":{"deep":[{"udid":"other"}]}}]',
    '[{"command":"close","input":{"shutdown":true}}]',
    '[{"command":"open","input":{"testIme":true}}]',
    '[{"command":"press","input":{"deviceTarget":"tablet"}}]',
    '[{"command":"snapshot","input":{"target":"tv"}}]',
    '[{"command":"open","input":{"app":"com.app","osVersion":"18"}}]',
    '[{"command":"open","input":{"app":"com.app","imageTag":"google_apis"}}]',
    '[{"command":"open","input":{"app":"com.app","deviceMode":"slim"}}]',
    '[{"command":"open","input":{"app":"com.app","deviceBaseline":"clean"}}]',
    '[{"command":"open","input":{"app":"com.app","physical":true}}]',
    '[{"command":"press","input":{"iosSimulatorDeviceSet":"/x"}}]',
    '[{"command":"press","input":{"iosXctestrunFile":"/x"}}]',
    '[{"command":"press","input":{"androidDeviceAllowlist":"x"}}]',
    '[{"command":"press","runtime":{"platform":"ios"},"input":{}}]',
    "not json",
    "[]",
    '{"command":"press"}',
    '[{"input":{}}]',
    JSON.stringify(Array.from({ length: 51 }, () => ({ command: "snapshot" }))),
  ])
    expect(commandArgs(ANDROID, ["batch", "--steps", refused]), refused).toHaveProperty("refused");
  // How a step named its element before agent-device 0.21.42, which now picks a kind of device.
  expect(
    commandArgs(ANDROID, [
      "batch",
      "--steps",
      '[{"command":"press","input":{"target":{"kind":"ref","ref":"@e12"}}}]',
    ]),
  ).toMatchObject({
    refused:
      "target isn't taken: name a step's element in its input with selector, ref, or x and y. Devices picks the device from id.",
  });
  // Steps in a file are steps Devices can't read.
  expect(commandArgs(ANDROID, ["batch", "--steps-file", "./steps.json"])).toHaveProperty("refused");
  expect(
    commandArgs(ANDROID, ["batch", "--steps", "[]", "--steps-file", "./steps.json"]),
  ).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["batch"])).toHaveProperty("refused");
});

test("an Android device keeps its real keyboard, whichever way an app opens", () => {
  expect(commandArgs(ANDROID, ["open", "com.app"])).toMatchObject({
    args: expect.arrayContaining(["--no-test-ime"]),
  });
  expect(commandArgs(ANDROID, ["open", "com.app", "--test-ime"])).toHaveProperty("refused");
  expect(commandArgs(ANDROID, ["press", "@e1"])).not.toMatchObject({
    args: expect.arrayContaining(["--no-test-ime"]),
  });
  expect(commandArgs(IOS, ["open", "com.app"])).not.toMatchObject({
    args: expect.arrayContaining(["--no-test-ime"]),
  });
  const batch = commandArgs(ANDROID, [
    "batch",
    "--steps",
    '[{"command":"open","input":{"app":"com.app"}}]',
  ]);
  expect(stepsOf(batch)).toEqual([{ command: "open", input: { app: "com.app", testIme: false } }]);
  // launch and relaunch are open by other names.
  for (const command of ["launch", "relaunch"]) {
    expect(commandArgs(ANDROID, [command, "com.app"]), command).toMatchObject({
      args: expect.arrayContaining(["--no-test-ime"]),
    });
    const step = commandArgs(ANDROID, [
      "batch",
      "--steps",
      JSON.stringify([{ command, input: { app: "com.app" } }]),
    ]);
    expect(stepsOf(step), command).toEqual([
      { command, input: { app: "com.app", testIme: false } },
    ]);
  }
});

test("the hub's startup line gives its port and token", () => {
  expect(readyLine("  Local:   http://localhost:3401/?token=Hub-Token_For-Tests1")).toEqual({
    port: 3401,
    token: "Hub-Token_For-Tests1",
  });
  expect(readyLine("Expo Device Hub ready")).toBeUndefined();
});

test("a command's long output stops at a whole line, saying how to read the rest", () => {
  expect(commandOutput("short")).toBe("short");
  const long = Array.from({ length: 2000 }, (_, n) => `@e${n} [text] "a line of the screen"`).join(
    "\n",
  );
  const cut = commandOutput(long).split("\n");
  expect(commandOutput(long).length).toBeLessThanOrEqual(24_000);
  expect(cut.at(-2)).toMatch(/^@e\d+ \[text\] "a line of the screen"$/);
  expect(cut.at(-1)).toContain("snapshot -i");
  // It's bytes that fill a limit: these are three each.
  const wide = Array.from({ length: 2000 }, () => "画面の行です。".repeat(4)).join("\n");
  expect(Buffer.byteLength(commandOutput(wide))).toBeLessThanOrEqual(24_000);
  // Lines that fill the 24 KB exactly leave the notice room within it.
  const full = Array.from({ length: 300 }, () => "x".repeat(99)).join("\n");
  expect(Buffer.byteLength(commandOutput(full))).toBeLessThanOrEqual(24_000);
  expect(commandOutput(full).split("\n").at(-1)).toContain("snapshot -i");
});

test("an agent's device list is a line each, saying what it acts on", () => {
  expect(
    deviceLines([
      { id: "RFCW", kind: "phone", name: "My S23", detail: "Android 16", state: "unauthorized" },
      { id: "avd:phone", kind: "emulator", name: "Android phone", state: "off" },
    ]),
  ).toBe("phone RFCW My S23 (Android 16): unauthorized\nemulator avd:phone Android phone: off");
  expect(deviceLines([])).toBe("No devices.");
});

test("an emulator boots fresh, since quick boot rolls back what wasn't saved by a Stop", () => {
  // Seen on a device: apps installed since the last Stop went when Matter quit.
  expect(emulatorArgs("phone", 5560)).toContain("-no-snapshot");
});
