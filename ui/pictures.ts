// Each device's last picture, while the page lives: one memory for a phone's
// list and its devices' pages, so each shows what the other last took.
import { useComputer } from "@matter/sdk/window";
import { useEffect, useSyncExternalStore } from "react";
import { reportShape } from "./shape.js";
import type { Small } from "./small.js";

export interface Picture {
  /** When it was taken; 0 once its device went off, whose screen it no longer is. */
  readonly at: number;
  /** It in the list's size. */
  readonly small: Small;
}

/** The list takes no other while the last is this young: back from a device's
 * page, or scrolled past again, it stands. */
const FRESH_MS = 30_000;

const pictures = new Map<string, Picture>();
const readers = new Set<() => void>();
const put = (key: string, picture: Picture | undefined) => {
  if (picture) pictures.set(key, picture);
  else pictures.delete(key);
  for (const read of readers) read();
};
const subscribe = (read: () => void) => {
  readers.add(read);
  return () => readers.delete(read);
};

/** The computer whose devices are drawn here. */
const useOn = () => useComputer()?.on ?? "";
const keyOf = (on: string, id: string) => `${on}/${id}`;

/** What names device `id` here: two computers may each have an `emulator-5554`. */
export const usePictureKey = (id: string) => keyOf(useOn(), id);

export const usePicture = (key: string): Picture | undefined =>
  useSyncExternalStore(subscribe, () => pictures.get(key));

export const isFresh = (key: string) => Date.now() - (pictures.get(key)?.at ?? 0) < FRESH_MS;

/** Keeps what the list or a device's page took, `at` when it came. */
export function keepSmall(key: string, small: Small, at = Date.now()) {
  reportShape(key, small.shape);
  put(key, { at, small });
}

/** Its device went off: the next to be taken is its first again. */
export function setAside(key: string) {
  const picture = pictures.get(key);
  if (picture?.at) put(key, { ...picture, at: 0 });
}

/** It couldn't be taken again. */
export const dropPicture = (key: string) => put(key, undefined);

/** A device that leaves this computer's list takes its picture with it. */
export function useOnlyListed(devices: readonly { readonly id: string }[]) {
  const on = useOn();
  useEffect(() => {
    const listed = new Set(devices.map(({ id }) => keyOf(on, id)));
    for (const key of [...pictures.keys()])
      if (key.startsWith(keyOf(on, "")) && !listed.has(key)) dropPicture(key);
  }, [on, devices]);
}

const last = new Map<string, Promise<unknown>>();
/** Runs `work` once all asked for before it on computer `on` has ended: each
 * computer takes the list's pictures one at a time, and none waits on another. */
export function inTurn(on: string, work: () => Promise<void>): void {
  last.set(on, (last.get(on) ?? Promise.resolve()).then(work, work));
}
