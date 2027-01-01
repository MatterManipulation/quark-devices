// @vitest-environment jsdom
// The log's rows: lines that arrive are drawn, those already there are left alone.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { NumberedLogLine } from "../src/service.js";
import { LogsPanel } from "../ui/logs.js";

const log = vi.hoisted(() => ({ lines: [] as readonly unknown[] }));
vi.mock("@matter/sdk/window", async (original) => ({
  ...(await original<typeof import("@matter/sdk/window")>()),
  useLive: () => true,
}));
vi.mock("../ui/here.js", () => ({ useElsewhere: () => false }));
vi.mock("../ui/use-log-follow.js", () => ({ useLogFollow: () => ({}) }));
vi.mock("../ui/use-log-lines.js", () => ({
  useLogLines: () => ({ lines: log.lines, clear: () => undefined }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Rows drawn: only a row reads its line's time. */
let drawn = 0;
const line = (seq: number): NumberedLogLine => ({
  seq,
  level: "info",
  source: "app",
  message: `line ${seq}`,
  get at() {
    drawn += 1;
    return 0;
  },
});
const lines = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, at) => line(from + at));

const host = document.createElement("div");
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));
const show = (held: readonly unknown[]) => {
  log.lines = held;
  drawn = 0;
  act(() =>
    root.render(<LogsPanel id="phone" name="Phone" ready app={{ id: "app" }} close={() => {}} />),
  );
};
const messages = () =>
  [...host.querySelectorAll(".devices-log-message")].map((message) => message.textContent);

test("lines that arrive are the only rows drawn, also as the oldest go", () => {
  const held = lines(1, 2000);
  show(held);
  expect(drawn).toBe(2000);
  const oldest = () => host.querySelector(".devices-log-group")?.getAttribute("style");
  const style = oldest();

  const after = [...held.slice(30), ...lines(2001, 2030)];
  show(after);
  expect(drawn).toBe(30);
  expect(messages()).toEqual(after.map(({ message }) => message));
  // Its height said anew would have the browser lose the place of who reads there.
  expect(oldest()).toBe(style);
});

test("a search makes new groups, whose height isn't the old one's; an arrival keeps them", () => {
  const group = () => host.querySelector(".devices-log-group");
  const held = lines(1, 100);
  show(held);
  const before = group();
  show([...held, ...lines(101, 110)]);
  expect(group()).toBe(before);

  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search the log"]');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      search,
      "line 7",
    );
    search?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(messages()).toEqual(["line 7", ...lines(70, 79).map(({ message }) => message)]);
  expect(group()).not.toBe(before);
});
