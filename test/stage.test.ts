// The window shows every emulator and simulator that's on side by side, the one
// the person picked, and a real phone only once someone asked for it.
import { expect, test } from "vitest";
import { firstToStart, onStage, quietSides, takesReload } from "../ui/stage.js";

const devices = [
  { id: "sim:ipad", kind: "simulator", tablet: true, state: "starting" },
  { id: "sim:a", kind: "simulator", state: "ready" },
  { id: "sim:b", kind: "simulator", state: "off" },
  { id: "avd:c", kind: "emulator", state: "ready" },
  { id: "avd:d", kind: "emulator", state: "off" },
  { id: "adb:e", kind: "phone", state: "ready" },
  { id: "adb:f", kind: "phone", state: "unauthorized" },
] as const;

const none = new Set<string>();
const ids = (picked?: string, driven: ReadonlySet<string> = none) =>
  onStage(devices, picked, driven).shown.map((device) => device.id);

test("emulators and simulators that are on show, in the list's order, a section's tablets after its phones", () => {
  expect(ids()).toEqual(["avd:c", "sim:a", "sim:ipad"]);
});

test("the person's pick shows while it's off, in its place", () => {
  expect(ids("sim:b")).toEqual(["avd:c", "sim:a", "sim:b", "sim:ipad"]);
  expect(ids("avd:c")).toEqual(ids());
});

test("a real phone that's plugged in doesn't show until the person picks it", () => {
  expect(ids()).not.toContain("adb:e");
  expect(ids("adb:e")).toEqual(["adb:e", "avd:c", "sim:a", "sim:ipad"]);
  expect(ids("adb:f")).toEqual(["adb:f", "avd:c", "sim:a", "sim:ipad"]);
  // Picking something else takes it off.
  expect(ids("avd:c")).not.toContain("adb:e");
});

test("a real phone with a driver shows, and only that one", () => {
  expect(ids(undefined, new Set(["adb:e"]))).toEqual(["adb:e", "avd:c", "sim:a", "sim:ipad"]);
  expect(ids("avd:c", new Set(["adb:e"]))).toContain("adb:e");
  expect(ids(undefined, new Set(["avd:c"]))).toEqual(ids());
});

test("a pick that's no longer listed is gone, and the devices that show still do", () => {
  expect(onStage(devices, "adb:unplugged", none)).toEqual({
    shown: onStage(devices, undefined, none).shown,
    gone: true,
  });
  expect(onStage(devices, "sim:b", none).gone).toBe(false);
});

test("Reload and the dev menu show where the app in front can take them", () => {
  expect(takesReload("ios", { id: "host.exp.Exponent", isReactNative: true })).toBe(true);
  expect(takesReload("ios", { id: "com.apple.Preferences", isReactNative: false })).toBe(false);
  expect(takesReload("android", { id: "host.exp.exponent" })).toBe(true);
  expect(takesReload("android", { id: "com.example.dev", debuggable: true })).toBe(true);
  expect(takesReload("android", { id: "com.android.settings", debuggable: false })).toBe(false);
  expect(takesReload("android", null)).toBe(false);
});

const section = (state: "ready" | "unavailable" | "needs" | "working") => ({ state });
const off = (kind: "phone" | "emulator" | "simulator") => ({ kind, state: "off" });

test("building for iOS alone, Android shrinks to a line", () => {
  expect(
    quietSides(
      { phones: section("needs"), emulators: section("needs"), simulators: section("ready") },
      [off("emulator"), off("simulator")],
    ),
  ).toEqual({ android: true, ios: false });
});

test("building for Android alone on a Mac, simulators shrink to a line", () => {
  expect(
    quietSides(
      { phones: section("ready"), emulators: section("ready"), simulators: section("needs") },
      [off("emulator")],
    ),
  ).toEqual({ android: false, ios: true });
});

test("with neither set up, both show, to choose from", () => {
  expect(
    quietSides(
      { phones: section("needs"), emulators: section("needs"), simulators: section("needs") },
      [off("emulator")],
    ),
  ).toEqual({ android: false, ios: false });
});

test("a side that's downloading, or has a device on, stays", () => {
  const ready = section("ready");
  const needs = section("needs");
  expect(
    quietSides({ phones: section("working"), emulators: needs, simulators: ready }, []).android,
  ).toBe(false);
  expect(
    quietSides({ phones: needs, emulators: needs, simulators: ready }, [
      { kind: "phone", state: "unauthorized" },
    ]).android,
  ).toBe(false);
  expect(
    quietSides({ phones: ready, emulators: ready, simulators: section("working") }, []).ios,
  ).toBe(false);
  expect(
    quietSides({ phones: ready, emulators: ready, simulators: needs }, [
      { kind: "simulator", state: "starting" },
    ]).ios,
  ).toBe(false);
});

test("a side this computer can't have isn't offered as a line to set up", () => {
  // Windows and Linux: no simulators at all, which the list already leaves out.
  expect(
    quietSides(
      { phones: section("ready"), emulators: section("ready"), simulators: section("unavailable") },
      [],
    ).ios,
  ).toBe(false);
  expect(
    quietSides(
      { phones: section("needs"), emulators: section("needs"), simulators: section("unavailable") },
      [],
    ),
  ).toEqual({ android: false, ios: false });
});

test("the welcome starts what's set up, never a download nobody asked for", () => {
  const list = [
    { id: "sim:ipad", kind: "simulator", tablet: true, state: "off", startable: true },
    { id: "sim:a", kind: "simulator", state: "off", startable: true },
    { id: "avd:c", kind: "emulator", state: "off", startable: true },
    { id: "adb:e", kind: "phone", state: "ready", startable: false },
  ] as const;
  expect(firstToStart(list, false)?.id).toBe("avd:c");
  expect(firstToStart(list, true)?.id).toBe("sim:a");
  expect(firstToStart(list.slice(2), true)).toBeUndefined();
});
