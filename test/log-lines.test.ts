// A device's log in one shape, from what each platform really prints.
import { expect, test } from "vitest";
import { logAnswer, logLineText, logMatches, parseIosLog, parseLogcat } from "../src/log-lines.js";

test("logcat's lines read their time, level, tag and message", () => {
  expect(
    parseLogcat(
      "         1793956980.030   495   575 W skia    : AGTM parsing failed flags.readFromStream(s) at 159",
    ),
  ).toEqual({
    at: 1793956980030,
    level: "warn",
    source: "skia",
    message: "AGTM parsing failed flags.readFromStream(s) at 159",
  });
  expect(parseLogcat("   1793956981.500  8000  8010 F libc    : Fatal signal 11")?.level).toBe(
    "error",
  );
  expect(parseLogcat("   1793956981.500  8000  8010 V Tag     : quiet")?.level).toBe("debug");
  // A tag may hold spaces, and a message colons.
  expect(parseLogcat("   1793956981.500  8000  8010 I My Tag  : a: b: c")).toMatchObject({
    source: "My Tag",
    message: "a: b: c",
  });
});

test("logcat's banners aren't lines", () => {
  expect(parseLogcat("--------- beginning of main")).toBeUndefined();
  expect(parseLogcat("")).toBeUndefined();
});

const iosRecord = {
  timezoneName: "",
  messageType: "Default",
  eventType: "logEvent",
  subsystem: "com.apple.CFNetwork",
  category: "Default",
  timestamp: "2026-11-06 11:24:17.657012+0200",
  processImagePath:
    "/Users/someone/Library/Developer/CoreSimulator/Devices/29D6/data/Containers/Bundle/Application/A38F/Expo-Go-58.0.7.tar.app/Expo Go",
  eventMessage: "Connection 6: cleaning up",
};

test("a simulator's log lines read their time, level, process and message", () => {
  expect(parseIosLog(JSON.stringify(iosRecord))).toEqual({
    at: Date.parse("2026-11-06T11:24:17.657+02:00"),
    level: "info",
    source: "Expo Go/Default",
    message: "Connection 6: cleaning up",
  });
  for (const [messageType, level] of [
    ["Error", "error"],
    ["Fault", "error"],
    ["Debug", "debug"],
    ["Info", "info"],
  ] as const)
    expect(parseIosLog(JSON.stringify({ ...iosRecord, messageType }))?.level).toBe(level);
});

test("what else a simulator's log prints isn't a line", () => {
  expect(parseIosLog("getpwuid_r did not find a match for uid 501")).toBeUndefined();
  expect(parseIosLog('Filtering the log data using "process == 1"')).toBeUndefined();
  expect(parseIosLog("{not json")).toBeUndefined();
  expect(
    parseIosLog(JSON.stringify({ ...iosRecord, eventType: "activityCreateEvent" })),
  ).toBeUndefined();
});

test("a long message is cut", () => {
  const long = "x".repeat(5000);
  expect(parseLogcat(`  1793956981.500  1  1 I T : ${long}`)?.message).toHaveLength(2000);
  expect(parseIosLog(JSON.stringify({ ...iosRecord, eventMessage: long }))?.message).toHaveLength(
    2000,
  );
});

const line = { at: 0, level: "warn", source: "ReactNativeJS", message: "Slow Render" } as const;

test("a filter takes errors alone, and text in the source or the message in any case", () => {
  expect(logMatches(line, {})).toBe(true);
  expect(logMatches(line, { errors: true })).toBe(false);
  expect(logMatches({ ...line, level: "error" }, { errors: true })).toBe(true);
  expect(logMatches(line, { search: "slow" })).toBe(true);
  expect(logMatches(line, { search: "reactnative" })).toBe(true);
  expect(logMatches(line, { search: "fast" })).toBe(false);
  expect(logMatches(line, { search: "   " })).toBe(true);
});

test("a line as text says its level, source and message", () => {
  expect(logLineText(line)).toMatch(/^\d\d:\d\d:\d\d W ReactNativeJS: Slow Render$/);
});

test("React Native's console reads its own level on a simulator, not the system log's", () => {
  // As Expo Go 58 logged them on iOS 27.2: every one of them of type Error.
  const logged = (eventMessage: string) =>
    parseIosLog(JSON.stringify({ ...iosRecord, messageType: "Error", category: "", eventMessage }));
  expect(
    logged(
      "2026-11-06 12:52:21.995 [info][tid:com.facebook.react.runtime.JavaScript] devices-log-test started",
    ),
  ).toMatchObject({ level: "info", source: "ReactNativeJS", message: "devices-log-test started" });
  expect(
    logged("2026-11-06 12:52:21.996 [warn][tid:com.facebook.react.runtime.JavaScript] careful"),
  ).toMatchObject({ level: "warn", source: "ReactNativeJS", message: "careful" });
  expect(
    logged("2026-11-06 12:52:21.998 [error][tid:com.facebook.react.runtime.JavaScript] broke"),
  ).toMatchObject({ level: "error", source: "ReactNativeJS", message: "broke" });
  expect(logged("2026-11-06 12:52:21.998 [info][tid:main] native")).toMatchObject({
    level: "info",
    source: "ReactNative",
  });
  // Anything else stays what the system log says it is.
  expect(logged("a real failure [info] in the app")).toMatchObject({
    level: "error",
    source: "Expo Go",
    message: "a real failure [info] in the app",
  });
  expect(logged("2026-11-06 12:52:21.998 [madeup][tid:main] something")).toMatchObject({
    level: "error",
    source: "Expo Go",
  });
});

test("an agent's answer keeps the newest lines within what Matter takes", () => {
  expect(logAnswer([])).toBe("No lines match.");
  const lines = Array.from({ length: 100 }, (_, n) => ({
    at: 0,
    level: "info" as const,
    source: "T",
    message: `${n} ${"x".repeat(1000)}`,
  }));
  const answer = logAnswer(lines);
  expect(answer.length).toBeLessThanOrEqual(60_000);
  expect(answer.split("\n").at(-1)).toContain("99 xxx");
  expect(answer.split("\n")[0]).toMatch(/^\d+ older lines left out/);
  expect(logAnswer(lines.slice(0, 2)).split("\n")).toHaveLength(2);
  // It's bytes Matter counts: these are three each.
  const wide = Array.from({ length: 100 }, () => ({
    at: 0,
    level: "info" as const,
    source: "T",
    message: "画".repeat(1000),
  }));
  expect(Buffer.byteLength(logAnswer(wide))).toBeLessThanOrEqual(60_000);
  // Lines of exactly a thousand bytes each fill the 60,000: the notice still fits.
  const full = Array.from({ length: 100 }, () => ({
    at: 0,
    level: "info" as const,
    source: "T",
    message: "x".repeat(985),
  }));
  expect(logLineText(full[0] as (typeof full)[number]).length).toBe(999);
  expect(Buffer.byteLength(logAnswer(full))).toBeLessThanOrEqual(60_000);
  expect(logAnswer(full).split("\n")[0]).toMatch(/^\d+ older lines left out/);
});
