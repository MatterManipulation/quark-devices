// The lines a Logs panel holds of the log it reads, pulled a page at a time
// and discarded with the panel.
import { useRead } from "@matter/sdk/window";
import { useEffect, useState } from "react";
import type { LogFollow } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { appendLogPage, nextPage, noPage, shownLines } from "./log-pages.js";

/** The lines of log `key` that `live` says are there. While it reads nothing
 * (out of sight, its device stopped) the lines held stay, to be copied, and it
 * catches up from there. */
export function useLogLines(key: string, live: LogFollow | undefined) {
  const [held, setHeld] = useState(() => noPage(key));
  const page = nextPage(held, key, live);
  const result = useRead(devicesService.logLines, page);
  const follow = page?.follow;
  useEffect(() => {
    if (result.kind !== "ready" || !follow) return;
    const { lines } = result.value;
    setHeld((before) => appendLogPage(before, key, follow, lines));
  }, [result, key, follow]);
  return {
    lines: shownLines(held, key),
    clear: () => setHeld((before) => ({ ...before, lines: [] })),
    problem: result.kind === "failed" ? result.problem.message : undefined,
    again: result.again,
  };
}
