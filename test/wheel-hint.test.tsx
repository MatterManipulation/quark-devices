// @vitest-environment jsdom
// The wheel over an Android screen: Devices can't pass it on (the hub's input
// socket takes no scroll), so the screen says to drag instead, for a moment.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { useWheelHint, WHEEL_HINT } from "../ui/use-wheel-hint.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let seen: ReturnType<typeof useWheelHint>;
function Probe({ platform }: { platform: "android" | "ios" }) {
  seen = useWheelHint(platform);
  return null;
}
const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  vi.useRealTimers();
});

test("the wheel over an Android screen says to drag, then the note goes", () => {
  vi.useFakeTimers();
  act(() => root.render(<Probe platform="android" />));
  expect(seen.note).toBeUndefined();
  act(() => seen.onWheel());
  expect(seen.note).toBe(WHEEL_HINT);
  expect(WHEEL_HINT).toBe("An Android screen scrolls by dragging.");
  act(() => vi.advanceTimersByTime(4000));
  expect(seen.note).toBeUndefined();
});

test("the wheel over an iPhone simulator scrolls it, with no note", () => {
  act(() => root.render(<Probe platform="ios" />));
  act(() => seen.onWheel());
  expect(seen.note).toBeUndefined();
});
