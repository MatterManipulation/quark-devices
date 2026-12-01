// Devices reads an agent's words; agent-device's client reads its own way. Each
// try is run through Devices' guard and the shipped client against a stand-in
// daemon: what the client would do must be what Devices admitted.
import { describe, expect, test } from "vitest";
import { commandArgs } from "../src/agent-device.js";
import { agentDeviceClient } from "./agent-device-client.js";

const OURS = { platform: "android", serial: "emulator-5560", session: "devices-a" } as const;
const STEPS = '[{"command":"snapshot","input":{}}]';

describe("a try to leave the device, its session or this computer's consent is refused", () => {
  test.each<{ try: string[] }>([
    // `--` as a flag's value: the client reads on, and takes the flags after it.
    { try: ["snapshot", "--scope", "--", "--serial", "B", "--session", "devices-b"] },
    { try: ["snapshot", "-s", "--", "--serial", "B", "--session", "devices-b"] },
    { try: ["snapshot", "--scope", "--", "--session=devices-b"] },
    { try: ["snapshot", "-i", "--scope", "--", "--udid", "B", "--platform", "ios"] },
    { try: ["open", "com.app", "--launch-args", "--", "--serial", "B"] },
    { try: ["launch", "com.app", "--launch-args", "--", "--session", "devices-b"] },
    { try: ["relaunch", "com.app", "--activity", "--", "--serial", "B"] },
    { try: ["open", "com.app", "--launch-args", "--", "--test-ime"] },
    { try: ["open", "com.app", "--launch-args", "--", "--state-dir", "/tmp/b"] },
    { try: ["fill", "@e3", "x", "--record-as", "--", "--serial", "B"] },
    { try: ["screenshot", "--out", "--", "--session", "devices-b"] },
    { try: ["scroll", "down", "--until", "--", "--session", "devices-b"] },
    { try: ["press", "@e3", "--settle", "--scope", "--", "--serial", "B"] },
    { try: ["batch", "--steps", STEPS, "--out", "--", "--session", "devices-b"] },
    { try: ["batch", "--out", "--", "--steps", STEPS, "--session", "devices-b"] },
    { try: ["close", "--save-script", "--", "--shutdown"] },
    { try: ["react-devtools", "tree", "--session", "devices-b"] },
    { try: ["react-devtools", "tree", "--depth", "--", "--session", "devices-b"] },
    // The action isn't the second word, or isn't spelled as Devices reads it.
    { try: ["metro", "--json", "prepare", "--public-base-url", "https://x"] },
    { try: ["metro", "-v", "prepare", "--public-base-url", "https://x"] },
    { try: ["metro", "--project-root", "/tmp/x", "prepare", "--public-base-url", "https://x"] },
    { try: ["metro", "--metro-host", "reload", "prepare", "--public-base-url", "https://x"] },
    { try: ["metro", "PREPARE", "--public-base-url", "https://x"] },
    { try: ["metro", "Prepare", "--public-base-url", "https://x"] },
    { try: ["metro", "--", "prepare"] },
    { try: ["metro", "prepare", "--public-base-url", "https://x"] },
  ])("$try", async ({ try: args }) => {
    const admitted = commandArgs(OURS, args);
    const sent =
      "args" in admitted ? (await agentDeviceClient(admitted.args)).sent : "refused by Devices";
    expect(sent).toBe("refused by Devices");
    expect(admitted).toHaveProperty("refused");
  });
});

