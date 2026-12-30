// @vitest-environment jsdom
// Devices on a phone, away from its computer: the list shows each device's
// screen and says its state, and a device's page shows a picture of its screen
// and has what works from there.
import { testClient, testFailure, testFrame, testPeers, testWindowPort } from "@matter/testing";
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

// jsdom draws no picture: one is small by its data's words.
vi.mock("../ui/small.js", () => ({
  drawSmall: vi.fn(async (url: string) => ({
    shape: 0.5,
    url: `small:${atob(url.split("base64,")[1] ?? "")}`,
  })),
}));
type Glance = { taking: string; parts: number; image: string; mimeType: "image/png" };
type Rest = { taking: string; part: number };
/** What a computer answers for a glance of a screen that shows `said`. */
const glanced = (said: string): Glance => ({
  taking: said,
  parts: 1,
  image: btoa(said),
  mimeType: "image/png",
});
/** The whole picture a device's page shows, by what its screen said. */
const whole = () =>
  document.querySelector(".devices-phone-picture")?.getAttribute("src")?.split("base64,") ?? [];
const wholeOf = (said: string) => ["data:image/png;", btoa(said)];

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
  glance: (id: string, rest?: Rest) => Glance | Promise<Glance> = (id) => glanced(`${id} 1`),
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
  run.on(devicesService.glance, ({ id, rest }) => glance(id, rest));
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
    phone={{ none: undefined }}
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

test("the list glances at a device as it comes into sight, one device at a time, and takes no screenshot", async () => {
  vi.stubGlobal("IntersectionObserver", Observer);
  const [one, two, unseen] = [phoneNamed("Ada"), phoneNamed("Bea"), phoneNamed("Cleo")];
  const { run } = await draw([one, two, unseen], listOf);
  expect(run.callsOf(devicesService.glance)).toEqual([]);
  const answers: (() => void)[] = [];
  run.on(
    devicesService.glance,
    ({ id }) => new Promise((done) => answers.push(() => done(glanced(id)))),
  );
  await see("Ada");
  await see("Bea");
  expect(run.callsOf(devicesService.glance)).toEqual([{ id: "Ada" }]);
  await act(async () => answers[0]?.());
  expect(run.callsOf(devicesService.glance)).toEqual([{ id: "Ada" }, { id: "Bea" }]);
  await act(async () => answers[1]?.());
  expect([shows("Ada"), shows("Bea"), shows("Cleo")]).toEqual([
    "small:Ada",
    "small:Bea",
    undefined,
  ]);
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([]);
});

test("a picture stands for half a minute, and is taken again once it comes into sight after", async () => {
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.useFakeTimers({ toFake: ["Date"] });
  const { run } = await draw([phoneNamed("Dora")], listOf);
  await see("Dora");
  await see("Dora", false);
  await see("Dora");
  expect(run.callsOf(devicesService.glance)).toHaveLength(1);
  await see("Dora", false);
  vi.setSystemTime(Date.now() + 31_000);
  expect(run.callsOf(devicesService.glance)).toHaveLength(1);
  await see("Dora");
  expect(run.callsOf(devicesService.glance)).toHaveLength(2);
});

test("the list shows what a device's page last took, and the page the list's until its own comes", async () => {
  const eve = phoneNamed("Eve");
  await draw([eve], page(eve));
  await act(async () => root?.unmount());
  const { run } = await draw([eve], listOf);
  expect(shows("Eve")).toBe("small:Eve 1");
  expect(run.callsOf(devicesService.glance)).toEqual([]);
  await act(async () => root?.unmount());
  const fay = phoneNamed("Fay");
  await draw([fay], listOf);
  await act(async () => root?.unmount());
  let come = (_: Glance) => {};
  const own = await draw([fay], page(fay), {}, {}, () => new Promise((done) => (come = done)));
  expect(document.querySelector("img")?.getAttribute("src")).toBe("small:Fay 1");
  expect(own.run.callsOf(devicesService.glance)).toEqual([{ id: "Fay" }]);
  await act(async () => come(glanced("Fay 2")));
  expect(whole()).toEqual(wholeOf("Fay 2"));
});

test("a list's glance that comes after the page's own picture leaves it", async () => {
  const kit = phoneNamed("Kit");
  const come: ((glance: Glance) => void)[] = [];
  const { run } = await draw(
    [kit],
    (state) => (
      <>
        {listOf(state)}
        {page(kit)(state)}
      </>
    ),
    {},
    {},
    () => new Promise((done) => come.push(done)),
  );
  expect(run.callsOf(devicesService.glance)).toHaveLength(2);
  // The page asks at once; the list in its computer's turn.
  await act(async () => come[0]?.(glanced("own")));
  await act(async () => come[1]?.(glanced("late")));
  expect([shows("Kit"), whole()]).toEqual(["small:own", wholeOf("own")]);
});

const viewOf = () => {
  const View = ui.View;
  if (!View) throw new Error("No Devices view");
  return <View client={testClient({ fileUrl: (path: string) => `file:${path}` })} />;
};

