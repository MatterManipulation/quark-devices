// The handle at a device's lower corner: the person makes the device smaller
// or larger than the window fits it, and Devices keeps that size by its id.
import { useCall } from "@matter/sdk/window";
import { Tooltip } from "@matter/ui";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { devicesService } from "../src/service.js";
import { LARGEST, LEAST, sizeFor, sizeKeyed } from "../src/size.js";

/** A device's size on the stage: the person's, while they drag or once kept,
 * and how they change it. Without one it fits the window. */
export function useSize(id: string, kept: number | undefined) {
  const resizing = useCall(devicesService.resize);
  // What the handle shows while it moves, until Devices keeps it.
  const [moving, setMoving] = useState<number | undefined>(undefined);
  return {
    size: moving ?? kept,
    problem: resizing.problem,
    /** Shows `size` at once; `keep` has Devices keep it. */
    to: (size: number, keep: boolean) => {
      setMoving(size);
      // Kept, Devices' own size takes over, unless the person has moved on since.
      if (keep)
        void resizing
          .run({ id, size })
          .then(() => setMoving((now) => (now === size ? undefined : now)));
    },
    /** Back to fitting the window. */
    fit: () => {
      setMoving(undefined);
      void resizing.run({ id, size: null });
    },
  };
}

export type Sizing = ReturnType<typeof useSize>;

interface Drag {
  readonly pointer: number;
  /** Where the pointer took the handle, from the device's lower corner. */
  readonly grab: { readonly x: number; readonly y: number };
  last: number | undefined;
}

/** Its device's drawn box and bezel, its place and its stage, from the handle in its place. */
function deviceOf(handle: Element) {
  const place = handle.closest(".devices-place");
  const device = place?.querySelector(".devices-device")?.getBoundingClientRect();
  const glass = place?.querySelector(".devices-glass")?.getBoundingClientRect();
  const stage = place?.closest(".devices-stage");
  return place && device && glass && stage
    ? { place, device, bezel: device.width - glass.width, stage }
    : undefined;
}

const px = (value: string) => Number.parseFloat(value) || 0;

/** The size that brings the device's lower corner to `corner`. While its
 * place fits the stage's height it grows about its middle, up and down at
 * once; taller, the stage scrolls and it grows down from its top: from the
 * stage's own measures, so a fast drag that outruns the drawing still lands
 * the corner under the pointer. Across, a row that fits grows about the
 * device's middle and one that scrolls from its left. */
function sizeTo(corner: { x: number; y: number }, handle: Element, shape: number) {
  const found = deviceOf(handle);
  if (!found) return undefined;
  const { place, device, bezel, stage } = found;
  const stageStyle = getComputedStyle(stage);
  const placeStyle = getComputedStyle(place);
  const head = px(placeStyle.paddingTop);
  const foot = px(placeStyle.paddingBottom);
  const room = stage.clientHeight - px(stageStyle.paddingTop) - px(stageStyle.paddingBottom);
  const top =
    stage.getBoundingClientRect().top + px(stageStyle.paddingTop) - stage.scrollTop + head;
  const middle = top + (room - head - foot) / 2;
  const centred = 2 * (corner.y - middle);
  const fitsDown = centred + head + foot <= room;
  const fitsAcross = stage.scrollWidth <= stage.clientWidth;
  const down = fitsDown ? centred : corner.y - top;
  const across = fitsAcross
    ? 2 * (corner.x - (device.left + device.width / 2))
    : corner.x - device.left;
  const moves = { across: fitsAcross ? 0.5 : 1, down: fitsDown ? 0.5 : 1 };
  return sizeFor({ width: across, height: down }, shape, bezel, moves);
}

/** The handle: drag it, or with the focus on it press the arrows (Shift for
 * further, Home and End for the least and the largest); a double press fits
 * the device to the window again. */
export function ResizeHandle({ shape, sizing }: { shape: number; sizing: Sizing }) {
  const drag = useRef<Drag | null>(null);
  // A key's size, kept once the key is let go, so a held arrow writes once.
  const keyed = useRef<number | undefined>(undefined);
  const end = () => {
    const ended = drag.current;
    drag.current = null;
    if (ended?.last !== undefined) sizing.to(ended.last, true);
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const device = deviceOf(event.currentTarget)?.device;
    if (!device) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId,
      grab: { x: event.clientX - device.right, y: event.clientY - device.bottom },
      last: undefined,
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const now = drag.current;
    if (!now || now.pointer !== event.pointerId) return;
    const corner = { x: event.clientX - now.grab.x, y: event.clientY - now.grab.y };
    const size = sizeTo(corner, event.currentTarget, shape);
    if (size === undefined) return;
    now.last = size;
    sizing.to(size, false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Fitting the window, a key starts from the size it's drawn at.
    const drawn = deviceOf(event.currentTarget)?.device;
    const now = sizing.size ?? (drawn && Math.max(drawn.width, drawn.height));
    const next = now ? sizeKeyed(now, event.key, event.shiftKey) : undefined;
    if (next === undefined) return;
    event.preventDefault();
    keyed.current = next;
    sizing.to(next, false);
  };
  const onKeyUp = () => {
    const kept = keyed.current;
    keyed.current = undefined;
    if (kept !== undefined) sizing.to(kept, true);
  };
  return (
    <Tooltip label="Drag to resize; double-click to fit the window" side="bottom">
      <div
        role="slider"
        tabIndex={0}
        className="devices-resize"
        aria-orientation="vertical"
        aria-valuemin={LEAST}
        aria-valuemax={LARGEST}
        aria-valuenow={sizing.size}
        aria-valuetext={sizing.size === undefined ? "Fits the window" : `${sizing.size} px`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onLostPointerCapture={end}
        onDoubleClick={sizing.fit}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
      />
    </Tooltip>
  );
}
