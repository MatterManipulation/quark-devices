// @vitest-environment jsdom
import { testClient, testWindowPort } from "@matter/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { Device, DevicesState } from "../src/service.js";
import { StageRow, Welcome } from "../ui/DeviceStage.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));
const ready = { state: "ready" } as const;
const sections = { kind: "sections", phones: ready, emulators: ready, simulators: ready } as const;
const phone = (id: string, name: string): Device => ({
  id,
  name,
  kind: "simulator",
  state: "off",
  startable: true,
  tablet: false,
  detail: "iOS 27.2",
});
const a = phone("A", "First phone");
const b = phone("B", "Second phone");

async function show(
  shown: readonly Device[],
  { drivers = {}, named = true }: { drivers?: DevicesState["drivers"]; named?: boolean } = {},
) {
  const run = testWindowPort();
  await act(async () =>
    root.render(
      run.window(
        <StageRow
          hidden={false}
          shown={shown}
          named={named}
          sizes={undefined}
          state={{
            hub: { kind: "off" },
            devices: shown,
            drivers,
            guidance: sections,
            usbHelp: null,
          }}
          sections={sections}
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

// A fieldset is a group by its own role.
const groups = () => [...host.querySelectorAll<HTMLElement>('fieldset, [role="group"]')];
const stopIn = (group: HTMLElement | undefined) =>
  group
    ?.querySelector('[role="toolbar"][aria-label="Controls"]')
    ?.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');

test("each device on the stage is a group named for it, under it, that holds its own controls", async () => {
  const on = (device: Device): Device => ({ ...device, state: "starting" });
  const run = await show([on(a), on(b)]);
  expect(groups().map((group) => group.getAttribute("aria-label"))).toEqual([a.name, b.name]);
  for (const [group, device] of groups().map((group, at) => [group, [a, b][at]] as const)) {
    // Under the device, after its screen: its name, then its system.
    expect(group.textContent?.endsWith(`${device?.name}${device?.detail}`)).toBe(true);
    expect(stopIn(group)).toBeInstanceOf(HTMLButtonElement);
  }
  await act(async () => stopIn(groups()[1])?.click());
  expect(run.calls).toMatchObject([{ member: "power", input: { id: b.id, on: false } }]);
});

test("one device in the window is named too; held, its holder's row names it, so it says only the rest", async () => {
  await show([a]);
  expect(host.textContent).toContain(a.name);
  await show([a], { drivers: { A: "agents" } });
  expect(host.textContent).toContain(`${a.name}An agent is using it`);
  await show([a], { drivers: { A: "person" }, named: false });
  expect(host.textContent).not.toContain(a.name);
  expect(host.textContent).toContain("You took over");
  await show([b], { named: false });
  expect(host.textContent).not.toContain(b.name);
  expect(host.textContent).toContain("iOS 27.2");
});

// Fails if the welcome offers Connect a phone too: the list beside it says it,
// and a screen says a thing once.
test("the welcome offers the first device to start, and leaves Connect a phone to the list", async () => {
  const emulator: Device = { ...a, id: "avd:pixel", kind: "emulator", name: "Pixel", detail: "" };
  const starting = { start: () => {}, busy: false, startedId: undefined, problem: undefined };
  await act(async () =>
    root.render(
      <Welcome devices={[emulator]} sections={sections} starting={starting} choose={() => {}} />,
    ),
  );
  expect(host.querySelector("h1")?.textContent).toBe("Pick a device");
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "Start Pixel",
  ]);
});
