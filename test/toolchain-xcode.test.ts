import { readFileSync } from "node:fs";
import * as disk from "node:fs/promises";
import { tmpdir } from "node:os";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../src/programs.js";
import {
  availableIosRuntimes,
  downloadIos,
  XCODE_APP,
  xcodeState,
} from "../src/toolchain/xcode.js";

vi.mock("node:fs/promises", { spy: true });

// simctl's own layout: this Mac has no Xcode to capture it from, so it is
// written after the fields the hub's parser reads (platform, isAvailable).
const RUNTIMES = readFileSync(new URL("./fixtures/simctl-runtimes.json", import.meta.url), "utf8");
const NO_IOS = JSON.stringify({ runtimes: [] });

type Answer = { code: number | null; stdout?: string; stderr?: string };

/** A Run answering by program, recording what was run. */
function apple(answers: Record<string, Answer>): { run: Run<never>; ran: string[] } {
  const ran: string[] = [];
  return {
    ran,
    run: (file, args) =>
      Effect.sync(() => {
        ran.push(file);
        const answer = answers[file];
        if (!answer) throw new Error(`${file} ${args.join(" ")} wasn't expected`);
        return { code: answer.code, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" };
      }),
  };
}
const SELECT = "/usr/bin/xcode-select";
const XCODEBUILD = "/usr/bin/xcodebuild";
const XCRUN = "/usr/bin/xcrun";
const BETA = "/Applications/Xcode-beta.app";
const noFolder = () => Effect.succeed(false);
const hasXcode = (path: string) => Effect.succeed(path === XCODE_APP);

describe("availableIosRuntimes", () => {
  it("lists only iOS runtimes simctl can use", () => {
    expect(availableIosRuntimes(RUNTIMES)).toEqual([
      {
        identifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-1",
        name: "iOS 26.1",
        version: "26.1",
      },
    ]);
    expect(availableIosRuntimes(NO_IOS)).toEqual([]);
  });

  it("answers nothing for output that isn't simctl's list", () => {
    expect(availableIosRuntimes("xcrun: error: unable to find utility")).toBeUndefined();
    expect(availableIosRuntimes(JSON.stringify({ devices: {} }))).toBeUndefined();
  });
});

describe("xcodeState", () => {
  it("finds no Xcode without asking Apple's other tools, which would offer to install some", async () => {
    const { run, ran } = apple({
      [SELECT]: { code: 2, stderr: "unable to get active developer directory" },
    });
    expect(await Effect.runPromise(xcodeState(run, noFolder))).toEqual({ kind: "none" });
    expect(ran).toEqual([SELECT]);
  });

  it("tells an installed Xcode the Mac doesn't use from none", async () => {
    const clt = { [SELECT]: { code: 0, stdout: "/Library/Developer/CommandLineTools\n" } };
    expect(await Effect.runPromise(xcodeState(apple(clt).run, noFolder))).toEqual({ kind: "none" });
    expect(await Effect.runPromise(xcodeState(apple(clt).run, hasXcode))).toEqual({
      kind: "not-selected",
      app: XCODE_APP,
    });
  });

  it("needs Xcode's first launch while its check exits non-zero", async () => {
    const { run } = apple({
      [SELECT]: { code: 0, stdout: `${BETA}/Contents/Developer\n` },
      [XCODEBUILD]: { code: 69 },
    });
    expect(await Effect.runPromise(xcodeState(run, noFolder))).toEqual({
      kind: "first-launch",
      app: BETA,
    });
  });

  it("is ready with an iOS runtime, and needs one without", async () => {
    const answers = (stdout: string) => ({
      [SELECT]: { code: 0, stdout: `${BETA}/Contents/Developer\n` },
      [XCODEBUILD]: { code: 0 },
      [XCRUN]: { code: 0, stdout },
    });
    expect(await Effect.runPromise(xcodeState(apple(answers(RUNTIMES)).run, noFolder))).toEqual({
      kind: "ready",
      app: BETA,
    });
    expect(await Effect.runPromise(xcodeState(apple(answers(NO_IOS)).run, noFolder))).toEqual({
      kind: "no-runtime",
      app: BETA,
    });
  });

  it("fails, keeping what simctl said, when it doesn't list", async () => {
    const { run } = apple({
      [SELECT]: { code: 0, stdout: `${XCODE_APP}/Contents/Developer\n` },
      [XCODEBUILD]: { code: 0 },
      [XCRUN]: { code: 1, stderr: "CoreSimulatorService connection became invalid" },
    });
    expect(await Effect.runPromise(xcodeState(run, noFolder))).toEqual({
      kind: "failed",
      app: XCODE_APP,
      detail: "CoreSimulatorService connection became invalid",
    });
  });
});

describe("Xcode's default folder probe", () => {
  afterEach(() => vi.restoreAllMocks());
  const unselected = () => apple({ [SELECT]: { code: 2 } }).run;

  it("distinguishes an installed folder from a plain file and an absent path", async () => {
    const folder = await disk.stat(tmpdir());
    const file = await disk.stat(import.meta.filename);
    const read = vi.spyOn(disk, "stat");
    read.mockResolvedValueOnce(folder);
    expect(await Effect.runPromise(xcodeState(unselected()))).toEqual({
      kind: "not-selected",
      app: XCODE_APP,
    });
    read.mockResolvedValueOnce(file);
    expect(await Effect.runPromise(xcodeState(unselected()))).toEqual({ kind: "none" });
    read.mockRejectedValueOnce(Object.assign(new Error("missing"), { code: "ENOENT" }));
    expect(await Effect.runPromise(xcodeState(unselected()))).toEqual({ kind: "none" });
  });

  it("keeps an unreadable path as IO_FAILED with its native cause", async () => {
    const cause = Object.assign(new Error("unreadable"), { code: "EACCES" });
    vi.spyOn(disk, "stat").mockRejectedValueOnce(cause);
    await expect(Effect.runPromise(xcodeState(unselected()))).rejects.toMatchObject({
      code: "IO_FAILED",
      cause,
    });
  });
});

describe("downloadIos", () => {
  it("succeeds with Xcode and keeps a failed command's output", async () => {
    await expect(
      Effect.runPromise(downloadIos(apple({ [XCODEBUILD]: { code: 0 } }).run)),
    ).resolves.toBeUndefined();
    await expect(
      Effect.runPromise(
        downloadIos(apple({ [XCODEBUILD]: { code: 70, stderr: "No space left" } }).run),
      ),
    ).rejects.toMatchObject({ code: "IOS_DOWNLOAD_FAILED", detail: { said: "No space left" } });
  });
});
