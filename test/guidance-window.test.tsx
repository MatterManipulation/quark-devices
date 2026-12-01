// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { type Device, type DevicesState, devicesService } from "../src/service.js";
import { type Facts, guidance } from "../src/toolchain/guidance.js";
import { SYSTEM_IMAGE } from "../src/toolchain/pins.js";
import ui from "../ui/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));
const client = testClient();
const facts: Facts = {
  host: { os: "macos", arch: "arm64" },
  tools: { state: "ready" },
  emulator: { state: "missing", left: [SYSTEM_IMAGE.archives["arm64-v8a"]] },
  accel: { state: "pending" },
  xcode: { kind: "ready", app: "/Applications/Xcode.app" },
  ios: { state: "idle" },
  adb: { state: "connected" },
  adbPath: undefined,
};
const own: Device = {
  id: "avd:phone",
  kind: "emulator",
  name: "Android phone",
  startable: true,
  tablet: false,
  state: "off",
};
const other: Device = {
  id: "emulator-5554",
  kind: "emulator",
  name: "API35",
  startable: false,
  tablet: false,
  state: "ready",
  screen: { platform: "android", serial: "emulator-5554" },
};
async function show(given: Facts, setup = false, starting = false) {
  const run = testWindowPort();
  const state: DevicesState = {
    hub: { kind: "starting" },
    devices: [other, starting ? { ...own, state: "starting" } : own],
    guidance: guidance(given),
    usbHelp: null,
    drivers: {},
  };
  run.set(devicesService.state, state);
  run.set(devicesService.sizes, {});
  const View = setup ? ui.settingsPages?.setup : ui.View;
  if (!View) throw new Error("No Devices view");
  await act(async () =>
    root.render(
      run.window(
        <Suspense fallback={null}>
          <View client={client} />
        </Suspense>,
      ).element,
    ),
  );
  return run;
}
const buttons = (word: string) =>
  [...host.querySelectorAll("button")].filter((button) => button.textContent === word);

test("the missing system image is said on the new phone's row in one quiet line, its Download in Setup", async () => {
  await show(facts);
  const row = [...host.querySelectorAll("li")].find((each) => each.textContent?.includes(own.name));
  expect(row?.textContent).toContain("Needs setup");
  expect(buttons("Download")).toHaveLength(0);
  expect(host.textContent).not.toContain("Needs Google's system image");
});

test.each([false, true])(
  "shared tools progress shows once, on the stage, only while it downloads there: %s",
  async (starting) => {
    const progress = { done: 1, total: 10 };
    await show(
      {
        ...facts,
        tools: { state: "installing", left: [SYSTEM_IMAGE.archives["arm64-v8a"]], progress },
      },
      false,
      starting,
    );
    expect(host.querySelectorAll("progress")).toHaveLength(starting ? 1 : 0);
    expect(buttons("Cancel")).toHaveLength(starting ? 1 : 0);
  },
);

test("Setup uses the same download words and shows shared progress once", async () => {
  await show(facts, true);
  for (const title of ["Android phones", "Android emulators", "iOS simulators"])
    expect(host.textContent).toContain(title);
  expect(host.textContent).toContain("Needs Google's system image (2.1\u00a0GB).");
  expect(buttons("Download")).toHaveLength(1);
  await show(
    {
      ...facts,
      tools: {
        state: "installing",
        left: [SYSTEM_IMAGE.archives["arm64-v8a"]],
        progress: { done: 1, total: 10 },
      },
    },
    true,
  );
  expect(host.querySelectorAll("progress")).toHaveLength(1);
  expect(buttons("Cancel")).toHaveLength(1);
});

test("a shared tools failure is said on its row in one quiet line; why, in Setup", async () => {
  const message = "The tools download ended.";
  await show({ ...facts, tools: { state: "failed", message } });
  expect(host.textContent).not.toContain(message);
  expect(host.querySelector('[role="status"].devices-section-said')?.textContent).toBe(
    "Needs setup",
  );
});
