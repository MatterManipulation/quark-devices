// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Device, type DevicesState, devicesService } from "../src/service.js";
import { StageRow } from "../ui/DeviceStage.js";
import { columnHeight, fold } from "../ui/fold.js";

vi.mock("@expo/hub-client", () => ({
  useDeviceClient: () => ({
    status: "streaming",
    framePresented: true,
    screen: { width: 1080, height: 2400 },
    foregroundApp: { id: "host.exp.exponent" },
    rotate: () => {},
    reload: () => {},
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

// The device's height, as a laid-out window would report it beside the toolbar.
let deviceHeight = 0;
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly told: () => void) {}
      observe() {
        this.told();
      }
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("devices-device") ? deviceHeight : 0;
  });
});
afterEach(() => {
  act(() => root.render(null));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tool = (rank: number, group: number) => ({ rank, group });

test("a column's height is its buttons, its gaps and a rule between groups, as drawn", () => {
  // An iPhone simulator's column, Home | Rotate, Appearance, Screenshot, Link |
  // Logs | Stop, measured 253 px in Chromium.
  const iphone = [1, 5, 10, 4, 9, 3, 12].map((rank, at) =>
    tool(rank, [0, 1, 1, 1, 1, 2, 3][at] ?? 0),
  );
  expect(columnHeight(iphone, false)).toBe(253);
  expect(columnHeight([], true)).toBe(12 + 28);
  expect(columnHeight([], false)).toBe(0);
});

test("every tool stays while they fit; past that the lowest ranks stay, in order, beside …", () => {
  const tools = [tool(2, 0), tool(1, 0), tool(5, 1), tool(4, 1), tool(3, 2), tool(12, 3)];
  expect(fold(tools, 1000)).toEqual({ kept: tools, folded: [] });
  // One tool fewer makes room for no "…": two go under it.
  const short = fold(tools, columnHeight(tools, false) - 1);
  expect(short.folded).toEqual([tool(5, 1), tool(12, 3)]);
  expect(short.kept).toEqual([tool(2, 0), tool(1, 0), tool(4, 1), tool(3, 2)]);
  const shorter = fold(tools, 120);
  expect(shorter.kept).toEqual([tool(1, 0), tool(2, 0)].reverse());
  expect(columnHeight(shorter.kept, true)).toBeLessThanOrEqual(120);
  // No room for any: only "…", which holds every tool.
  expect(fold(tools, 30)).toEqual({ kept: [], folded: tools });
  // Asked for the menu, it's there with room to spare.
  expect(fold(tools, 1000, true).kept).toEqual(tools);
});

const emulator: Device = {
  id: "emulator-5554",
  name: "Medium Phone",
  kind: "emulator",
  state: "ready",
  startable: true,
  tablet: false,
  screen: { platform: "android", serial: "emulator-5554" },
};

async function show() {
  const ready = { state: "ready" } as const;
  const state: DevicesState = {
    hub: { kind: "ready", url: "http://unused", token: "test" },
    devices: [emulator],
    drivers: {},
    usbHelp: null,
    guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
  };
  // Drawn afresh, so the toolbar measures the device's height anew.
  await act(async () => root.render(null));
  const run = testWindowPort();
  run.on(devicesService.appearance, () => ({ appearance: "dark" }));
  await act(async () =>
    root.render(
      run.window(
        <StageRow
          hidden={false}
          shown={[emulator]}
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
  return run;
}
const column = () =>
  [...host.querySelectorAll('[role="toolbar"] button')].map((button) =>
    button.getAttribute("aria-label"),
  );

test("a device too short for its toolbar keeps its most used tools, the rest under …", async () => {
  deviceHeight = 900;
  await show();
  expect(column()).toEqual([
    "Back",
    "Home",
    "Recent apps",
    "Rotate",
    "Switch to light",
    "Take screenshot",
    "Open a link",
    "Show logs",
    "Reload app",
    "Open dev menu",
    "Stop device",
  ]);
  deviceHeight = 200;
  const run = await show();
  expect(column()).toEqual(["Back", "Home", "Take screenshot", "Show logs", "More"]);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="More"]')?.click());
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
  expect(items.map((item) => item.textContent)).toEqual([
    "Recent apps",
    "Rotate",
    "Switch to light",
    "Open a link",
    "Reload app",
    "Open dev menu",
    "Stop device",
  ]);
  // A tool under … does what its button does, and the menu closes.
  await act(async () => items.find((item) => item.textContent === "Stop device")?.click());
  expect(run.callsOf(devicesService.power)).toContainEqual({ id: emulator.id, on: false });
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

test.each(["contextmenu", "ContextMenu", "F10"])(
  "the folded controls open through %s",
  async (way) => {
    deviceHeight = 200;
    const run = await show();
    const target = host.querySelector<HTMLButtonElement>('[aria-label="More"]');
    expect(target).not.toBeNull();
    await act(() => {
      target?.focus();
      target?.dispatchEvent(
        way === "contextmenu"
          ? new MouseEvent(way, { bubbles: true, cancelable: true, clientX: 60, clientY: 80 })
          : new KeyboardEvent("keydown", {
              key: way,
              shiftKey: way === "F10",
              bubbles: true,
              cancelable: true,
            }),
      );
    });
    const menu = document.querySelector('[role="menu"][aria-label="More"]');
    const stop = [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].find(
      (each) => each.textContent === "Stop device",
    );
    expect(stop).toBeDefined();
    await act(() => stop?.click());
    expect(run.callsOf(devicesService.power)).toContainEqual({ id: emulator.id, on: false });
    expect(document.querySelector('[role="menu"]')).toBeNull();
  },
);

test("under a finger, a device 240 high folds by the 40 px its buttons really are, so the column fits beside it", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains("devices-tool-toggle")
      ? new DOMRect(0, 0, 40, 40)
      : new DOMRect(0, 0, 0, 0);
  });
  deviceHeight = 240;
  await show();
  const toolbar = host.querySelector('[role="toolbar"]');
  const buttons = toolbar?.querySelectorAll("button").length ?? 0;
  const rules = toolbar?.querySelectorAll("hr").length ?? 0;
  // As toolbar.css draws it: its padding, each button, each rule with its
  // margins, and a gap between each.
  expect(12 + buttons * 40 + rules * 9 + (buttons + rules - 1) * 2).toBeLessThanOrEqual(240);
  expect(column().at(-1)).toBe("More");
});