test("a device's page opened again takes a picture as at first, and shows no older one than the list's meanwhile", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { run, frame } = await draw([phoneNamed("Oda")], viewOf);
  await act(async () => tile("Oda").click());
  expect(whole()).toEqual(wholeOf("Oda 1"));
  vi.setSystemTime(Date.now() + 31_000);
  run.on(devicesService.glance, () => glanced("Oda 2"));
  await act(async () => frame.back());
  expect(shows("Oda")).toBe("small:Oda 2");
  let come = (_: Glance) => {};
  run.on(devicesService.glance, () => new Promise((done) => (come = done)));
  const asked = run.callsOf(devicesService.glance).length;
  await act(async () => tile("Oda").click());
  expect(run.callsOf(devicesService.glance).slice(asked)).toEqual([{ id: "Oda" }]);
  expect(whole()).toEqual(["small:Oda 2"]);
  await act(async () => come(glanced("Oda 3")));
  expect(whole()).toEqual(wholeOf("Oda 3"));
});

test("back from its log a device's page keeps its picture while that is young, unless the device went off meanwhile", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const pia = phoneNamed("Pia");
  const { run, frame, state } = await draw([pia], viewOf);
  await act(async () => tile("Pia").click());
  const asked = () => run.callsOf(devicesService.glance).length;
  const first = asked();
  const log = async () => {
    await act(async () => frame.setEndPanel(true));
    await act(async () => frame.setEndPanel(false));
  };
  await log();
  expect(asked()).toBe(first);
  expect(whole()).toEqual(wholeOf("Pia 1"));
  // Growing old on the page it is left; back from the log after, it is taken again.
  vi.setSystemTime(Date.now() + 31_000);
  const now = (device: Device) =>
    act(async () => run.set(devicesService.state, { ...state, devices: [device] }));
  await now({ ...pia, detail: "Android 17" });
  expect(asked()).toBe(first);
  await log();
  expect(asked()).toBe(first + 1);
  await now({ ...android, id: "Pia", kind: "phone", name: "Pia", state: "offline" });
  await now(pia);
  expect(asked()).toBe(first + 2);
});

test("a device that goes off shows nothing, and is pictured anew as it turns on", async () => {
  const gia = phoneNamed("Gia");
  const { run, state } = await draw([gia], viewOf);
  expect(shows("Gia")).toBe("small:Gia 1");
  const now = (device: Device) =>
    act(async () => run.set(devicesService.state, { ...state, devices: [device] }));
  await now({ ...android, id: "Gia", kind: "phone", name: "Gia", state: "offline" });
  expect(shows("Gia")).toBeUndefined();
  run.on(devicesService.glance, () => glanced("Gia 2"));
  await now(gia);
  expect(shows("Gia")).toBe("small:Gia 2");
});

test("a device that leaves the list takes its picture with it; one that stays keeps its own", async () => {
  const [max, ned] = [phoneNamed("Max"), phoneNamed("Ned")];
  const { run, state } = await draw([max, ned], viewOf);
  expect([shows("Max"), shows("Ned")]).toEqual(["small:Max 1", "small:Ned 1"]);
  run.on(devicesService.glance, () => new Promise(() => {}));
  const now = (devices: readonly Device[]) =>
    act(async () => run.set(devicesService.state, { ...state, devices }));
  await now([ned]);
  await now([max, ned]);
  expect([shows("Max"), shows("Ned")]).toEqual([undefined, "small:Ned 1"]);
  expect(run.callsOf(devicesService.glance)).toEqual([{ id: "Max" }, { id: "Ned" }, { id: "Max" }]);
});

/** Computers of these names in one phone's window, each with its own
 * `emulator-5554`: names of their own, since a page's pictures outlive a test. */
