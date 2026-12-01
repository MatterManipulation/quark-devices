// How a Logs panel catches up with the log it reads.
import { expect, test } from "vitest";
import { LOG_LINES_KEPT } from "../src/log-lines.js";
import { appendLogPage, nextPage, noPage, shownLines } from "../ui/log-pages.js";

const line = (seq: number) => ({
  seq,
  at: seq,
  level: "info" as const,
  source: "Test",
  message: `line ${seq}`,
});
const PHONE = JSON.stringify(["R3CN90TEST1", null]);
const APP = JSON.stringify(["R3CN90TEST1", "com.example.mine"]);
const seqs = (lines: readonly { seq: number }[]) => lines.map((each) => each.seq);

test("pages append once, a new follow starts over, and Clear keeps the cursor", () => {
  const first = appendLogPage(noPage(PHONE), PHONE, "f-1", [line(1), line(2)]);
  expect(seqs(appendLogPage(first, PHONE, "f-1", [line(2), line(3)]).lines)).toEqual([1, 2, 3]);
  expect(appendLogPage(first, PHONE, "f-2", [line(1)]).lines).toEqual([line(1)]);
  expect(appendLogPage({ ...first, lines: [] }, PHONE, "f-1", [line(2), line(3)])).toEqual({
    key: PHONE,
    follow: "f-1",
    seq: 3,
    lines: [line(3)],
  });
});

test("out of sight it pulls nothing, and seen again it catches up from where it stopped", () => {
  const held = appendLogPage(noPage(PHONE), PHONE, "f-1", [line(1), line(2)]);
  expect(nextPage(held, PHONE, undefined)).toBeUndefined();
  // The same follow went on meanwhile: on from line 2, nothing pulled twice.
  expect(nextPage(held, PHONE, { follow: "f-1", seq: 5 })).toEqual({ follow: "f-1", after: 2 });
  expect(nextPage(held, PHONE, { follow: "f-1", seq: 2 })).toBeUndefined();
  // Let go meanwhile, it was opened anew: from the start of the new one.
  expect(nextPage(held, PHONE, { follow: "f-2", seq: 3 })).toEqual({ follow: "f-2", after: 0 });
});

test("a panel shows no line of the log it read before another app's", () => {
  const held = appendLogPage(noPage(PHONE), PHONE, "f-1", [line(1), line(2)]);
  expect(shownLines(held, PHONE)).toHaveLength(2);
  expect(shownLines(held, APP)).toEqual([]);
  expect(nextPage(held, APP, { follow: "f-3", seq: 1 })).toEqual({ follow: "f-3", after: 0 });
});

test("the panel keeps a bounded tail without moving its cursor backwards", () => {
  const first = appendLogPage(
    noPage(PHONE),
    PHONE,
    "f-1",
    Array.from({ length: LOG_LINES_KEPT + 1 }, (_, i) => line(i + 1)),
  );
  expect(first.lines).toHaveLength(LOG_LINES_KEPT);
  expect(first.lines[0]?.seq).toBe(2);
  expect(appendLogPage(first, PHONE, "f-1", [line(1)]).seq).toBe(LOG_LINES_KEPT + 1);
});
