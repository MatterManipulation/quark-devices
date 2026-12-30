// @vitest-environment jsdom
// Devices on a phone, away from its computer: the list shows each device's
// screen and says its state, and a device's page shows a picture of its screen
// and has what works from there.
import { testClient, testFrame, testPeers, testWindowPort } from "@matter/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { type Device, type DevicesState, devicesService } from "../src/service.js";
import { DeviceList } from "../ui/DeviceList.js";
import ui from "../ui/index.js";
import { LogsPanel } from "../ui/logs.js";
import { PhoneDevice } from "../ui/PhoneDevice.js";
import { drawSmall } from "../ui/small.js";
import type { Sections } from "../ui/stage.js";
import { views } from "../ui/views.js";

// jsdom draws no picture: one is small by its file's name.
vi.mock("../ui/small.js", () => ({
  drawSmall: vi.fn(async (url: string) => ({ shape: 0.5, url: `small:${url}` })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ready = { state: "ready" } as const;
const sections: Sections = {
  kind: "sections",
  phones: ready,
  emulators: ready,
  simulators: { state: "unavailable", line: "Simulators need a Mac." },
};
const android = { tablet: false, startable: false } as const;
const pixel: Device = {
  ...android,
  id: "R3CN90TEST1",
  kind: "phone",
  name: "Pixel 9",
  detail: "Android 16",
  state: "ready",
  screen: { platform: "android", serial: "R3CN90TEST1" },
};
const locked: Device = {
  ...android,
  id: "R9ZX80TEST4",
  kind: "phone",
  name: "Android phone",
  state: "unauthorized",
};
const emulator: Device = {
  ...android,
  startable: true,
  id: "avd:phone",
  kind: "emulator",
  name: "Phone",
  state: "off",
};

/** What the page says is in view, told by hand. */
const inView = new Map<Element, (inView: boolean) => void>();
class Observer {
  constructor(private readonly told: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(element: Element) {
    inView.set(element, (isIntersecting) => this.told([{ isIntersecting }]));
  }
  disconnect() {}
}

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  inView.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
  root = undefined;
});

/** Draws `node` in a phone's window, away from the computer that runs `devices`. */
async function draw(
  devices: readonly Device[],
  node: (state: DevicesState) => ReactNode,
  drivers: DevicesState["drivers"] = {},
  params: { device?: string } = {},
  shot: () => { path: string } | Promise<{ path: string }> = () => ({ path: "/shots/1.png" }),
) {
  const state: DevicesState = {
    hub: { kind: "off" },
    devices,
    guidance: sections,
    usbHelp: null,
    drivers,
  };
  const run = testWindowPort();
  run.set(devicesService.state, state);
  run.on(devicesService.takeScreenshot, shot);
  run.on(devicesService.appearance, () => ({ appearance: "light" as const }));
  run.on(devicesService.takeOver, () => undefined);
  run.on(devicesService.resume, () => undefined);
  const frame = testFrame({ hand: true });
  const peers = testPeers([{ name: "studio", port: run, here: false }], { views });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root?.render(frame.wrap(peers.window(node(state), { at: { view: "main", params } }).element)),
  );
  return { run, frame, state };
}
const page =
  (device: Device, start = vi.fn()) =>
  (state: DevicesState) => (
    <PhoneDevice
      device={device}
      state={state}
      sections={sections}
      starting={{ start, busy: false, startedId: undefined, problem: undefined }}
      client={testClient({ fileUrl: (path: string) => `file:${path}` })}
    />
  );
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll("button")].find((each) => each.textContent === name)?.click(),
  );

test("a phone's list says each device's state in words, and Connect a phone is the bar's", async () => {
  const choose = vi.fn();
  const { frame } = await draw(
    [pixel, locked, emulator],
    (state) => (
      <DeviceList
        state={state}
        sections={sections}
        selected={undefined}
        choose={choose}
        phone={{ none: undefined }}
      />
    ),
    { [pixel.id]: "agents" },
  );
  expect([...document.querySelectorAll("nav li button")].map((row) => row.textContent)).toEqual([
    "Pixel 9An agent is using it",
    "Android phoneNeeds you",
    "PhoneOff",
  ]);
  const { dock } = frame.actions();
  expect(dock).toMatchObject({ label: "Connect a phone", quiet: true });
  await act(async () => dock?.onSelect?.());
  expect(choose).toHaveBeenCalledWith("connect");
});

