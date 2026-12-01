// @vitest-environment jsdom
// The card under an agent's Start, drawn as Matter draws it from the call's
// start: what the Start waits for, from Devices' state, with the window's own
// Cancel or Stop; then the answer, which needs no state at all.
import { testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { Device, DevicesState, Section } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { StartCard } from "../ui/StartCard.js";
import { views } from "../ui/views.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

const ready = { state: "ready" } as const;
const phone: Device = {
  id: "avd:phone",
  name: "Android phone",
  kind: "emulator",
  state: "starting",
  startable: true,
  tablet: false,
};
const state = (device: Device, emulators: Section = ready): DevicesState => ({
  hub: { kind: "off" },
  devices: [device],
  drivers: {},
  usbHelp: null,
  guidance: { kind: "sections", phones: ready, emulators, simulators: ready },
});
async function drawCard(run: ReturnType<typeof testWindowPort>, result?: { ready: string }) {
  const card = (
    <StartCard
      {...({} as Omit<Parameters<typeof StartCard>[0], "input" | "result">)}
      input={{ id: phone.id }}
      result={result}
    />
  );
  await act(async () => root.render(run.window(<Suspense>{card}</Suspense>).element));
}
const buttons = () => [...host.querySelectorAll("button")].map((each) => each.textContent);
const press = (label: string) =>
  act(async () =>
    [...host.querySelectorAll("button")].find((each) => each.textContent === label)?.click(),
  );
const working = () => host.querySelector('[role="status"]');
/** Devices' window answering each call as done, as Matter's port does a method with no answer. */
const devices = () => testWindowPort();

test("its view is a running card: Matter draws it from the call's start", () => {
  expect(views.started.card.running).toBe(true);
});

test("while the device starts, it says so, and Stop turns it off as the window's own does", async () => {
  const run = devices();
  run.set(devicesService.state, state(phone));
  await drawCard(run);
  expect(host.textContent).toBe("Starting Android phone" + "Stop");
  expect(working()).not.toBeNull();
  await press("Stop");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(run.calls).toEqual([
    {
      service: devicesService.power.service,
      member: devicesService.power.member,
      input: { id: phone.id, on: false },
    },
  ]);
});

test("follows the emulator's first start: the license, the download as far as it is, then ready", async () => {
  const run = devices();
  run.set(
    devicesService.state,
    state(phone, {
      state: "needs",
      line: "Needs Google's Android emulator and system image (2.5 GB).",
      steps: [],
    }),
  );
  await drawCard(run);
  // Nothing works while the person reads Google's license, which Matter asks.
  expect(host.textContent).toBe("Waits for you to accept Google's license");
  expect(working()).toBeNull();
  expect(buttons()).toEqual([]);

  const downloading = (done: number): Section => ({
    state: "working",
    line: "Downloading Google's Android emulator and system image",
    progress: { done, total: 5_000 },
    cancel: { id: "cancel-download" },
  });
  await act(async () => run.set(devicesService.state, state(phone, downloading(1_250))));
  expect(host.textContent).toBe(
    "Downloading Google's Android emulator and system image" + "25%" + "Cancel",
  );
  expect(working()).not.toBeNull();
  await act(async () => run.set(devicesService.state, state(phone, downloading(2_400))));
  expect(host.textContent).toContain("48%");
  await press("Cancel");
  expect(run.calls).toEqual([
    {
      service: devicesService.act.service,
      member: devicesService.act.member,
      input: { action: "cancel-download" },
    },
  ]);

  await act(async () => run.set(devicesService.state, state(phone)));
  expect(host.textContent).toBe("Starting Android phone" + "Stop");
  await act(async () =>
    run.set(
      devicesService.state,
      state({ ...phone, state: "ready", screen: { platform: "android", serial: "emulator-5554" } }),
    ),
  );
  expect(host.textContent).toBe("Android phone is ready");
  expect(working()).toBeNull();
});

test("the answer draws on its own, as a conversation opened later has it", async () => {
  // No state at all: Devices may not be running.
  await drawCard(devices(), { ready: "Android phone" });
  expect(host.textContent).toBe("Android phone is ready");
  expect(buttons()).toEqual([]);
});

test("a device the list no longer has starting draws nothing", async () => {
  const run = devices();
  run.set(devicesService.state, state({ ...phone, state: "off" }));
  await drawCard(run);
  expect(host.textContent).toBe("");
});