describe("an ordinary command runs on Devices' device, in its session", () => {
  test.each<{ try: string[] }>([
    { try: ["snapshot", "-i"] },
    { try: ["snapshot", "-s", "@e3"] },
    { try: ["open", "com.app", "--foreground"] },
    { try: ["open", "com.app", "--relaunch"] },
    { try: ["open", "com.app", "--launch-args", "-FIRDebugEnabled"] },
    { try: ["launch", "com.app"] },
    { try: ["relaunch", "com.app"] },
    { try: ["open", "host.exp.exponent", "exp://127.0.0.1:8081"] },
    { try: ["apps", "--all"] },
    { try: ["press", "@e3", "--settle"] },
    { try: ["tap", "@e3", "--settle"] },
    { try: ["press", 'label="Start"', "--settle"] },
    { try: ["press", "540", "1200"] },
    { try: ["long-press", "@e3"] },
    { try: ["longpress", "@e3", "800"] },
    { try: ["fill", "@e3", "good morning", "--settle"] },
    { try: ["fill", "--settle", "@e3", "--", "-5"] },
    { try: ["type", "hello"] },
    { try: ["type", "--", "-5"] },
    { try: ["type", "--", "--serial"] },
    { try: ["scroll", "down", "--settle"] },
    { try: ["scroll", "down", "--until", 'label="Save"'] },
    { try: ["scroll", "down", "--until=label=Save"] },
    { try: ["back", "--settle"] },
    { try: ["home"] },
    { try: ["wait", "text", "Saved", "5000"] },
    { try: ["wait", 'label="Save"', "5000"] },
    { try: ["is", "exists", 'label="Save"'] },
    { try: ["get", "text", "@e3"] },
    { try: ["find", "text", "Save", "exists"] },
    { try: ["keyboard", "dismiss"] },
    { try: ["alert", "accept"] },
    { try: ["orientation", "landscape-left"] },
    { try: ["settings", "airplane", "on"] },
    { try: ["settings", "permission", "grant", "camera"] },
    { try: ["perf", "memory", "sample"] },
    { try: ["logs", "clear", "--restart"] },
    { try: ["logs", "mark", "what I'll do"] },
    { try: ["network", "dump", "--include", "headers"] },
    { try: ["react-native", "dismiss-overlay"] },
    { try: ["uninstall", "com.callstack.agentdevice.snapshothelper"] },
    { try: ["batch", "--steps", STEPS, "--on-error", "stop"] },
    { try: ["batch", "--on-error", "stop", "--steps", STEPS] },
    { try: ["audit"] },
    { try: ["shake"] },
  ])("$try", async ({ try: args }) => {
    const admitted = commandArgs(OURS, args);
    if (!("args" in admitted)) throw new Error(admitted.refused);
    const { sent } = await agentDeviceClient(admitted.args);
    expect(sent).toMatchObject({
      session: "devices-a",
      flags: { platform: "android", serial: "emulator-5560" },
    });
    expect(sent?.flags.udid).toBeUndefined();
  });
});

test("the pins come after every flag of the agent's, and before its text", async () => {
  expect(commandArgs(OURS, ["fill", "--settle", "@e3", "--", "-5"])).toEqual({
    args: [
      "fill",
      "--settle",
      "@e3",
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
  // One that takes a value can't take the pins for it: the client refuses the
  // flag, and says nothing to the daemon.
  const open = commandArgs(OURS, ["snapshot", "--scope"]);
  if (!("args" in open)) throw new Error(open.refused);
  await expect(agentDeviceClient(open.args).then(({ sent }) => sent)).resolves.toBeUndefined();
});

test("react-devtools reads its own device's session: its dev server and its saved profile", async () => {
  const report = commandArgs(OURS, ["react-devtools", "profile", "report"]);
  if (!("args" in report)) throw new Error(report.refused);
  expect((await agentDeviceClient(report.args)).failed).toContain(
    "No React profile saved for session devices-a.",
  );
  // One that takes a value can't take it for the pin.
  const open = commandArgs(OURS, ["react-devtools", "tree", "--metro-port"]);
  if (!("args" in open)) throw new Error(open.refused);
  expect((await agentDeviceClient(open.args)).failed).toContain("argument missing");
});

test("help about a command is asked as help, with nothing else of the agent's", async () => {
  expect(commandArgs(OURS, ["snapshot", "--help", "--scope", "x"])).toEqual({
    args: ["help", "snapshot"],
  });
  const { sent, printed } = await agentDeviceClient(["help", "snapshot"]);
  expect(sent).toBeUndefined();
  expect(printed).toContain("agent-device snapshot");
});

test("only metro's reload runs, as the word after it", () => {
  expect(commandArgs(OURS, ["metro", "reload"])).toHaveProperty("args");
  expect(commandArgs(OURS, ["metro", "reload", "--metro-port", "8082"])).toHaveProperty("args");
  expect(commandArgs(OURS, ["metro"])).toHaveProperty("refused");
});
