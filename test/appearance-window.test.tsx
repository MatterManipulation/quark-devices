// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act, type ReactNode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { type DevicesState, devicesService } from "../src/service.js";
import ui from "../ui/index.js";

vi.mock("@expo/hub-client", () => ({
  useDeviceClient: () => ({
    status: "streaming",
    screen: null,
    foregroundApp: null,
    rotate: () => {},
    pressButton: () => {},
  }),
  DeviceClientProvider: ({ children }: { children: ReactNode }) => children,
  displayScreen: () => null,
  DeviceScreen: () => <div role="img" aria-label="Stand-in screen" />,
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));
function toolbar(run: ReturnType<typeof testWindowPort>) {
  const View = ui.View;
  if (!View) throw new Error("No Devices view");
  return async (booting: boolean) => {
    const ready = { state: "ready" } as const;
    const state: DevicesState = {
      hub: { kind: "ready", url: "http://unused", token: "test" },
      devices: [
        {
          id: "emulator-5554",
          name: "My AVD",
          kind: "emulator",
          tablet: false,
          startable: false,
          state: "ready",
          screen: {
            platform: "android",
            serial: "emulator-5554",
            ...(booting ? { booting: true } : {}),
          },
        },
      ],
      drivers: {},
      usbHelp: null,
      guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
    };
    await act(async () => {
      run.set(devicesService.state, state);
      run.set(devicesService.sizes, {});
      root.render(
        run.window(
          <Suspense fallback={null}>
            <View client={testClient()} />
          </Suspense>,
        ).element,
      );
    });
  };
}
const appearanceButtons = () =>
  [...host.querySelectorAll("button")].filter((button) =>
    /appearance|switch to (dark|light)|Read appearance again/i.test(
      button.getAttribute("aria-label") ?? "",
    ),
  );

test("appearance is neither offered nor read until boot completes, then read once", async () => {
  const run = testWindowPort();
  run.on(devicesService.appearance, () => ({ appearance: "light" }));
  const release = run.hold(devicesService.appearance);
  const show = toolbar(run);
  await show(true);
  expect(appearanceButtons()).toHaveLength(0);
  expect(run.callsOf(devicesService.appearance)).toHaveLength(0);
  await show(false);
  expect(appearanceButtons()).toHaveLength(0);
  await act(async () => release());
  expect(run.callsOf(devicesService.appearance)).toHaveLength(1);
  expect(appearanceButtons()[0]?.getAttribute("aria-label")).toMatch(/switch to dark/i);
});

test("an appearance read failure stays on the disabled control's tooltip", async () => {
  const why = "The appearance service didn't answer.";
  const run = testWindowPort();
  run.fail(devicesService.appearance, { code: "DEVICE_ACTION_FAILED", message: why });
  await toolbar(run)(false);
  const control = appearanceButtons()[0];
  expect(control?.disabled).toBe(true);
  expect(control?.title).toBe(why);
  expect(host.textContent).not.toContain(why);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("a failed appearance change uses its control tooltip", async () => {
  const why = "The device didn't change its appearance.";
  const run = testWindowPort();
  run.on(devicesService.appearance, () => ({ appearance: "light" }));
  run.fail(devicesService.setAppearance, { code: "DEVICE_ACTION_FAILED", message: why });
  await toolbar(run)(false);
  await act(async () => appearanceButtons()[0]?.click());
  expect(host.textContent).not.toContain(why);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  // Matter's tooltip says it, on a pointer's rest over the control.
  vi.useFakeTimers();
  try {
    await act(async () => {
      appearanceButtons()[0]?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      appearanceButtons()[0]?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTime(600));
    expect(document.body.textContent).toContain(why);
  } finally {
    vi.useRealTimers();
  }
});
