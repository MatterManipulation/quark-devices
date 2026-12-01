// agent-device's iOS runners outlive the daemon Matter ends with Devices.
// Devices ends what their leases name, and only the process a lease names.
// What it would signal is recorded here, never sent: a mistake in this code
// must not reach the machine's own programs.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { endRunners, reapRunners } from "../src/apple/runners.js";
import type { Run } from "../src/programs.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function leases(files: Record<string, object | string>): string {
  const folder = mkdtempSync(join(tmpdir(), "devices-leases-"));
  folders.push(folder);
  for (const [name, lease] of Object.entries(files))
    writeFileSync(join(folder, name), typeof lease === "string" ? lease : JSON.stringify(lease));
  return folder;
}
/** A start on 10 November 2026, UTC, as agent-device writes it in a lease. */
const startedAt = (hour: number, minute = 0) => `posix:${Date.UTC(2026, 10, 10, hour, minute)}`;
const lease = (runnerPid: number, more: object = {}) => ({
  runnerPid,
  runnerStartTime: startedAt(9),
  ownerPid: 500,
  createdAtMs: 2000,
  ...more,
});
const RUNNER = "/usr/bin/xcodebuild test-without-building -only-testing AgentDeviceRunnerUITests";

/** `ps`, saying what the test has each process be: a start in the words and the
 * zone it was asked for, which are the person's own unless pinned. */
const ps =
  (processes: Record<number, { started: string; command: string }>): Run<never> =>
  (_file, args, options) =>
    Effect.sync(() => {
      const found = processes[Number(args.at(-1))];
      const pinned = options?.env?.LC_ALL === "C" && options.env.TZ === "UTC";
      const started = pinned ? found?.started : "mar. 10 nov. 2026 11:00:00";
      const said = found ? (args.includes("lstart=") ? started : found.command) : "";
      return { code: found ? 0 : 1, stdout: `${said}\n`, stderr: "" };
    });

test("an earlier run's runner is ended only while it is still the xcodebuild its lease names", async () => {
  const dir = leases({
    "left.json": lease(4001),
    "reused.json": lease(4002),
    "another.json": lease(4003),
    "gone.json": lease(4004),
    "notes.json": "not a lease",
  });
  const signalled: number[] = [];
  await Effect.runPromise(
    reapRunners(
      dir,
      ps({
        4001: { started: "Tue Nov 10 09:00:00 2026", command: RUNNER },
        // Its process ID now belongs to something started at another time.
        4002: { started: "Tue Nov 10 11:30:00 2026", command: RUNNER },
        // Started at that very second, but not xcodebuild.
        4003: { started: "Tue Nov 10 09:00:00 2026", command: "/Applications/Safari.app/Safari" },
      }),
      (group) => signalled.push(group),
    ),
  );
  expect(signalled).toEqual([4001]);
  expect(readdirSync(dir)).toEqual(["notes.json"]);
});

test("as the daemon ends, the runners it leased in this run are ended, and no other", async () => {
  const dir = leases({
    "mine.json": lease(4001),
    "another-daemon.json": lease(4002, { ownerPid: 777 }),
    // An earlier daemon had this process ID: its lease is the next start's to check.
    "before-this-run.json": lease(4003, { createdAtMs: 1999 }),
    // Leased in this run, but its process ID now belongs to something started since.
    "reused.json": lease(4005),
  });
  const signalled: number[] = [];
  await Effect.runPromise(
    endRunners(
      dir,
      { pid: 500, since: 2000 },
      ps({
        4001: { started: "Tue Nov 10 09:00:00 2026", command: RUNNER },
        4002: { started: "Tue Nov 10 09:00:00 2026", command: RUNNER },
        4003: { started: "Tue Nov 10 09:00:00 2026", command: RUNNER },
        4005: { started: "Tue Nov 10 11:30:00 2026", command: RUNNER },
      }),
      (group) => signalled.push(group),
    ),
  );
  expect(signalled).toEqual([4001]);
});

test("a start ps doesn't say in its pinned form, and one a lease doesn't name that way, end nothing", async () => {
  const dir = leases({
    "unread.json": lease(4001),
    // A lease of agent-device before 0.21.42.
    "words.json": lease(4002, { runnerStartTime: "Tue Nov 10 09:00:00 2026" }),
    // A day of one digit is padded.
    "padded.json": lease(4003, { runnerStartTime: `posix:${Date.UTC(2026, 10, 3, 9)}` }),
  });
  const signalled: number[] = [];
  await Effect.runPromise(
    reapRunners(
      dir,
      ps({
        4001: { started: "2026-11-10 09:00:00", command: RUNNER },
        4002: { started: "Tue Nov 10 09:00:00 2026", command: RUNNER },
        4003: { started: "Tue Nov  3 09:00:00 2026", command: RUNNER },
      }),
      (group) => signalled.push(group),
    ),
  );
  expect(signalled).toEqual([4003]);
});

test("a folder with no leases, or none at all, ends nothing", async () => {
  const signalled: number[] = [];
  const record = (group: number) => signalled.push(group);
  await Effect.runPromise(endRunners(leases({}), { pid: 500, since: 0 }, ps({}), record));
  await Effect.runPromise(reapRunners(join(tmpdir(), "devices-no-such-folder"), ps({}), record));
  expect(signalled).toEqual([]);
});
