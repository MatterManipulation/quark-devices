// What agent-device's own client makes of the arguments Devices builds: its
// shipped parser, run against a stand-in daemon that records each request and
// answers nothing it understands, so the client then ends by itself.
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { commandAnswer, commandArgs, commandSaid } from "../src/agent-device.js";
import { agentDeviceClient } from "./agent-device-client.js";

const ANDROID = { platform: "android", serial: "emulator-5560", session: "devices-a" } as const;

const sent = async (args: readonly string[]) => {
  const { sent } = await agentDeviceClient(args);
  if (!sent) throw new Error("agent-device sent its daemon nothing");
  return sent;
};

const built = (args: readonly string[]) => {
  const result = commandArgs(ANDROID, args);
  if (!("args" in result)) throw new Error(result.refused);
  return result.args;
};

test("text after -- is text, and the device and session stay Devices'", async () => {
  // -v would be agent-device's verbose flag anywhere else.
  const typed = await sent(built(["type", "--", "-5", "-v"]));
  expect(typed).toMatchObject({
    command: "type",
    session: "devices-a",
    positionals: ["-5 -v"],
    flags: { platform: "android", serial: "emulator-5560", session: "devices-a" },
  });
});

test("launch opens with the real keyboard, on Devices' device", async () => {
  const launched = await sent(built(["launch", "com.example.app"]));
  expect(launched.flags).toMatchObject({ serial: "emulator-5560", testIme: false });
});

test("the skill's batch reaches the daemon, its element a selector", async () => {
  const skill = await readFile(new URL("../skills/devices/SKILL.md", import.meta.url), "utf8");
  const steps = /batch --steps '(\[.*?\])'/.exec(skill)?.[1] ?? "";
  expect((await sent(built(["batch", "--steps", steps]))).flags.batchSteps).toEqual([
    {
      command: "press",
      positionals: ['label="Save"'],
      flags: { platform: "android", settle: true },
    },
  ]);
});

test("commands new in 0.21.42 run on Devices' device, in its session", async () => {
  for (const command of ["audit", "shake"])
    expect(await sent(built([command]))).toMatchObject({
      command,
      session: "devices-a",
      flags: { platform: "android", serial: "emulator-5560", session: "devices-a" },
    });
});

test("a press whose settled screen is as it was says so; one that changed it doesn't", async () => {
  const answer = async (command: string, additions: number) => {
    const args = [command, "@e3", ...(command === "fill" ? ["Ada"] : []), "--settle"];
    const { printed } = await agentDeviceClient(built(args), {
      message: "Tapped (540, 1200)",
      settle: {
        settled: true,
        waitedMs: 512,
        diff: {
          summary: { additions, removals: 0, unchanged: 48 },
          lines: additions ? [{ kind: "added", text: '@e9 [text] "Saved"', ref: "e9" }] : [],
        },
        tail: [{ ref: "e3", role: "button", label: "Save" }],
      },
    });
    return commandAnswer(args, printed);
  };
  expect(await answer("press", 0)).toContain("Nothing changed");
  expect((await answer("press", 0)).startsWith("Tapped (540, 1200)\n")).toBe(true);
  expect(await answer("tap", 0)).toContain("Nothing changed");
  expect(await answer("long-press", 0)).toContain("Nothing changed");
  expect(await answer("press", 1)).not.toContain("Nothing changed");
  // Text filled over the same text leaves the tree as it was: nothing to press again.
  expect(await answer("fill", 0)).not.toContain("Nothing changed");
});

test("an error agent-device prints first and last is answered once", async () => {
  // The stand-in daemon answers nothing it understands: a failure of the client's own.
  const { printed, failed } = await agentDeviceClient(built(["press", "@e3"]));
  const [line = ""] = failed.split("\n");
  expect(line).toMatch(/^Error \(/);
  expect(failed.split(line)).toHaveLength(3);
  const said = commandSaid({ stdout: printed, stderr: failed });
  expect(said.split(line)).toHaveLength(2);
  expect(said.trimEnd()).toBe(failed.trimEnd().slice(0, -line.length).trimEnd());
});
