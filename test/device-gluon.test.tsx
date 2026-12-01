// @vitest-environment jsdom
import type { GluonProps } from "@matter/sdk/window";
import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { Device, DevicesState } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { DeviceGluonView } from "../ui/DeviceGluon.js";
import type { views } from "../ui/views.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));
const ready = { state: "ready" } as const;
const demo: Device = {
  id: "EXACT-SIM",
  name: "Demo iPhone",
  kind: "simulator",
  state: "off",
  startable: true,
  tablet: false,
  detail: "iOS 27.2",
};
const state = (devices: readonly Device[]): DevicesState => ({
  hub: { kind: "off" },
  devices,
  drivers: {},
  usbHelp: null,
  guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
});
const props = {
  id: demo.id,
  client: testClient(),
  place: "pane",
  framed: true,
  open: () => {},
} satisfies GluonProps<typeof views>;

test("a held off device shows its system, not its name, which its holder's row says; it starts nothing, and Start requests its exact id", async () => {
  const run = testWindowPort();
  run.set(devicesService.state, state([demo]));
  await act(async () =>
    root.render(
      run.window(
        <Suspense>
          <DeviceGluonView {...props} />
        </Suspense>,
      ).element,
    ),
  );
  expect(host.textContent).toContain("iOS 27.2");
  expect(host.textContent).not.toContain(demo.name);
  expect(run.calls).toEqual([]);
  const start = [...host.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Start",
  );
  expect(start).toBeDefined();
  await act(async () => start?.click());
  expect(run.calls).toMatchObject([
    { member: devicesService.power.member, input: { id: demo.id, on: true } },
  ]);
});

test("a held device that disappears says so and never substitutes another", async () => {
  const run = testWindowPort();
  run.set(devicesService.state, state([demo]));
  await act(async () =>
    root.render(
      run.window(
        <Suspense>
          <DeviceGluonView {...props} />
        </Suspense>,
      ).element,
    ),
  );
  await act(async () =>
    run.set(devicesService.state, state([{ ...demo, id: "other", name: "Another phone" }])),
  );
  expect(host.textContent).toContain("This device isn't on this computer anymore.");
  expect(host.textContent).not.toContain("Another phone");
  expect(
    [...host.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Start"),
  ).toBe(false);
  expect(run.calls).toEqual([]);
});
