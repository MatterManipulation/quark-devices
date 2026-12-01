// @vitest-environment jsdom
// Devices' window with nothing listed: no empty device to pick from, but what
// this computer can show and the next step for each, said once beside the list.
import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { type Device, type DevicesState, devicesService, type Section } from "../src/service.js";
import { type Facts, guidance } from "../src/toolchain/guidance.js";
import ui from "../ui/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

/** Linux on Arm with the system's adb: phones only, nothing plugged in. */
const ARM_LINUX: Facts = {
  host: { os: "linux", arch: "arm64" },
  tools: { state: "ready" },
  emulator: { state: "missing", left: [] },
  accel: { state: "pending" },
  xcode: undefined,
  ios: { state: "idle" },
  adb: { state: "connected" },
  adbPath: "/usr/bin/adb",
};
const PIXEL: Device = {
  id: "R3CN90TEST1",
  kind: "phone",
  name: "Pixel 9",
  detail: "Android 16",
  startable: false,
  tablet: false,
  state: "ready",
  screen: { platform: "android", serial: "R3CN90TEST1" },
};

async function show(facts: Facts, devices: readonly Device[] = []) {
  const run = testWindowPort();
  const state: DevicesState = {
    hub: { kind: "starting" },
    devices,
    guidance: guidance(facts),
    usbHelp: null,
    drivers: {},
  };
  run.set(devicesService.state, state);
  run.set(devicesService.sizes, {});
  const View = ui.View;
  if (!View) throw new Error("No Devices view");
  await act(async () =>
    root.render(
      run.window(
        <Suspense fallback={null}>
          <View client={testClient()} />
        </Suspense>,
      ).element,
    ),
  );
  return { state, run };
}
const stage = () => host.querySelector("main");
const buttons = (word: string) =>
  [...host.querySelectorAll("button")].filter((button) => button.textContent === word);
const line = (section: Section) => ("line" in section ? section.line : "");

test("with nothing listed, the stage says what this computer can show and the next step, with no empty device", async () => {
  const { state } = await show(ARM_LINUX);
  if (state.guidance.kind !== "sections") throw new Error("Devices runs here");
  const said = stage()?.textContent ?? "";
  expect(said).not.toContain("Pick a device");
  expect(said).toContain("Plug one in by USB with USB debugging on.");
  // What can't run here gives Setup's own reason.
  expect(said).toContain(line(state.guidance.emulators));
  expect(said).toContain(line(state.guidance.simulators));
  // The list beside it keeps Connect: the stage doesn't say it again.
  expect(buttons("Connect a phone over Wi-Fi or USB")).toHaveLength(1);
});

test("with nothing listed and adb to install, its steps show once, on the stage", async () => {
  await show({ ...ARM_LINUX, tools: { state: "missing", left: [] }, adbPath: undefined });
  expect(stage()?.textContent).toContain("sudo apt install adb");
  expect(buttons("Check again")).toHaveLength(1);
  expect(stage()?.contains(buttons("Check again")[0] ?? null)).toBe(true);
});

test("with a device listed and none picked, the stage still says Pick a device", async () => {
  await show(ARM_LINUX, [PIXEL]);
  expect(stage()?.textContent).toContain("Pick a device");
  expect(stage()?.textContent).not.toContain("Plug one in by USB");
});

test("with nothing listed and Connect open, a lost link's Reconnect is in the Connect pane, once", async () => {
  const { state, run } = await show(ARM_LINUX);
  await act(async () => buttons("Connect a phone over Wi-Fi or USB")[0]?.click());
  // Connect covers the stage: the list says what it says there.
  await act(async () =>
    run.set(devicesService.state, {
      ...state,
      guidance: guidance({ ...ARM_LINUX, adb: { state: "stopped" } }),
    }),
  );
  expect(host.querySelector(".devices-connect")?.textContent).toContain(
    "Devices lost its connection to Android devices.",
  );
  expect(buttons("Reconnect")).toHaveLength(1);
});