async function twoComputers(own: string, other: string) {
  const stateOf = (name: string, on = true): DevicesState => ({
    hub: { kind: "off" },
    devices: on ? [{ ...phoneNamed("emulator-5554"), kind: "emulator", name: `${name}'s` }] : [],
    guidance: sections,
    usbHelp: null,
    drivers: {},
  });
  const computer = (name: string) => {
    const port = testWindowPort();
    port.set(devicesService.state, stateOf(name));
    port.on(devicesService.discover, () => undefined);
    port.on(devicesService.glance, () => glanced(`${name}'s screen`));
    return { name, port, here: false };
  };
  const [first, second] = [computer(own), computer(other)];
  const peers = testPeers([first, second], { views });
  const { element } = peers.window(viewOf(), { at: { view: "main", params: {} } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  return {
    own: first.port,
    other: second.port,
    peers,
    open: () => act(async () => root?.render(testFrame({ hand: true }).wrap(element))),
    /** Whether the other lists its emulator. */
    otherLists: (on: boolean) =>
      act(async () => second.port.set(devicesService.state, stateOf(other, on))),
  };
}

test("each computer's devices are glanced at on it, the same ID on both apart, and one leaving takes only its own", async () => {
  const { own, other, open, otherLists } = await twoComputers("studio", "tower");
  await open();
  expect([shows("studio's"), shows("tower's")]).toEqual([
    "small:studio's screen",
    "small:tower's screen",
  ]);
  for (const port of [own, other]) {
    expect(port.callsOf(devicesService.glance)).toEqual([{ id: "emulator-5554" }]);
    expect(port.callsOf(devicesService.takeScreenshot)).toEqual([]);
  }
  other.on(devicesService.glance, () => new Promise(() => {}));
  await otherLists(false);
  await otherLists(true);
  expect([shows("studio's"), shows("tower's")]).toEqual(["small:studio's screen", undefined]);
});

test("a computer that doesn't answer holds up no other's pictures", async () => {
  const { own, open } = await twoComputers("attic", "cellar");
  own.on(devicesService.glance, () => new Promise(() => {}));
  await open();
  expect(own.callsOf(devicesService.glance)).toHaveLength(1);
  expect([shows("attic's"), shows("cellar's")]).toEqual([undefined, "small:cellar's screen"]);
});

test("a computer away is asked for no picture until it is back", async () => {
  const { other, peers, open } = await twoComputers("desk", "shed");
  await open();
  const again = peers.away("shed");
  await act(async () => {});
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 31_000);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(other.callsOf(devicesService.glance)).toHaveLength(1);
  expect(shows("shed's")).toBe("small:shed's screen");
  await act(async () => again());
  expect(other.callsOf(devicesService.glance)).toHaveLength(2);
});

test("no device but one that is on is pictured, and one asleep or that can't be is an empty shape", async () => {
  const booting: Device = {
    ...phoneNamed("Hana"),
    kind: "emulator",
    state: "ready",
    screen: { platform: "android", serial: "Hana", booting: true },
  };
  const { run } = await draw([locked, emulator, booting], listOf);
  expect(run.callsOf(devicesService.glance)).toEqual([]);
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

test("a device's page on a phone glances at it as it opens, and anew from the bar, and saves no screenshot", async () => {
  const { run, frame } = await draw([pixel], page(pixel));
  expect(document.body.textContent).toContain("The live screen shows in Matter on studio.");
  expect(whole()).toEqual(wholeOf(`${pixel.id} 1`));
  run.on(devicesService.glance, () => glanced("anew"));
  await act(async () => frame.actions().dock?.onSelect?.());
  expect(whole()).toEqual(wholeOf("anew"));
  expect(run.callsOf(devicesService.glance)).toEqual([
    { id: pixel.id },
    { id: pixel.id, fresh: true },
  ]);
  expect(run.callsOf(devicesService.takeScreenshot)).toEqual([]);
  expect(
    frame
      .actions()
      .more.flat()
      .map(({ label }) => label),
  ).toEqual(["Open a link", "Switch to dark", "Open dev menu"]);
});

test("a picture in parts is joined of one taking alone: one gone midway begins again, in the list and on the page", async () => {
  const mia = phoneNamed("Mia");
  for (const node of [listOf, page(mia)]) {
    const asked: string[] = [];
    // Another phone takes a new one before the rest of the first is asked for.
    const answers = (_id: string, rest?: Rest) => {
      asked.push(rest ? `${rest.taking} ${rest.part}` : "begins");
      if (rest?.taking === "one") throw testFailure({ code: "GLANCE_GONE", message: "Gone." });
      const taking = asked.length === 1 ? "one" : "two";
      const image = btoa(`${taking} whole`);
      const half = rest ? image.slice(5) : image.slice(0, 5);
      return { ...glanced(""), taking, parts: 2, image: half };
    };
    await draw([mia], node, {}, {}, answers);
    expect(asked).toEqual(["begins", "one 1", "begins", "two 1"]);
    if (node === listOf) expect(shows("Mia")).toBe("small:two whole");
    else expect(whole()).toEqual(wholeOf("two whole"));
    expect(document.body.textContent).not.toContain("Gone.");
    await act(async () => root?.unmount());
  }
});

test("an emulator's page on a phone pictures it once it has booted, and not before", async () => {
  const lea = (booting: boolean): Device => ({
    ...phoneNamed("Lea"),
    kind: "emulator",
    state: "ready",
    screen: { platform: "android", serial: "Lea", ...(booting ? { booting } : {}) },
  });
  // The list beside it is out of sight.
  vi.stubGlobal("IntersectionObserver", Observer);
  const { run, frame, state } = await draw([lea(true)], viewOf);
  await act(async () => tile("Lea").click());
  expect(run.callsOf(devicesService.glance)).toEqual([]);
  expect(frame.actions().dock).toMatchObject({ label: "Take a new picture", disabled: true });
  await act(async () => run.set(devicesService.state, { ...state, devices: [lea(false)] }));
  expect(run.callsOf(devicesService.glance)).toEqual([{ id: "Lea" }]);
  expect(whole()).toEqual(wholeOf("Lea 1"));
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
  expect(off.run.callsOf(devicesService.glance)).toEqual([]);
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
