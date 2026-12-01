// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Device, DevicesState } from "../src/service.js";
import { StageRow } from "../ui/DeviceStage.js";
import { PHONE, screenShape, TABLET } from "../ui/shape.js";

// What the screen client reports, as the test sets it.
const reported = vi.hoisted(() => ({
  screen: null as { width: number; height: number } | null,
}));
vi.mock("@expo/hub-client", async (actual) => ({
  displayScreen: (await actual<typeof import("@expo/hub-client")>()).displayScreen,
  useDeviceClient: () => ({
    status: "connecting",
    framePresented: false,
    screen: reported.screen,
    foregroundApp: null,
    rotate: () => {},
    pressButton: () => {},
  }),
  DeviceClientProvider: ({ children }: { children: ReactNode }) => children,
  DeviceScreen: () => <div role="img" aria-label="Stand-in screen" />,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

const ready = { state: "ready" } as const;
const simulator = (id: string, tablet: boolean): Device => ({
  id,
  name: tablet ? "iPad" : "iPhone",
  kind: "simulator",
  state: "ready",
  startable: true,
  tablet,
  detail: "iOS 27.2",
  screen: { platform: "ios", udid: id },
});

/** The stage with `device` on it, as its client reports `reported.screen`. */
async function show(run: ReturnType<typeof testWindowPort>, device: Device) {
  const state: DevicesState = {
    hub: { kind: "ready", url: "http://unused", token: "test" },
    devices: [device],
    drivers: {},
    usbHelp: null,
    guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
  };
  await act(async () =>
    root.render(
      run.window(
        <StageRow
          hidden={false}
          shown={[device]}
          named
          sizes={undefined}
          state={state}
          sections={state.guidance as Extract<DevicesState["guidance"], { kind: "sections" }>}
          starting={{ start: () => {}, busy: false, startedId: undefined, problem: undefined }}
          retry={() => {}}
          place={() => {}}
          logs={{ openId: undefined, toggle: () => {}, onApp: () => {} }}
          client={testClient()}
        />,
      ).element,
    ),
  );
}
const shapeDrawn = () =>
  Number(
    host.querySelector<HTMLElement>(".devices-place")?.style.getPropertyValue("--devices-ratio"),
  );

test("a screen's shape is its width over its height, and none until both are positive", () => {
  expect(screenShape({ width: 1179, height: 2556 })).toBeCloseTo(1179 / 2556);
  expect(screenShape({ width: 2556, height: 1179 })).toBeCloseTo(2556 / 1179);
  for (const none of [
    null,
    undefined,
    { width: 0, height: 0 },
    { width: 0, height: 2556 },
    { width: 1179, height: 0 },
    { width: Number.NaN, height: 2556 },
    { width: 1179, height: Number.POSITIVE_INFINITY },
    { width: -1179, height: 2556 },
  ])
    expect(screenShape(none)).toBeUndefined();
});

test("a device on whose screen has no size keeps the shape it last had, else its kind's", async () => {
  const run = testWindowPort();
  const iphone = simulator("A", false);
  reported.screen = null;
  await show(run, iphone);
  expect(shapeDrawn()).toBeCloseTo(PHONE);
  // The client's NaN once drew a 76 px pill with no screen: it keeps its shape.
  reported.screen = { width: 2556, height: 1179 };
  await show(run, iphone);
  expect(shapeDrawn()).toBeCloseTo(2556 / 1179);
  for (const none of [{ width: Number.NaN, height: 1179 }, { width: 0, height: 0 }, null]) {
    reported.screen = none;
    await show(run, iphone);
    expect(shapeDrawn()).toBeCloseTo(2556 / 1179);
  }
  reported.screen = null;
  await show(run, simulator("B", true));
  expect(shapeDrawn()).toBeCloseTo(TABLET);
  // A device on with no picture says so in the frame.
  expect(host.textContent).toContain("Connecting…");
});

test("a frame with no screen to go by takes its kind's shape", async () => {
  const run = testWindowPort();
  await show(run, { ...simulator("C", true), state: "off" } as Device);
  expect(shapeDrawn()).toBeCloseTo(TABLET);
  await show(run, { ...simulator("D", false), state: "starting" } as Device);
  expect(shapeDrawn()).toBeCloseTo(PHONE);
});

test("a device stopped keeps the shape its screen last reported, not its kind's", async () => {
  const run = testWindowPort();
  const ipad = simulator("E", true);
  reported.screen = { width: 1640, height: 2360 };
  await show(run, ipad);
  expect(shapeDrawn()).toBeCloseTo(1640 / 2360);
  await show(run, { ...ipad, state: "off" } as Device);
  expect(shapeDrawn()).toBeCloseTo(1640 / 2360);
  await show(run, { ...ipad, state: "starting" } as Device);
  expect(shapeDrawn()).toBeCloseTo(1640 / 2360);
});
