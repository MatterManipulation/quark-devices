// @vitest-environment jsdom
// The toolbar's screenshot: copied once taken, offered to save while a save
// runs, and never written to the clipboard after its toolbar has gone.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { OFFERED_MS, useScreenshot } from "../ui/use-screenshot.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A promise the test settles. */
const pending = <A,>() => {
  let settle: (value: A) => void = () => undefined;
  const promise = new Promise<A>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
};

const written: unknown[] = [];
let seen: ReturnType<typeof useScreenshot>;
let take = pending<string | undefined>();
let read = pending<Blob>();
let pick = pending<string | null>();
let saved = pending<void>();
const savedTo: string[] = [];
function Probe() {
  seen = useScreenshot({
    take: () => take.promise,
    read: () => read.promise,
    pick: () => pick.promise,
    save: (_from, to) => {
      savedTo.push(to);
      return saved.promise;
    },
  });
  return null;
}
let root: ReturnType<typeof createRoot>;
const show = () => act(() => root.render(<Probe />));
/** A screenshot taken and copied. */
const taken = async () => {
  show();
  const taking = seen.screenshot();
  await act(async () => take.settle("/shots/1.png"));
  await act(async () => read.settle(new Blob(["png"])));
  await taking;
};

beforeEach(() => {
  vi.useFakeTimers();
  written.length = 0;
  savedTo.length = 0;
  take = pending();
  read = pending();
  pick = pending();
  saved = pending();
  vi.stubGlobal(
    "ClipboardItem",
    class {
      constructor(readonly items: unknown) {}
    },
  );
  vi.stubGlobal("navigator", {
    clipboard: { write: async (items: unknown) => void written.push(items) },
  });
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("a screenshot is copied once taken, and offered to save", async () => {
  show();
  const taking = seen.screenshot();
  await act(async () => take.settle("/shots/1.png"));
  await act(async () => read.settle(new Blob(["png"])));
  await taking;
  expect(written).toHaveLength(1);
  expect(seen.taken).toEqual({ path: "/shots/1.png", copied: true });
});

test("a screenshot that arrives after its toolbar has gone is never copied", async () => {
  show();
  const taking = seen.screenshot();
  act(() => root.unmount());
  take.settle("/shots/1.png");
  read.settle(new Blob(["png"]));
  await taking;
  expect(written).toEqual([]);
  root = createRoot(document.createElement("div"));
});

test("nor are its bytes, when they arrive after its toolbar has gone", async () => {
  show();
  const taking = seen.screenshot();
  await act(async () => take.settle("/shots/1.png"));
  act(() => root.unmount());
  read.settle(new Blob(["png"]));
  await taking;
  expect(written).toEqual([]);
  root = createRoot(document.createElement("div"));
});

test("the offer stays while its save runs, from the dialog on, and goes six seconds after", async () => {
  await taken();
  let saving = Promise.resolve();
  act(() => {
    saving = seen.save("/shots/1.png");
  });
  act(() => vi.advanceTimersByTime(OFFERED_MS * 2));
  await act(async () => pick.settle("/home/me/Screenshot.png"));
  act(() => vi.advanceTimersByTime(OFFERED_MS * 2));
  expect(seen.taken).toBeDefined();
  await act(async () => saved.settle());
  await saving;
  act(() => vi.advanceTimersByTime(OFFERED_MS - 1));
  expect(seen.taken).toBeDefined();
  act(() => vi.advanceTimersByTime(1));
  expect(seen.taken).toBeUndefined();
});

test("a place chosen after its toolbar has gone saves nothing", async () => {
  await taken();
  let saving = Promise.resolve();
  act(() => {
    saving = seen.save("/shots/1.png");
  });
  act(() => root.unmount());
  pick.settle("/home/me/Screenshot.png");
  // The save goes on from the dialog's answer before this does.
  await pick.promise;
  expect(savedTo).toEqual([]);
  saved.settle();
  await saving;
  root = createRoot(document.createElement("div"));
});
