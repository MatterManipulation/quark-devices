// @vitest-environment jsdom
// The person's first input on a device agents drive takes it over: a press, a
// key, or the wheel, heard before the screen's own listeners hear it.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { takeOverInput } from "../ui/take-over.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

/** How many times the person's inputs on a screen would take it over. */
function takes(agents: boolean) {
  let taken = 0;
  act(() =>
    root.render(
      <section {...takeOverInput(agents, () => taken++)}>
        <canvas data-screen />
      </section>,
    ),
  );
  const screen = host.querySelector("[data-screen]");
  if (!screen) throw new Error("no screen");
  // The screen client listens on the screen itself, and stops nothing from reaching it.
  let reached = 0;
  for (const type of ["pointerdown", "keydown", "wheel"]) {
    screen.addEventListener(type, () => reached++);
    act(() => void screen.dispatchEvent(new Event(type, { bubbles: true })));
  }
  return { taken, reached };
}

test("a press, a key and the wheel each take over a device agents drive", () => {
  expect(takes(true)).toEqual({ taken: 3, reached: 3 });
});

test("on a device nobody drives they take nothing over", () => {
  expect(takes(false)).toEqual({ taken: 0, reached: 3 });
});
