// How a Logs panel catches up with the log it reads: the follow says how far
// its stream has gone, and the panel pulls the lines it hasn't got, a page at
// a time. Pure, so it's tested.
import { LOG_LINES_KEPT } from "../src/log-lines.js";
import type { LogFollow, NumberedLogLine } from "../src/service.js";

/** What a panel holds: the lines it pulled of follow `follow` of log `key`
 * (its device and app), up to line `seq`. */
export interface LogPage {
  readonly key: string;
  readonly follow: string | null;
  readonly seq: number;
  readonly lines: readonly NumberedLogLine[];
}

export const noPage = (key: string): LogPage => ({ key, follow: null, seq: 0, lines: [] });

/** The lines a panel shows for the log it reads now: never another log's. */
export const shownLines = (held: LogPage, key: string) => (held.key === key ? held.lines : []);

/** The page to pull next: on from the held page's last line when it is this
 * follow's, from the start of a follow it hasn't read. None while it reads
 * nothing (`live` undefined: out of sight, or the device not running) or has
 * caught up. */
export function nextPage(held: LogPage, key: string, live: LogFollow | undefined) {
  if (!live) return undefined;
  const after = held.key === key && held.follow === live.follow ? held.seq : 0;
  return live.seq > after ? { follow: live.follow, after } : undefined;
}

/** A page pulled, joined to what is held: another log or another follow
 * starts over, and no line is added twice. */
export function appendLogPage(
  before: LogPage,
  key: string,
  follow: string,
  lines: readonly NumberedLogLine[],
): LogPage {
  const previous =
    before.key === key && before.follow === follow ? before : { ...noPage(key), follow };
  const added = lines.filter((line) => line.seq > previous.seq);
  return {
    key,
    follow,
    seq: Math.max(previous.seq, lines.at(-1)?.seq ?? 0),
    lines: [...previous.lines, ...added].slice(-LOG_LINES_KEPT),
  };
}
