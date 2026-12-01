// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { type Device, type DevicesState, devicesService, type Sizes } from "../src/service.js";
import { STEP } from "../src/size.js";
import { StageRow } from "../ui/DeviceStage.js";

vi.mock("@expo/hub-client", () => ({
  useDeviceClient: () => ({
    status: "streaming",
    framePresented: true,
    screen: { width: 1179, height: 2556 },
    foregroundApp: null,
    rotate: () => {},
    pressButton: () => {},
  }),
  DeviceClientProvider: ({ children }: { children: ReactNode }) => children,
  displayScreen: (screen: unknown) => screen,
  DeviceScreen: () => <div role="img" aria-label="Stand-in screen" />,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

const iphone: Device = {
  id: "iphone",
  name: "iPhone 17 Pro",
  kind: "simulator",
  state: "ready",
  startable: true,
  tablet: false,
  screen: { platform: "ios", udid: "iphone" },
};

/** The stage with the person's `sizes`: in Devices' window, or none, held in another. */
async function show(sizes: Sizes | undefined) {
  const ready = { state: "ready" } as const;
  const state: DevicesState = {
    hub: { kind: "ready", url: "http://unused", token: "test" },
    devices: [iphone],
    drivers: {},
    usbHelp: null,
    guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
  };
  const run = testWindowPort();
  run.on(devicesService.appearance, () => ({ appearance: "dark" }));
  await act(async () =>
    root.render(
      run.window(
        <StageRow
          hidden={false}
          shown={[iphone]}
          named
          sizes={sizes}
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
  return run;
}
const handle = () => host.querySelector<HTMLElement>('[role="slider"]');
const place = () => host.querySelector<HTMLElement>(".devices-place");
const resizes = (run: ReturnType<typeof testWindowPort>) =>
  run.calls.filter((call) => call.member === "resize").map((call) => call.input);

test("a device the person sized is drawn at that size, and its handle says so", async () => {
  await show({ iphone: 500 });
  expect(place()?.dataset.sized).toBe("true");
  expect(place()?.style.getPropertyValue("--devices-size")).toBe("500px");
  expect(handle()?.getAttribute("aria-valuetext")).toBe("500 px");
  await show({});
  expect(place()?.dataset.sized).toBeUndefined();
  expect(handle()?.getAttribute("aria-valuetext")).toBe("Fits the window");
});

test("the arrows resize it a step at a time, kept once the key is let go", async () => {
  const run = await show({ iphone: 500 });
  const slider = handle();
  await act(async () => {
    slider?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });
  expect(place()?.style.getPropertyValue("--devices-size")).toBe(`${500 + STEP}px`);
  expect(resizes(run)).toEqual([]);
  await act(async () => {
    slider?.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowUp", bubbles: true }));
  });
  expect(resizes(run)).toEqual([{ id: "iphone", size: 500 + STEP }]);
});

test("a double press on the handle, or Fit to window under …, fits it to the window again", async () => {
  let run = await show({ iphone: 500 });
  await act(async () => handle()?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(resizes(run)).toEqual([{ id: "iphone", size: null }]);
  run = await show({ iphone: 500 });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="More"]')?.click());
  const fit = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')].find(
    (item) => item.textContent === "Fit to window",
  );
  await act(async () => fit?.click());
  expect(resizes(run)).toEqual([{ id: "iphone", size: null }]);
  // A device that fits its window has nothing to put back.
  await show({});
  expect(host.querySelector('[aria-label="More"]')).toBeNull();
});

test("a device held in another window fits its box, with no handle", async () => {
  await show(undefined);
  expect(handle()).toBeNull();
  expect(place()?.dataset.sized).toBeUndefined();
});