const listOf = (state: DevicesState) => (
  <DeviceList
    state={state}
    sections={sections}
    selected={undefined}
    choose={() => {}}
    phone={{ none: undefined, fileUrl: (path) => `file:${path}` }}
  />
);
const tile = (name: string) => {
  const found = [...document.querySelectorAll<HTMLElement>(".devices-tile")].find((each) =>
    each.textContent?.startsWith(name),
  );
  if (!found) throw new Error(`No tile of ${name}`);
  return found;
};
const shows = (name: string) => tile(name).querySelector("img")?.getAttribute("src");
const see = (name: string, seen = true) =>
  act(async () => {
    const place = tile(name).querySelector(".devices-tile-place");
    if (place) inView.get(place)?.(seen);
  });
/** Phones of their own, since a page's pictures live as long as it does. */
const phoneNamed = (name: string): Device => ({
  ...pixel,
  id: name,
  name,
  screen: { platform: "android", serial: name },
});

test("the list takes a picture of a device as it comes into sight, one device at a time", async () => {
  vi.stubGlobal("IntersectionObserver", Observer);
  const [one, two, unseen] = [phoneNamed("Ada"), phoneNamed("Bea"), phoneNamed("Cleo")];
  const { run } = await draw([one, two, unseen], listOf);
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([]);
  const answers: (() => void)[] = [];
  run.on(
    devicesService.takeScreenshot,
    ({ id }) => new Promise((done) => answers.push(() => done({ path: `/shots/${id}.png` }))),
  );
  await see("Ada");
  await see("Bea");
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([{ id: "Ada" }]);
  await act(async () => answers[0]?.());
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([{ id: "Ada" }, { id: "Bea" }]);
  await act(async () => answers[1]?.());
  expect([shows("Ada"), shows("Bea"), shows("Cleo")]).toEqual([
    "small:file:/shots/Ada.png",
    "small:file:/shots/Bea.png",
    undefined,
  ]);
});

test("a picture stands for half a minute, and is taken again once it comes into sight after", async () => {
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.useFakeTimers({ toFake: ["Date"] });
  const { run } = await draw([phoneNamed("Dora")], listOf);
  await see("Dora");
  await see("Dora", false);
  await see("Dora");
  expect(run.callsOf(devicesService.takeScreenshot)).toHaveLength(1);
  await see("Dora", false);
  vi.setSystemTime(Date.now() + 31_000);
  expect(run.callsOf(devicesService.takeScreenshot)).toHaveLength(1);
  await see("Dora");
  expect(run.callsOf(devicesService.takeScreenshot)).toHaveLength(2);
});

test("the list shows what a device's page last took, and the page what the list did", async () => {
  const eve = phoneNamed("Eve");
  await draw([eve], page(eve));
  await act(async () => root?.unmount());
  const { run } = await draw([eve], listOf);
  expect(shows("Eve")).toBe("small:file:/shots/1.png");
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([]);
  await act(async () => root?.unmount());
  const fay = phoneNamed("Fay");
  await draw([fay], listOf);
  await act(async () => root?.unmount());
  // Its own is on its way.
  await draw([fay], page(fay), {}, {}, () => new Promise(() => {}));
  expect(document.querySelector("img")?.getAttribute("src")).toBe("file:/shots/1.png");
});

test("a device that goes off shows nothing, and is pictured anew as it turns on", async () => {
  const gia = phoneNamed("Gia");
  const View = ui.View;
  if (!View) throw new Error("No Devices view");
  const { run, state } = await draw([gia], () => (
    <View client={testClient({ fileUrl: (path: string) => `file:${path}` })} />
  ));
  expect(shows("Gia")).toBe("small:file:/shots/1.png");
  const now = (device: Device) =>
    act(async () => run.set(devicesService.state, { ...state, devices: [device] }));
  await now({ ...android, id: "Gia", kind: "phone", name: "Gia", state: "offline" });
  expect(shows("Gia")).toBeUndefined();
  run.on(devicesService.takeScreenshot, () => ({ path: "/shots/2.png" }));
  await now(gia);
  expect(shows("Gia")).toBe("small:file:/shots/2.png");
});

