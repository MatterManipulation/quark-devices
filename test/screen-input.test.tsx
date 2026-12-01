// @vitest-environment jsdom
// A press, a drag and the wheel land on the screen's own points at any size the
// device is drawn: the screen client's real surface, in Devices' frame, with
// the box the stage draws its glass at a device's least, a quarter tile's fit
// and its most.
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Device, DevicesState } from "../src/service.js";
import { LEAST, MOST } from "../src/size.js";
import { StageRow } from "../ui/DeviceStage.js";

const SCREEN = { width: 1179, height: 2556 };
const said = vi.hoisted(() => ({ touches: [] as unknown[], scrolls: [] as unknown[] }));
vi.mock("@expo/hub-client", async (actual) => {
  const real = await actual<typeof import("@expo/hub-client")>();
  const client = {
    status: "streaming",
    framePresented: true,
    error: null,
    screen: { width: 1179, height: 2556 },
    foregroundApp: null,
    capabilities: { clipboard: false },
    videoKind: "img",
    attachVideo: () => {},
    sendTouch: (touch: unknown) => said.touches.push(touch),
    sendScroll: (scroll: unknown) => said.scrolls.push(scroll),
    cancelInput: () => {},
    sendKey: () => {},
    pasteText: () => {},
    rotate: () => {},
    pressButton: () => {},
  };
  return {
    displayScreen: real.displayScreen,
    DeviceScreen: real.DeviceScreen,
    useDeviceClient: () => client,
    DeviceClientProvider: ({ children }: { children: ReactNode }) => children,
  };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  vi.restoreAllMocks();
});

const iphone: Device = {
  id: "iphone",
  name: "iPhone 17 Pro",
  kind: "simulator",
  state: "ready",
  startable: true,
  tablet: false,
  screen: { platform: "ios", udid: "iphone" },
};

async function show() {
  const ready = { state: "ready" } as const;
  const state: DevicesState = {
    hub: { kind: "ready", url: "http://unused", token: "test" },
    devices: [iphone],
    drivers: {},
    usbHelp: null,
    guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
  };
  await act(async () =>
    root.render(
      testWindowPort().window(
        <StageRow
          hidden={false}
          shown={[iphone]}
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

const pointer = (type: string, at: { x: number; y: number }) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y });

test.each([
  ["its least", LEAST],
  ["a quarter tile's fit", 474],
  ["its most", MOST],
])("at %s, a press, a drag and the wheel land on the screen's own points", async (_, long) => {
  await show();
  const surface = host.querySelector<HTMLElement>('[role="application"]');
  if (!surface) throw new Error("No screen surface");
  // The glass the stage draws a phone at that long side: its bezel's 8 px less, at its shape.
  const height = long - 8;
  const box = new DOMRect(130, 60, (height * SCREEN.width) / SCREEN.height, height);
  vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(box);
  /** Where on the drawn glass a screen point is. */
  const drawnAt = (x: number, y: number) => ({
    x: box.left + (x / SCREEN.width) * box.width,
    y: box.top + (y / SCREEN.height) * box.height,
  });
  /** The screen point a touch the client sends lands on. */
  const landed = (touch: unknown) => {
    const { x, y } = touch as { x: number; y: number };
    return { x: Math.round(x * SCREEN.width), y: Math.round(y * SCREEN.height) };
  };
  said.touches.length = 0;
  said.scrolls.length = 0;
  await act(async () => {
    surface.dispatchEvent(pointer("pointerdown", drawnAt(300, 2000)));
    surface.dispatchEvent(pointer("pointerup", drawnAt(300, 2000)));
  });
  expect(said.touches.map(landed)).toEqual([
    { x: 300, y: 2000 },
    { x: 300, y: 2000 },
  ]);
  said.touches.length = 0;
  await act(async () => {
    surface.dispatchEvent(pointer("pointerdown", drawnAt(590, 2200)));
    surface.dispatchEvent(pointer("pointermove", drawnAt(590, 900)));
    surface.dispatchEvent(pointer("pointerup", drawnAt(590, 400)));
  });
  expect(landed(said.touches[0])).toEqual({ x: 590, y: 2200 });
  expect(landed(said.touches.at(-1))).toEqual({ x: 590, y: 400 });
  const wheelAt = drawnAt(100, 1278);
  await act(async () => {
    surface.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: wheelAt.x,
        clientY: wheelAt.y,
        deltaY: box.height / 4,
      }),
    );
  });
  const scroll = said.scrolls[0] as { x: number; y: number; dy: number };
  expect(landed(scroll)).toEqual({ x: 100, y: 1278 });
  // A quarter of the drawn screen's height scrolls a quarter of the device's, at any size.
  expect(scroll.dy).toBeCloseTo(0.25);
});
