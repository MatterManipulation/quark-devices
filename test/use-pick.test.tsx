// @vitest-environment jsdom
// The person's pick and Connect a phone: what each leaves on the stage.
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Device, DevicesState } from "../src/service.js";
import { usePick } from "../ui/use-pick.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PHONE: Device = {
  id: "R3CN90TEST1",
  kind: "phone",
  name: "Pixel 9",
  startable: false,
  tablet: false,
  state: "ready",
  screen: { platform: "android", serial: "R3CN90TEST1" },
};
const EMULATOR: Device = {
  id: "avd:phone",
  kind: "emulator",
  name: "Android phone",
  startable: true,
  tablet: false,
  state: "off",
};

let seen: ReturnType<typeof usePick>;
function Probe({ drivers }: { drivers: DevicesState["drivers"] }) {
  const [at, setAt] = useState<{ device: string | undefined; connecting: boolean }>({
    device: undefined,
    connecting: false,
  });
  seen = usePick(
    { devices: [PHONE, EMULATOR], drivers },
    {
      ...at,
      choose: (id) =>
        setAt((before) =>
          id === "connect" ? { ...before, connecting: true } : { device: id, connecting: false },
        ),
    },
  );
  return null;
}
let root: ReturnType<typeof createRoot>;
const driven = (drivers: DevicesState["drivers"]) =>
  act(() => root.render(<Probe drivers={drivers} />));
const shown = () => seen.shown.map((device) => device.id);

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

test("a phone stays on the stage while it has a driver, whatever the person picks", () => {
  driven({ [PHONE.id]: "agents" });
  expect(shown()).toEqual([PHONE.id]);
  act(() => seen.choose("connect"));
  expect(seen.connecting).toBe(true);
  expect(shown()).toEqual([PHONE.id]);
  act(() => seen.choose(EMULATOR.id));
  expect(seen.connecting).toBe(false);
  expect(shown()).toEqual([PHONE.id, EMULATOR.id]);
  // Taken over, it is still on the stage; with no driver, only the pick is.
  driven({ [PHONE.id]: "person" });
  expect(shown()).toEqual([PHONE.id, EMULATOR.id]);
  driven({});
  expect(shown()).toEqual([EMULATOR.id]);
});

const scrollRequests: string[] = [];
function Routed({ device }: { device: string }) {
  const pick = usePick(
    { devices: [PHONE, EMULATOR], drivers: {} },
    { device, connecting: false, choose: () => {} },
  );
  return [PHONE, EMULATOR].map((each) => (
    <div
      key={each.id}
      ref={(element) => {
        if (element)
          element.scrollIntoView = () => {
            scrollRequests.push(each.id);
          };
        pick.place(each.id, element);
      }}
    />
  ));
}

test("a routed device requests its own screen in view on opening and when the route changes", () => {
  scrollRequests.length = 0;
  act(() => root.render(<Routed device={EMULATOR.id} />));
  expect(scrollRequests).toEqual([EMULATOR.id]);
  act(() => root.render(<Routed device={PHONE.id} />));
  expect(scrollRequests).toEqual([EMULATOR.id, PHONE.id]);
});
