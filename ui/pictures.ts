// Each device's last picture, while the page lives: one memory for a phone's
// list and its devices' pages, so each shows what the other last took.
import { useComputer } from "@matter/sdk/window";
import { useSyncExternalStore } from "react";
import type { Small } from "./small.js";

export interface Picture {
  /** The file, on its computer. */
  readonly path: string;
  /** When it was taken; 0 once its device went off, whose screen it no longer is. */
  readonly at: number;
  /** It in the list's size, or the one before it until its own is drawn. */
  readonly small?: Small & { readonly of: string };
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

/** What names device `id` here: two computers may each have an `emulator-5554`. */
export const usePictureKey = (id: string) => `${useComputer()?.on ?? ""}/${id}`;

export const usePicture = (key: string): Picture | undefined =>
  useSyncExternalStore(subscribe, () => pictures.get(key));

export const isFresh = (key: string) => Date.now() - (pictures.get(key)?.at ?? 0) < FRESH_MS;

export function keepPicture(key: string, path: string) {
  const small = pictures.get(key)?.small;
  put(key, { path, at: Date.now(), ...(small && { small }) });
}

/** Keeps `small`, unless another picture was taken while it was drawn. */
export function keepSmall(key: string, of: string, small: Small) {
  const picture = pictures.get(key);
  if (picture?.path === of) put(key, { ...picture, small: { ...small, of } });
}

/** Its device went off: the next to be taken is its first again. */
export function setAside(key: string) {
  const picture = pictures.get(key);
  if (picture?.at) put(key, { path: picture.path, at: 0 });
}

/** It couldn't be taken again, or its file is gone. */
export const dropPicture = (key: string) => put(key, undefined);

let last: Promise<unknown> = Promise.resolve();
/** Runs `work` once all asked for before it has ended: the list's pictures are
 * taken one at a time. */
export function inTurn(work: () => Promise<void>): void {
  last = last.then(work, work);
}
