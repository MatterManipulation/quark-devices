// @vitest-environment jsdom
// The list in the drawer: Connect a phone is a pick like a device, marked
// current while it is shown, and every pick tells the sidebar, which puts a
// drawer away.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Device, DevicesState } from "../src/service.js";
import { DeviceList } from "../ui/DeviceList.js";
import type { Sections } from "../ui/stage.js";

const sidebar = vi.hoisted(() => ({ picks: 0 }));
vi.mock("@matter/ui", async (original) => ({
  ...(await original<typeof import("@matter/ui")>()),
  useSidebar: () => ({
    collapsed: false,
    endPanelCollapsed: false,
    picked: () => {
      sidebar.picks += 1;
    },
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READY = { state: "ready" } as const;
const sections: Sections = { kind: "sections", phones: READY, emulators: READY, simulators: READY };
const EMULATOR: Device = {
  id: "avd:phone",
  kind: "emulator",
  name: "Android phone",
  startable: true,
  tablet: false,
  state: "off",
};
const state: Pick<DevicesState, "devices" | "drivers"> = { devices: [EMULATOR], drivers: {} };

const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));
const show = (selected: string | undefined, choose: (id: string) => void = () => undefined) =>
  act(() =>
    root.render(
      <DeviceList state={state} sections={sections} selected={selected} choose={choose} />,
    ),
  );
const connects = () =>
  [...host.querySelectorAll("button")].filter((button) =>
    /Connect a phone/.test(button.getAttribute("aria-label") ?? button.textContent ?? ""),
  );

test("each section title names its platform and keeps its full name on hover", () => {
  show(undefined);
  const headings = [...host.querySelectorAll("h2")];
  expect(headings.map((heading) => heading.textContent)).toEqual([
    "Android phones",
    "Android emulators",
    "iOS simulators",
  ]);
  for (const heading of headings) expect(heading.title).toBe(heading.textContent);
});

test("one worded Connect a phone is current while it is shown", () => {
  show("connect");
  expect(connects()).toHaveLength(1);
  expect(connects()[0]?.textContent).toBe("Connect a phone over Wi-Fi or USB");
  for (const button of connects()) expect(button.getAttribute("aria-current")).toBe("true");
  show(EMULATOR.id);
  for (const button of connects()) expect(button.getAttribute("aria-current")).toBeNull();
});

test("Connect a phone stays available with a phone already connected", () => {
  act(() =>
    root.render(
      <DeviceList
        state={{ ...state, devices: [{ ...EMULATOR, id: "phone", kind: "phone" }] }}
        sections={sections}
        selected="phone"
        choose={() => undefined}
      />,
    ),
  );
  expect(connects()).toHaveLength(1);
  expect(connects()[0]?.textContent).toBe("Connect a phone over Wi-Fi or USB");
});

test("a pick of a device or of Connect a phone tells the sidebar it picked", () => {
  const chosen: string[] = [];
  sidebar.picks = 0;
  show(undefined, (id) => chosen.push(id));
  const row = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(EMULATOR.name),
  );
  act(() => row?.click());
  act(() => connects()[0]?.click());
  expect(chosen).toEqual([EMULATOR.id, "connect"]);
  expect(sidebar.picks).toBe(2);
});

const sim = (id: string, detail: string, tablet = false): Device => ({
  id,
  name: `Simulator ${id}`,
  detail,
  tablet,
  kind: "simulator",
  state: "off",
  startable: true,
});
function showSimulators(devices: readonly Device[]) {
  act(() =>
    root.render(
      <DeviceList
        state={{ devices, drivers: {} }}
        sections={sections}
        selected={devices[0]?.id}
        choose={() => {}}
      />,
    ),
  );
}

test("six simulators sharing a runtime say their version once", () => {
  showSimulators(Array.from({ length: 6 }, (_, i) => sim(String(i), "iOS 27.2", i === 5)));
  expect(host.textContent?.match(/iOS 27\.2/g)).toHaveLength(1);
  expect([...host.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
    "iOS 27.2",
  ]);
  expect(host.textContent).toContain("Simulator 5");
});

test("three runtimes each name their own phones and tablets once", () => {
  showSimulators([
    sim("A", "iOS 27.2"),
    sim("B", "iOS 27.2", true),
    sim("C", "iOS 27.1"),
    sim("D", "iOS 27.1", true),
    sim("E", "iOS 26.0"),
    sim("F", "iOS 26.0", true),
  ]);
  expect([...host.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
    "iOS 27.2",
    "iOS 27.1",
    "iOS 26.0",
  ]);
  for (const version of ["iOS 27.2", "iOS 27.1", "iOS 26.0"])
    expect(host.textContent?.split(version)).toHaveLength(2);
});
