import { expect, test } from "vitest";
import {
  clampSize,
  LARGEST,
  LEAST,
  MAX_SIZES,
  resized,
  STEP,
  sizeFor,
  sizeKeyed,
} from "../src/size.js";

const PHONE = 1179 / 2556;
const BEZEL = 8;

test("a person's size stays within what the stage draws, in whole pixels", () => {
  expect(clampSize(600.4)).toBe(600);
  expect(clampSize(10)).toBe(LEAST);
  expect(clampSize(10_000)).toBe(LARGEST);
});

test("a drag's corner on the device's diagonal gives the size drawn there, standing or lying", () => {
  // A phone drawn with its glass 460 tall: its long side is 468.
  const standing = { width: 460 * PHONE + BEZEL, height: 460 + BEZEL };
  expect(sizeFor(standing, PHONE, BEZEL)).toBe(468);
  // Turned, the same rule by its long side, now its width.
  const lying = { width: 460 + BEZEL, height: 460 / (1 / PHONE) + BEZEL };
  expect(sizeFor(lying, 1 / PHONE, BEZEL)).toBe(468);
  // Off the diagonal, the nearest corner on it: never further than either axis asks.
  const wide = sizeFor({ width: 400, height: 468 }, PHONE, BEZEL);
  expect(wide).toBeGreaterThan(468);
  expect(wide).toBeLessThan(sizeFor({ width: 400, height: 400 / PHONE }, PHONE, BEZEL));
  // Where the corner moves a half across (about its middle) and all of it down
  // (from its top), the size whose corner on screen is nearest the pointer.
  const target = { width: 300, height: 900 };
  const moves = { across: 0.5, down: 1 };
  const onScreen = (size: number) => {
    const glass = size - BEZEL;
    const width = glass * PHONE + BEZEL;
    return Math.hypot((width - target.width) * 0.5, size - target.height);
  };
  const nearest = sizeFor(target, PHONE, BEZEL, moves);
  for (const other of [nearest - 5, nearest + 5])
    expect(onScreen(nearest)).toBeLessThan(onScreen(other));
  // Dragged past either end, it stops there.
  expect(sizeFor({ width: 0, height: 0 }, PHONE, BEZEL)).toBe(LEAST);
  expect(sizeFor({ width: 5000, height: 9000 }, PHONE, BEZEL)).toBe(LARGEST);
});

test("the arrows step a size, Shift five steps, Home and End to its ends", () => {
  expect(sizeKeyed(500, "ArrowUp", false)).toBe(500 + STEP);
  expect(sizeKeyed(500, "ArrowRight", false)).toBe(500 + STEP);
  expect(sizeKeyed(500, "ArrowDown", true)).toBe(500 - 5 * STEP);
  expect(sizeKeyed(LEAST, "ArrowLeft", false)).toBe(LEAST);
  expect(sizeKeyed(500, "Home", false)).toBe(LEAST);
  expect(sizeKeyed(500, "End", false)).toBe(LARGEST);
  expect(sizeKeyed(500, "Enter", false)).toBeUndefined();
});

test("sizes are kept by device, the newest last; fitting forgets one; past the most, the oldest goes", () => {
  const one = resized({}, "a", 600);
  expect(one).toEqual({ a: 600 });
  expect(Object.keys(resized(resized(one, "b", 300), "a", 500))).toEqual(["b", "a"]);
  expect(resized({ a: 600, b: 300 }, "a", null)).toEqual({ b: 300 });
  expect(resized({ a: 600 }, "missing", null)).toEqual({ a: 600 });
  const full = Object.fromEntries(Array.from({ length: MAX_SIZES }, (_, at) => [`d${at}`, 400]));
  const more = resized(full, "new", 400);
  expect(Object.keys(more)).toHaveLength(MAX_SIZES);
  expect(more).not.toHaveProperty("d0");
  expect(more).toHaveProperty("new", 400);
});