test("no device but one that is on is pictured, and one asleep or that can't be is an empty shape", async () => {
  const booting: Device = {
    ...phoneNamed("Hana"),
    kind: "emulator",
    state: "ready",
    screen: { platform: "android", serial: "Hana", booting: true },
  };
  const { run } = await draw([locked, emulator, booting], listOf);
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([]);
  expect(tile("Hana").textContent).toBe("HanaStarting…");
  expect(tile("Hana").querySelector(".matter-working")).not.toBeNull();
  await act(async () => root?.unmount());
  vi.mocked(drawSmall).mockResolvedValueOnce({ shape: 0.5 });
  await draw([phoneNamed("Iris")], listOf);
  expect(shows("Iris")).toBeUndefined();
  expect(tile("Iris").textContent).toBe("IrisOn · Android 16");
  await act(async () => root?.unmount());
  vi.mocked(drawSmall).mockRejectedValueOnce(new Error("gone"));
  await draw([phoneNamed("Jo")], listOf);
  expect(shows("Jo")).toBeUndefined();
});

test("with nothing listed a phone's list says what to do, and the bar still connects one", async () => {
  const { frame } = await draw([], (state) => (
    <DeviceList
      state={state}
      sections={sections}
      selected={undefined}
      choose={() => {}}
      phone={{ none: <p>Plug one in.</p> }}
    />
  ));
  expect(document.body.textContent).toContain("Plug one in.");
  expect(frame.actions().dock?.label).toBe("Connect a phone");
});

test("a device's page on a phone takes a picture as it opens, and another from the bar", async () => {
  const { run, frame } = await draw([pixel], page(pixel));
  expect(document.body.textContent).toContain("The live screen shows in Matter on studio.");
  expect(document.querySelector("img")?.getAttribute("src")).toBe("file:/shots/1.png");
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([{ id: pixel.id }]);
  run.on(devicesService.takeScreenshot, () => ({ path: "/shots/2.png" }));
  await act(async () => frame.actions().dock?.onSelect?.());
  expect(document.querySelector("img")?.getAttribute("src")).toBe("file:/shots/2.png");
  expect(
    frame
      .actions()
      .more.flat()
      .map(({ label }) => label),
  ).toEqual(["Open a link", "Switch to dark", "Open dev menu"]);
});

test("a device an agent uses is taken over from a phone, and given back", async () => {
  const taken = await draw([pixel], page(pixel), { [pixel.id]: "agents" });
  await press("Take over");
  expect(taken.run.callsOf(devicesService.takeOver)).toEqual([{ id: pixel.id }]);
  await act(async () => root?.unmount());
  const held = await draw([pixel], page(pixel), { [pixel.id]: "person" });
  await press("Give back");
  expect(held.run.callsOf(devicesService.resume)).toEqual([{ id: pixel.id }]);
});

test("a device that is off is started from the bar, and one that waits says for what; neither is pictured", async () => {
  const start = vi.fn();
  const off = await draw([emulator], page(emulator, start));
  await act(async () => off.frame.actions().dock?.onSelect?.());
  expect(start).toHaveBeenCalledWith(emulator.id);
  expect(off.run.callsOf(devicesService.takeScreenshot)).toEqual([]);
  await act(async () => root?.unmount());
  const waits = await draw([locked], page(locked));
  expect(document.body.textContent).toContain("Unlock your phone and tap Allow");
  expect(waits.frame.actions().dock).toBeUndefined();
});

test("a log's page on a phone has its tools in the head and its search in the bar, and names nothing twice", async () => {
  const { frame } = await draw([locked], () => (
    <LogsPanel id={locked.id} name={locked.name} ready={false} app={null} page />
  ));
  const { actions, more } = frame.actions();
  expect([...actions, ...more.flat()].map(({ label }) => label)).toEqual([
    "Errors only",
    "Copy the log",
    "Clear the log",
  ]);
  expect(document.querySelector("input")?.getAttribute("aria-label")).toBe("Search the log");
  expect(document.querySelector("h2")).toBeNull();
});

test.each(["page", "log"])(
  "a device that goes while its %s shows on a phone returns to the list; another's going leaves it",
  async (shown) => {
    const View = ui.View;
    if (!View) throw new Error("No Devices view");
    const { run, frame, state } = await draw(
      [pixel, emulator],
      () => <View client={testClient({ fileUrl: (path: string) => `file:${path}` })} />,
      {},
      { device: pixel.id },
    );
    const list = "Connect a phone";
    expect(frame.actions().dock?.label).toBe(list);
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>("nav button")]
        .find((row) => row.textContent?.includes(pixel.name))
        ?.click(),
    );
    if (shown === "log") await act(async () => frame.setEndPanel(true));
    const now = (devices: readonly Device[]) =>
      act(async () => run.set(devicesService.state, { ...state, devices }));
    await now([pixel]);
    expect(frame.actions().dock?.label).not.toBe(list);
    await now([]);
    expect(frame.actions().dock?.label).toBe(list);
  },
);
