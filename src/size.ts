// A device's size on the stage, by its long side in CSS pixels: what the window
// draws (ui/stage.css lays the row out from these) and what the person can
// make one, which Devices keeps. What's computed here is pure, so it's tested.

/** The least a device is drawn, on its long side: below it the picture isn't
 * worth looking at, so the stage scrolls instead. */
export const LEAST = 240;
/** The most the window fits a device to on its long side. */
export const MOST = 860;
/** The largest the person can make one: a phone at one CSS pixel a point, or
 * an 11-inch iPad's long side; past the window the stage scrolls. */
export const LARGEST = 1200;
/** How many devices' sizes Devices keeps: past that, the one sized longest ago goes. */
export const MAX_SIZES = 100;
/** How far an arrow key resizes it; with Shift, five times as far. */
export const STEP = 20;

/** A size the person gives a device, within what the stage draws. */
export const clampSize = (size: number) => Math.round(Math.min(LARGEST, Math.max(LEAST, size)));

/** The person's size that draws a device nearest to `width` by `height`, at
 * its screen's `shape` (width over height) inside a bezel of `bezel`, both
 * sides together: the corner a drag aims at, met where the device's own
 * diagonal passes closest to it on screen. `moves` says how far the corner
 * moves on screen for each pixel the device grows, across and down: a half
 * where it grows about its middle, all of it where it grows from an edge. */
export function sizeFor(
  box: { readonly width: number; readonly height: number },
  shape: number,
  bezel: number,
  moves: { readonly across: number; readonly down: number } = { across: 1, down: 1 },
): number {
  // The glass's height g draws g * shape + bezel by g + bezel: the g whose
  // corner is nearest the box's, each axis counted as far as it moves.
  const across = moves.across ** 2;
  const down = moves.down ** 2;
  const glass =
    (across * (box.width - bezel) * shape + down * (box.height - bezel)) /
    (across * shape * shape + down);
  return clampSize(glass * Math.max(1, shape) + bezel);
}

/** The size a key gives a device drawn at `now`: the arrows a step larger or
 * smaller (`far`: five), Home its least and End its largest. */
export function sizeKeyed(now: number, key: string, far: boolean): number | undefined {
  const step = far ? STEP * 5 : STEP;
  switch (key) {
    case "ArrowUp":
    case "ArrowRight":
      return clampSize(now + step);
    case "ArrowDown":
    case "ArrowLeft":
      return clampSize(now - step);
    case "Home":
      return LEAST;
    case "End":
      return LARGEST;
    default:
      return undefined;
  }
}

/** The person's sizes with device `id` at `size`, or fitting its window again
 * (null). The device sized last is the newest; past MAX_SIZES the one sized
 * longest ago goes. */
export function resized(
  sizes: Readonly<Record<string, number>>,
  id: string,
  size: number | null,
): Record<string, number> {
  const others = Object.entries(sizes).filter(([each]) => each !== id);
  if (size === null) return Object.fromEntries(others);
  return Object.fromEntries([...others.slice(-(MAX_SIZES - 1)), [id, clampSize(size)]]);
}
