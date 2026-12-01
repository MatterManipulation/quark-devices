// @vitest-environment jsdom
// Devices' window across computers, by testPeers: the list holds each
// computer's devices under its name, a pick of another's opens there; and
// where the person isn't at the computer (a phone, another computer's Matter)
// what only that computer's own Matter can do says where it is done instead.
import {
  type TestComputer,
  testClient,
  testLoopback,
  testPeers,
  testWindowPort,
} from "@matter/testing";
import { act, type ReactNode, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Device, type DevicesState, devicesService } from "../src/service.js";
import ui from "../ui/index.js";
import { views } from "../ui/views.js";

// The screen client, as the provider is told: streaming only where enabled,
// from the address it is told, with the app in front `told` says.
const told = vi.hoisted(() => ({
  baseUrl: "",
  pressed: [] as string[],
  front: null as null | { id: string; debuggable: boolean },
}));
vi.mock("@expo/hub-client", async () => {
  const { createContext, createElement, useContext } = await import("react");
  const Enabled = createContext(false);
  return {
    useDeviceClient: () => {
      const on = useContext(Enabled);
      return {
        status: on ? "streaming" : "idle",
        framePresented: on,
        screen: null,
        foregroundApp: on ? told.front : null,
        rotate: () => told.pressed.push("rotate"),
        reload: () => told.pressed.push("reload"),
        pressButton: (button: string) => told.pressed.push(button),
      };
    },
    DeviceClientProvider: ({
      options,
      children,
    }: {
      options: { enabled: boolean; baseUrl: string };
      children: ReactNode;
    }) => {
      told.baseUrl = options.baseUrl;
      return createElement(Enabled.Provider, { value: options.enabled }, children);
    },
    displayScreen: () => null,
    DeviceScreen: () =>
      useContext(Enabled)
        ? createElement("div", { role: "img", "aria-label": "Stand-in screen" })
        : null,
  };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READY = { state: "ready" } as const;
/** An emulator adb names emulator-5554 on whichever computer runs it. */
const avd = (name: string): Device => ({
  id: "emulator-5554",
  name,
  kind: "emulator",
  tablet: false,
  startable: false,
  state: "ready",
  screen: { platform: "android", serial: "emulator-5554" },
});
const phone: Device = {
  id: "R3CN90TEST1",
  name: "Pixel 9",
  kind: "phone",
  detail: "Android 16",
  tablet: false,
  startable: false,
  state: "off",
};

/** One computer's Devices, holding `devices`; a screenshot is taken at /shots/1.png. */
function computer(devices: readonly Device[], failing: { discover?: string } = {}) {
  const run = testWindowPort();
  run.on(devicesService.takeScreenshot, () => ({ path: "/shots/1.png" }));
  if (failing.discover) {
    run.fail(devicesService.discover, { code: "ADB_UNAVAILABLE", message: failing.discover });
  }
  const state: DevicesState = {
    hub: { kind: "ready", url: "http://127.0.0.1:9", token: "test" },
    devices,
    drivers: {},
    usbHelp: null,
    guidance: { kind: "sections", phones: READY, emulators: READY, simulators: READY },
  };
  run.set(devicesService.state, state);
  run.set(devicesService.sizes, {});
  return run;
}

const pathOf = vi.fn(() => "/Users/me/app.apk");
const openPath = vi.fn(async () => {});
const pickSaveFile = vi.fn(async () => null);
const client = testClient({
  fileUrl: (path: string) => `http://matter.test${path}`,
  pathOf,
  pickSaveFile,
  openPath,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  pathOf.mockClear();
  told.pressed = [];
  told.front = null;
  // The stage brings a pick into view.
  Element.prototype.scrollIntoView = () => {};
  // A screenshot is read for the clipboard, and copied.
  vi.stubGlobal("fetch", async () => new Response(new Blob(["png"])));
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(readonly items: unknown) {}
    },
  );
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write: async () => {} },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** Devices' window, of the first computer given, at `params`. */
async function windowOf(
  computers: readonly [TestComputer, ...TestComputer[]],
  params: { device?: string; connect?: true } = {},
  loopback: ReturnType<typeof testLoopback> | null = null,
) {
  const View = ui.View;
  if (!View) throw new Error("No Devices view");
  const peers = testPeers(computers, { views });
  const inner = (
    <Suspense>
      <View client={client} />
    </Suspense>
  );
  const win = peers.window(loopback ? loopback.wrap(inner) : inner, {
    at: { view: "main", params },
  });
  await act(async () => root.render(win.element));
  await act(async () => {});
  return { peers, win };
}

const rowsOn = (name: string) =>
  [...host.querySelectorAll(`nav[aria-label="Devices on ${name}"] .devices-row-name`)].map(
    (row) => row.textContent,
  );
const button = (label: string, within: ParentNode = host) =>
  [...within.querySelectorAll<HTMLElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === label,
  );
const press = (element: HTMLElement | undefined) => act(async () => element?.click());

test("each computer's devices are listed under its name, the window's own first, the same ID on both current only on its own", async () => {
  await windowOf(
    [
      { name: "mac", port: computer([avd("Mac AVD")]) },
      { name: "tower", port: computer([avd("Tower AVD"), phone]) },
    ],
    { device: "emulator-5554" },
  );
  expect(
    [...host.querySelectorAll(".matter-computer-name")].map((head) => head.textContent),
  ).toEqual(["mac", "tower"]);
  expect(rowsOn("mac")).toEqual(["Mac AVD"]);
  expect(rowsOn("tower")).toEqual(["Pixel 9", "Tower AVD"]);
  expect(
    [...host.querySelectorAll('.devices-row[aria-current="true"]')].map((row) => row.textContent),
  ).toEqual([expect.stringContaining("Mac AVD")]);
});

test("another computer's device and its Connect a phone open in its own Devices window, the same phone's serial on both", async () => {
  const { win } = await windowOf([
    { name: "mac", port: computer([phone]) },
    { name: "tower", port: computer([phone]) },
  ]);
  const tower = host.querySelector('nav[aria-label="Devices on tower"]') ?? host;
  await press(
    button("Pixel 9", tower) ?? tower.querySelector<HTMLElement>(".devices-row") ?? undefined,
  );
  await press(button("Connect a phone over Wi-Fi or USB", tower));
  // Nothing of it reaches the Mac's Devices.
  expect(win.navigationRequests).toEqual([
    { on: "tower", how: "navigate", view: "main", params: { device: "R3CN90TEST1" } },
    { on: "tower", how: "navigate", view: "main", params: { connect: true } },
  ]);
});

test("a computer whose devices can't be read says why under its name", async () => {
  const tower = computer([]);
  tower.lose(devicesService.state, {
    code: "QUARK_STOPPED",
    message: "Devices isn't running on tower.",
  });
  await windowOf([
    { name: "mac", port: computer([]) },
    { name: "tower", port: tower },
  ]);
  // Said by the kit's OnEach under its name.
  expect(host.textContent).toContain("Devices isn't running on tower.");
});

test("with one computer the list is as it always was, with no computer's name", async () => {
  await windowOf([{ name: "tower", port: computer([phone]) }]);
  expect(host.querySelector(".matter-computer-name")).toBeNull();
  expect(host.querySelector('nav[aria-label="Devices"]')).not.toBeNull();
});

/** Tower's window, its emulator on the stage, the person `here` or not. */
const towerStage = (here: boolean) =>
  windowOf([{ name: "tower", port: computer([avd("Tower AVD")]), here }], {
    device: "emulator-5554",
  });

/** How this device carries tower's ports here: each ask, answered as the test says. */
function carrier() {
  const asked: string[] = [];
  const forwards: {
    open: (port: number) => Promise<void>;
    ends: (why: unknown) => Promise<void>;
  }[] = [];
  const loopback = testLoopback({
    forward: (computer, _installation, port, ended) => {
      asked.push(`${computer} ${port}`);
      return new Promise((resolve) => {
        forwards.push({
          open: (local) =>
            act(async () => resolve({ port: local, end: () => void asked.push(`end ${local}`) })),
          ends: (why) => act(async () => ended(why)),
        });
      });
    },
  });
  return { asked, forwards, loopback };
}
/** Tower's window from another of the person's computers, its phone on the
 * stage, `driven` by an agent or not. */
async function towerAway(driven = false) {
  const carried = carrier();
  const tower = computer([]);
  tower.set(devicesService.state, {
    hub: { kind: "ready", url: "http://127.0.0.1:9", token: "test" },
    devices: [{ ...phone, state: "ready", screen: { platform: "android", serial: phone.id } }],
    drivers: driven ? { [phone.id]: "agents" } : {},
    usbHelp: null,
    guidance: { kind: "sections", phones: READY, emulators: READY, simulators: READY },
  } satisfies DevicesState);
  await windowOf(
    [{ name: "tower", port: tower, here: false }],
    { device: phone.id },
    carried.loopback,
  );
  return { ...carried, calls: tower.calls };
}
const THROUGH_THE_VIEW = ["Back", "Home", "Recent apps", "Rotate", "Reload app", "Power"];

test("from another of the person's computers, the screen comes through Matter's port here, with every button", async () => {
  told.front = { id: "com.example.app", debuggable: true };
  const { asked, forwards } = await towerAway();
  expect(asked).toEqual(["tower 9"]);
  const frame = () => host.querySelector(".devices-frame");
  expect(frame()?.textContent).toContain("Getting the screen");
  expect(frame()?.textContent).not.toContain("shows in Matter on");
  expect(host.querySelector('[aria-label="Stand-in screen"]')).toBeNull();
  for (const label of THROUGH_THE_VIEW) expect(button(label), label).toBeUndefined();
  await forwards[0]?.open(5200);
  expect(told.baseUrl).toBe("http://127.0.0.1:5200/away/vendor/serve-emu");
  expect(host.querySelector('[aria-label="Stand-in screen"]')).not.toBeNull();
  expect(frame()?.textContent).not.toContain("Getting the screen");
  for (const label of THROUGH_THE_VIEW) await press(button(label));
  expect(told.pressed).toEqual(["back", "home", "recents", "rotate", "reload", "power"]);
});

test("from another of the person's computers, the first tap on the screen takes it over, once it shows", async () => {
  const { forwards, calls } = await towerAway(true);
  const tap = () =>
    act(async () => {
      host
        .querySelector(".devices-frame")
        ?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
  const taken = () => calls.filter(({ member }) => member === "takeOver").length;
  await tap();
  expect(taken()).toBe(0);
  await forwards[0]?.open(5200);
  await tap();
  expect(taken()).toBe(1);
});

test("as the way to the screen ends, its place says where it shows, why, and tries again at a press", async () => {
  const { asked, forwards } = await towerAway();
  await forwards[0]?.open(5200);
  await forwards[0]?.ends(new Error("Matter can't reach tower right now."));
  const frame = host.querySelector(".devices-frame");
  expect(frame?.textContent).toContain("Its screen shows in Matter on tower.");
  expect(frame?.textContent).toContain("Matter can't reach tower right now.");
  expect(host.querySelector('[aria-label="Stand-in screen"]')).toBeNull();
  for (const label of THROUGH_THE_VIEW) expect(button(label), label).toBeUndefined();
  expect(button("Take screenshot")).toBeDefined();
  await press(button("Try again"));
  expect(asked).toEqual(["tower 9", "end 5200", "tower 9"]);
});

test("at the computer nothing is carried: the screen comes from the device view itself", async () => {
  const { asked, loopback } = carrier();
  await windowOf(
    [{ name: "tower", port: computer([avd("Tower AVD")]), here: true }],
    { device: "emulator-5554" },
    loopback,
  );
  expect(told.baseUrl).toBe("http://127.0.0.1:9/vendor/serve-emu");
  expect(asked).toEqual([]);
});

test("on a phone, the screen says where it shows, and its buttons through the device view aren't offered", async () => {
  await towerStage(false);
  const frame = host.querySelector(".devices-frame");
  expect(frame?.textContent).toContain("Its screen shows in Matter on tower.");
  expect(host.querySelector('[aria-label="Stand-in screen"]')).toBeNull();
  for (const label of ["Back", "Home", "Recent apps", "Rotate"])
    expect(button(label)).toBeUndefined();
  expect(button("Take screenshot")).toBeDefined();
});

test("at the computer, the screen and its buttons are as before", async () => {
  await towerStage(true);
  expect(host.querySelector('[aria-label="Stand-in screen"]')).not.toBeNull();
  for (const label of ["Back", "Home", "Recent apps", "Rotate"])
    expect(button(label)).toBeDefined();
});

/** Takes a screenshot from the toolbar: what is offered beside it. */
async function screenshotOffer() {
  await press(button("Take screenshot"));
  await act(async () => {});
  return host.querySelector('.devices-tool-note[role="status"]')?.textContent;
}

test("away from the computer, a screenshot is copied and not offered to save", async () => {
  await towerStage(false);
  expect(await screenshotOffer()).toBe("Copied");
});

test("at the computer, a screenshot is copied and offered to save, as before", async () => {
  await towerStage(true);
  expect(await screenshotOffer()).toBe("CopiedSave…");
});

/** A file dragged over the screen and dropped: what the screen said meanwhile. */
async function dropped() {
  const screen = host.querySelector(".devices-frame");
  if (!screen) throw new Error("No screen");
  const carrying = (type: string) =>
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      dataTransfer: { files: [new File(["apk"], "app.apk")] },
    });
  await act(async () => screen.dispatchEvent(carrying("dragover")));
  const said = host.querySelector("[data-drop]")?.textContent;
  await act(async () => screen.dispatchEvent(carrying("drop")));
  return said;
}

test("away from the computer, a file dropped on the screen does nothing and says where to drop it", async () => {
  await towerStage(false);
  expect(await dropped()).toBe("Drop files on it in Matter on tower");
  expect(pathOf).not.toHaveBeenCalled();
});

test("at the computer, a file dropped on the screen is taken by its path, as before", async () => {
  await towerStage(true);
  expect(await dropped()).toMatch(/^Drop an \.apk to install it/);
  expect(pathOf).toHaveBeenCalledTimes(1);
});

test("Connect a phone offers where it runs with several computers, and its USB step names the computer away from it", async () => {
  await windowOf(
    [
      { name: "tower", port: computer([]), here: false },
      { name: "mac", port: computer([]) },
    ],
    { connect: true },
  );
  expect(host.querySelector('.devices-connect [aria-label="Run on"]')).not.toBeNull();
  await press(host.querySelector<HTMLElement>('input[value="usb"]') ?? undefined);
  expect(host.querySelector(".devices-steps")?.textContent).toContain(
    "Plug the phone into tower, unlock it",
  );
});

test("another computer's block asks it to find its devices, and says it is looking until it has", async () => {
  // The same phone's serial on both.
  const mac = computer([phone]);
  const tower = computer([phone]);
  const release = tower.hold(devicesService.discover);
  await windowOf([
    { name: "mac", port: mac },
    { name: "tower", port: tower },
  ]);
  expect(tower.calls.map(({ member }) => member)).toContain("discover");
  expect(mac.calls.map(({ member }) => member)).not.toContain("discover");
  const block = () => host.querySelector('nav[aria-label="Devices on tower"]')?.textContent;
  expect(block()).toContain("Looking for devices…");
  await act(async () => release());
  expect(block()).not.toContain("Looking for devices…");
  expect(rowsOn("tower")).toEqual(["Pixel 9"]);
  expect(rowsOn("mac")).toEqual(["Pixel 9"]);
});

test("another computer that couldn't look for its devices says why under its name", async () => {
  await windowOf([
    { name: "mac", port: computer([]) },
    { name: "tower", port: computer([], { discover: "adb didn't answer on tower." }) },
  ]);
  expect(host.querySelector('nav[aria-label="Devices on tower"]')?.textContent).toContain(
    "adb didn't answer on tower.",
  );
});

test("logs opened for one computer's device don't open for another's of the same serial when the window moves there", async () => {
  const mac = computer([avd("Mac AVD")]);
  const tower = computer([avd("Tower AVD")]);
  await windowOf(
    [
      { name: "mac", port: mac },
      { name: "tower", port: tower },
    ],
    {
      device: "emulator-5554",
    },
  );
  await press(button("Show logs"));
  expect(host.querySelector('section[aria-label="Log of Mac AVD"]')).not.toBeNull();
  // The window moves to the Tower's emulator-5554, drawn with the same code.
  await windowOf(
    [
      { name: "tower", port: tower },
      { name: "mac", port: mac },
    ],
    {
      device: "emulator-5554",
    },
  );
  expect(host.querySelector(".devices-logs")).toBeNull();
  expect(tower.calls.map(({ member }) => member)).not.toContain("logFollow");
});

/** Tower's window, its emulator on the stage while an agent drives it, the person `here` or not. */
async function drivenStage(here: boolean) {
  const tower = computer([avd("Tower AVD")]);
  tower.set(devicesService.state, {
    hub: { kind: "ready", url: "http://127.0.0.1:9", token: "test" },
    devices: [avd("Tower AVD")],
    drivers: { "emulator-5554": "agents" },
    usbHelp: null,
    guidance: { kind: "sections", phones: READY, emulators: READY, simulators: READY },
  } satisfies DevicesState);
  await windowOf([{ name: "tower", port: tower, here }], { device: "emulator-5554" });
  const screen = host.querySelector(".devices-frame");
  await act(async () => {
    screen?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    screen?.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
  });
  return tower.calls.filter(({ member }) => member === "takeOver");
}

test("on a phone, a tap or scroll where the screen would be doesn't take it over from the agent", async () => {
  expect(await drivenStage(false)).toEqual([]);
});

test("at the computer, the person's first tap on the screen takes it over from the agent, as before", async () => {
  expect((await drivenStage(true)).length).toBeGreaterThan(0);
});

test.each([
  ["starting", { kind: "starting" }],
  ["failed", { kind: "failed", message: "The device view didn't start." }],
] as const)(
  "while its device view is %s, a ready device keeps the tools that go through the backend",
  async (_, hub) => {
    const tower = computer([avd("Tower AVD")]);
    tower.set(devicesService.state, {
      hub,
      devices: [avd("Tower AVD")],
      drivers: {},
      usbHelp: null,
      guidance: { kind: "sections", phones: READY, emulators: READY, simulators: READY },
    } satisfies DevicesState);
    await windowOf([{ name: "tower", port: tower }], { device: "emulator-5554" });
    for (const label of ["Take screenshot", "Open a link", "Show logs"])
      expect(button(label), label).toBeDefined();
    // Those through the device view wait for it.
    for (const label of ["Back", "Home", "Rotate"]) expect(button(label), label).toBeUndefined();
  },
);

test("away from the computer, where the app on screen can't be known, Dev menu is offered and Logs follows the whole device at once", async () => {
  await towerStage(false);
  expect(button("Open dev menu")).toBeDefined();
  await press(button("Show logs"));
  const log = host.querySelector(".devices-logs");
  expect(log?.textContent).not.toContain("Open an app on the device to see its log");
  expect(log?.querySelector('[aria-label="Whose log"]')).toBeNull();
});

test("at the computer, with no app on screen known yet, Logs waits for one as before", async () => {
  await towerStage(true);
  expect(button("Open dev menu")).toBeUndefined();
  await press(button("Show logs"));
  expect(host.querySelector(".devices-logs")?.textContent).toContain(
    "Open an app on the device to see its log",
  );
});

test("a screenshot whose picture couldn't be fetched says so, and offers to take it again", async () => {
  await towerStage(false);
  vi.stubGlobal("fetch", async () => new Response("gone", { status: 404 }));
  expect(await screenshotOffer()).toBe("Couldn't get the picture.Take again");
});

test("a screenshot the clipboard didn't take says so, and offers to open it", async () => {
  await towerStage(false);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write: async () => Promise.reject(new Error("Not allowed")) },
  });
  expect(await screenshotOffer()).toBe("Couldn't copy it to the clipboard.Open");
  await press(button("Open"));
  expect(openPath).toHaveBeenCalledWith("/shots/1.png");
});

