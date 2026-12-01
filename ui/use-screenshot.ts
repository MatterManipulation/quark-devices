// The toolbar's screenshot: copied as soon as it's taken, then offered to save
// for a few seconds, and nothing done with it once its toolbar has gone.
import { useEffect, useRef, useState } from "react";
import { useFleeting } from "./use-fleeting.js";

/** How long Copied and Save… stay beside the button after a screenshot. */
export const OFFERED_MS = 6000;

export interface Taken {
  readonly path: string;
  readonly copied: boolean;
  /** Which step failed when it wasn't copied: the picture's read, or the
   * clipboard's write. */
  readonly failed?: "read" | "copy";
}

/** One screenshot at a time, through the copy: a second begun meanwhile could
 * finish first and be overwritten. Each step checks that its toolbar is still
 * there, so a device that left never overwrites the clipboard or a file. */
export function useScreenshot({
  take,
  read,
  pick,
  save,
}: {
  /** Takes one and answers where it is, or nothing when it failed: the call says why. */
  take: () => Promise<string | undefined>;
  /** Its bytes, for the clipboard, failing when they don't come; `signal`
   * ends the read with the toolbar. */
  read: (path: string, signal: AbortSignal) => Promise<Blob>;
  /** Asks the person where to save it; nothing when they cancel. */
  pick: () => Promise<string | null>;
  /** Copies it there. */
  save: (from: string, to: string) => Promise<unknown>;
}) {
  const [copying, setCopying] = useState(false);
  // A save under way, from the dialog to the copy: the offer stays until six seconds after.
  const [saving, setSaving] = useState(false);
  const [taken, setTaken] = useFleeting<Taken>(OFFERED_MS, saving);
  const life = useLife();
  const screenshot = async () => {
    const signal = life();
    const path = await take();
    if (path === undefined || signal.aborted) return;
    setCopying(true);
    // Taken but not copied: it can still be saved, or opened, as the step
    // that failed allows.
    const fails = (failed: "read" | "copy") => {
      if (!signal.aborted) setTaken({ path, copied: false, failed });
    };
    try {
      let blob: Blob;
      try {
        blob = await read(path, signal);
      } catch {
        return fails("read");
      }
      if (signal.aborted) return;
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      } catch {
        return fails("copy");
      }
      if (!signal.aborted) setTaken({ path, copied: true });
    } finally {
      if (!signal.aborted) setCopying(false);
    }
  };
  const saveTo = async (from: string) => {
    const signal = life();
    setSaving(true);
    try {
      const to = await pick();
      // The person may answer after the toolbar has gone: nothing is saved then.
      if (to && !signal.aborted) await save(from, to);
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };
  return { copying, taken, screenshot, save: saveTo };
}

/** A signal that aborts when the component unmounts. */
function useLife(): () => AbortSignal {
  const life = useRef<AbortController>(null);
  useEffect(() => {
    const mounted = new AbortController();
    life.current = mounted;
    return () => mounted.abort();
  }, []);
  return () => life.current?.signal ?? AbortSignal.abort();
}
