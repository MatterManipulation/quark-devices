// @vitest-environment jsdom
// What a shown Android screen asks the hub for, with the screen client as installed
// here (`scripts/quiet-screens.mjs`): each request runs adb on the person's phone.
import { DeviceClientProvider, useDeviceClient } from "@expo/hub-client";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The phone behind the hub, as the test sets it. */
const upright = {
  answers: true,
  answerMs: 0,
  pose: "portrait",
  size: { width: 576, height: 1280 },
};
const phone = { ...upright };
let asked: string[] = [];
type Socket = { onmessage?: (event: { data: string }) => void };
let sockets: Socket[] = [];
/** What the window reads of it. */
let device: Pick<ReturnType<typeof useDeviceClient>, "screen" | "foregroundApp" | "rotate">;
const root = createRoot(document.createElement("div"));

async function hub(input: string, init?: RequestInit) {
  const path = new URL(input).pathname;
  asked.push([init?.method ?? "GET", path, init?.body].filter(Boolean).join(" "));
  if (path === "/api/orientation") {
    phone.pose = JSON.parse(String(init?.body)).orientation;
    return Response.json({ ok: true, orientation: { pose: phone.pose } });
  }
  if (path === "/api/foreground")
    return Response.json({ ok: true, app: { packageName: "com.example.app", debuggable: true } });
  if (path !== "/api" || !phone.answers) return new Response("", { status: 503 });
  // The pose is the one it had when asked, however late the answer.
  const answer = { stream: { transport: "websocket" }, pose: phone.pose, size: phone.size };
  if (phone.answerMs) await new Promise((resolve) => setTimeout(resolve, phone.answerMs));
  return Response.json(answer);
}

function Screen() {
  const { screen, foregroundApp, rotate } = useDeviceClient();
  device = { screen, foregroundApp, rotate };
  return null;
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  Object.assign(phone, upright);
  asked = [];
  sockets = [];
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => hub(input, init));
  vi.stubGlobal("VideoDecoder", class {});
  vi.stubGlobal("EncodedVideoChunk", class {});
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 1;
      onmessage: Socket["onmessage"];
      constructor() {
        sockets.push(this);
      }
      send() {}
      close() {}
    },
  );
});
afterEach(() => {
  act(() => root.render(null));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const options = { baseUrl: "http://hub", device: "PHONE", streamMode: "h264", token: "t" } as const;
async function show() {
  act(() =>
    root.render(
      <DeviceClientProvider platform="android" options={options}>
        <Screen />
      </DeviceClientProvider>,
    ),
  );
  await pass(100);
}
/** The video starts again at another size, as a turned display makes it. */
const turned = (width: number, height: number) =>
  act(async () =>
    sockets.at(-1)?.onmessage?.({
      data: JSON.stringify({ type: "video-session", size: { width, height } }),
    }),
  );

test("a still screen asks for nothing but the app in front", async () => {
  phone.answers = false;
  await show();
  await pass(3000);
  // Until the hub answers once, it's asked again: Rotate needs to know the device.
  expect(asked.filter((each) => each === "GET /api").length).toBeGreaterThan(1);
  phone.answers = true;
  await pass(3000);
  asked = [];
  await pass(60_000);
  expect(asked).toEqual(Array(12).fill("GET /api/foreground"));
  expect(device.foregroundApp?.id).toBe("com.example.app");
});

/** Presses Rotate, once or with a moment between; answers the poses it sent the phone to. */
async function rotate(times = 1) {
  asked = [];
  for (let press = 0; press < times; press++) {
    await act(async () => device.rotate());
    await pass(50);
  }
  await pass(1000);
  return asked.flatMap((each) => /^POST .*"orientation":"(\w+)"/.exec(each)?.[1] ?? []);
}

test("Rotate turns on from the pose the device has, turned by hand or half round", async () => {
  await show();
  expect(await rotate()).toEqual(["landscape_left"]);
  await pass(3000);
  // Half round: the video's size is the same, so nothing says so until it's asked.
  phone.pose = "landscape_right";
  expect(await rotate()).toEqual(["portrait"]);
  await pass(3000);
  phone.answerMs = 200;
  phone.pose = "landscape_right";
  await turned(1280, 576);
  await pass(50);
  expect(await rotate()).toEqual(["portrait"]);
});

test("Rotate waits out a read from before the phone was turned", async () => {
  phone.answerMs = 200;
  await show();
  phone.pose = "landscape_right";
  expect(await rotate()).toEqual(["portrait"]);
});

test("Rotate pressed twice fast turns twice", async () => {
  await show();
  phone.answerMs = 200;
  phone.pose = "landscape_right";
  expect(await rotate(2)).toEqual(["portrait", "landscape_left"]);
});

test("the frame turns with the video, and a late answer doesn't turn it back", async () => {
  await show();
  expect(device.screen).toMatchObject({ width: 576, height: 1280 });
  asked = [];
  await turned(1280, 576);
  await pass(100);
  expect(asked).toEqual([]);
  // Rotate's read still says the size from before the turn.
  await rotate();
  expect(asked).toContain("GET /api");
  expect(device.screen).toMatchObject({ width: 1280, height: 576 });
});