test("with the window's own computer away, its entry is kept with what it last read, beside the other's", async () => {
  const mac = computer([phone]);
  const tower = computer([avd("Tower AVD")]);
  const { peers } = await windowOf([
    { name: "tower", port: tower },
    { name: "mac", port: mac },
  ]);
  await act(async () => void peers.away("tower"));
  expect(
    [...host.querySelectorAll(".matter-computer-name")].map((head) => head.textContent),
  ).toEqual(["tower", "mac"]);
  expect(rowsOn("tower")).toEqual(["Tower AVD"]);
  expect(rowsOn("mac")).toEqual(["Pixel 9"]);
  expect(host.querySelector(".devices-lists")?.textContent).not.toContain("Something went wrong");
});

test("with nothing listed and adb to set up on both, each block says it in one quiet line, the steps once, in the pane", async () => {
  const needsAdb = {
    state: "needs",
    line: "Needs adb from this computer's system.",
    steps: [
      {
        kind: "action",
        text: "Then come back here.",
        action: { id: "check-adb" },
        label: "Check again",
      },
    ],
  } as const;
  const setUp = (run: ReturnType<typeof computer>) =>
    run.set(devicesService.state, {
      hub: { kind: "off" },
      devices: [],
      drivers: {},
      usbHelp: null,
      guidance: { kind: "sections", phones: needsAdb, emulators: READY, simulators: READY },
    });
  const tower = computer([]);
  const mac = computer([]);
  setUp(tower);
  setUp(mac);
  const { win } = await windowOf([
    { name: "tower", port: tower },
    { name: "mac", port: mac },
  ]);
  for (const name of ["tower", "mac"])
    expect(host.querySelector(`nav[aria-label="Devices on ${name}"]`)?.textContent, name).toContain(
      "Needs setup",
    );
  // The set-up's sentence and Check again, once: the window's own, in its pane.
  expect(host.textContent?.split("Needs adb from this computer's system.")).toHaveLength(2);
  expect(button("Check again")).toBeDefined();
  expect(
    [...host.querySelectorAll("button")].filter((each) => each.textContent === "Check again"),
  ).toHaveLength(1);
  // The Mac's line opens the Mac's Devices here, where its pane says its set-up.
  await press(
    button("Needs setup", host.querySelector('nav[aria-label="Devices on mac"]') ?? host),
  );
  expect(win.navigationRequests.filter(({ on }) => on === "mac")).toEqual([
    { on: "mac", how: "navigate", view: "main", params: {} },
  ]);
});
