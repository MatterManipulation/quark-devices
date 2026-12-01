// @vitest-environment jsdom
// Connect a phone over Wi-Fi: pairing is offered first, and a device that needs
// no pairing connects by its address without one; its failure says what adb said.

import { testClient, testWindowPort } from "@matter/testing";
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ConnectFailed } from "../src/errors.js";
import { type DevicesState, devicesService } from "../src/service.js";
import ui from "../ui/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAID = "failed to connect to '127.0.0.1:6556': Connection refused";
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const typeInto = (input: HTMLInputElement, text: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

test("Connect by address is there before any Pair, and its failure says what adb said", async () => {
  const failure = new ConnectFailed({ said: SAID });
  const run = testWindowPort();
  run.fail(devicesService.connect, {
    code: failure.code,
    message: failure.message,
    ...(failure.detail !== undefined ? { detail: failure.detail } : {}),
  });
  const ready = { state: "ready" } as const;
  const state: DevicesState = {
    hub: { kind: "off" },
    devices: [],
    guidance: { kind: "sections", phones: ready, emulators: ready, simulators: ready },
    usbHelp: null,
    drivers: {},
  };
  run.set(devicesService.state, state);
  run.set(devicesService.sizes, {});
  const View = ui.View;
  if (!View) throw new Error("Devices has no View");
  await act(async () =>
    root.render(
      run.window(
        <Suspense fallback={null}>
          <View client={testClient()} />
        </Suspense>,
      ).element,
    ),
  );
  const open = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Connect a phone over Wi-Fi or USB",
  );
  await act(async () => open?.click());
  const forms = [...host.querySelectorAll("form")].map((form) => form.getAttribute("aria-label"));
  // Pairing comes first, for Android 11 and up.
  expect(forms).toEqual(["Pair with a code", "Connect by address"]);
  const byAddress = host.querySelector<HTMLFormElement>('form[aria-label="Connect by address"]');
  const input = byAddress?.querySelector("input");
  if (!byAddress || !input) throw new Error("no Connect by address");
  act(() => typeInto(input, "127.0.0.1:6556"));
  const connect = byAddress.querySelector<HTMLButtonElement>('button[type="submit"]');
  expect(input.value).toBe("127.0.0.1:6556");
  expect(connect?.disabled).toBe(false);
  await act(async () => {
    connect?.click();
  });
  expect(run.callsOf(devicesService.connect)).toContainEqual({ address: "127.0.0.1:6556" });
  expect(host.textContent).toContain(SAID);
  expect(host.textContent).not.toContain("adb said:");
});
