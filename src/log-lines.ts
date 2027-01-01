// A device's log, as the window and agents read it: parsed from what the device
// says, in one shape. Pure, and the window imports it too.

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogLine {
  /** When the device logged it, in milliseconds since the epoch. */
  at: number;
  level: LogLevel;
  /** Who logged it: an Android tag, or an iOS process and category. */
  source: string;
  message: string;
}

/** The most lines the window holds of a device's log. */
export const LOG_LINES_KEPT = 2000;

/** A line longer than this is cut: a log holds lines, not payloads. */
const MESSAGE_MAX = 2000;
const cut = (message: string) => message.slice(0, MESSAGE_MAX);

const ANDROID_LEVELS: Record<string, LogLevel> = {
  V: "debug",
  D: "debug",
  I: "info",
  W: "warn",
  E: "error",
  F: "error",
};
/** `logcat -v threadtime -v epoch`: seconds, process, thread, level, tag, message.
 * Its banners (`--------- beginning of main`) aren't lines of the log. */
const LOGCAT = /^\s*(\d+\.\d+)\s+\d+\s+\d+\s+([VDIWEF])\s+(.*?)\s*: ?(.*)$/;

export function parseLogcat(text: string): LogLine | undefined {
  const found = LOGCAT.exec(text);
  const [, seconds, level, tag, message] = found ?? [];
  if (seconds === undefined || level === undefined) return undefined;
  return {
    at: Math.round(Number(seconds) * 1000),
    level: ANDROID_LEVELS[level] ?? "info",
    source: tag ?? "",
    message: cut(message ?? ""),
  };
}

/** React Native writes its console to a simulator's log as errors, whatever their
 * level, with the level in the text. Nothing structured says it, so this reads
 * that text, for lines in exactly its form:
 * `2026-11-06 12:52:21.995 [info][tid:com.facebook.react.runtime.JavaScript] started`. */
const REACT_NATIVE = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \[(\w+)\]\[tid:([^\]]*)\] ([\s\S]*)$/;
const REACT_NATIVE_LEVELS: Record<string, LogLevel> = {
  trace: "debug",
  info: "info",
  warn: "warn",
  error: "error",
  fatal: "error",
};

/** `log … --style ndjson`'s time: `2026-11-06 11:24:17.657012+0200`. */
const IOS_TIME = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d{3})\d*([+-]\d\d)(\d\d)$/;

/** One line of `log stream` or `log show` in `--style ndjson`. What else they
 * print (a line about the predicate, a warning about the user) isn't JSON. */
export function parseIosLog(text: string): LogLine | undefined {
  if (!text.startsWith("{")) return undefined;
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const { eventType, timestamp, messageType, processImagePath, category, eventMessage } = record;
  if (eventType !== "logEvent" || typeof eventMessage !== "string") return undefined;
  const time = IOS_TIME.exec(typeof timestamp === "string" ? timestamp : "");
  if (!time) return undefined;
  const at = Date.parse(`${time[1]}T${time[2]}${time[3]}:${time[4]}`);
  const [, level, thread, text2] = REACT_NATIVE.exec(eventMessage) ?? [];
  const reactLevel = level === undefined ? undefined : REACT_NATIVE_LEVELS[level];
  if (reactLevel)
    return {
      at,
      level: reactLevel,
      // As Android names the same lines.
      source: thread?.includes("JavaScript") ? "ReactNativeJS" : "ReactNative",
      message: cut(text2 ?? ""),
    };
  const process =
    typeof processImagePath === "string" ? (processImagePath.split("/").at(-1) ?? "") : "";
  return {
    at,
    level:
      messageType === "Error" || messageType === "Fault"
        ? "error"
        : messageType === "Debug"
          ? "debug"
          : "info",
    source: typeof category === "string" && category ? `${process}/${category}` : process,
    message: cut(eventMessage),
  };
}

export interface LogFilter {
  /** Only errors. */
  errors?: boolean;
  /** Only lines holding this text, in its source or its message, in any case. */
  search?: string;
}

/** What `search` looks for, in lower case; empty for every line. */
export const searchText = ({ search = "" }: LogFilter) => search.trim().toLowerCase();

export function logMatches(line: LogLine, filter: LogFilter): boolean {
  if (filter.errors && line.level !== "error") return false;
  const wanted = searchText(filter);
  if (!wanted) return true;
  return line.message.toLowerCase().includes(wanted) || line.source.toLowerCase().includes(wanted);
}

const LEVEL_MARK: Record<LogLevel, string> = { debug: "D", info: "I", warn: "W", error: "E" };

/** A line as text, for an agent or the clipboard: its local time, level, source and message. */
export function logLineText({ at, level, source, message }: LogLine): string {
  return `${new Date(at).toTimeString().slice(0, 8)} ${LEVEL_MARK[level]} ${source}: ${message}`;
}

/** An agent's answer holds at most these bytes of a log: Matter takes 64 KB. */
const ANSWER_MAX = 60_000;
/** This module reaches the window too, where there's no `Buffer`. */
const BYTES = new TextEncoder();

const leftOut = (count: number) =>
  `${count} older lines left out: narrow it with app, search or errors.`;

/** Lines as an agent's answer, the newest kept when they don't all fit, with a
 * first line saying how many were left out, all within `ANSWER_MAX`. */
export function logAnswer(lines: readonly LogLine[]): string {
  if (lines.length === 0) return "No lines match.";
  const texts = lines.map(logLineText);
  const all = texts.join("\n");
  if (BYTES.encode(all).length <= ANSWER_MAX) return all;
  const room = ANSWER_MAX - BYTES.encode(leftOut(texts.length)).length;
  const kept: string[] = [];
  let size = 0;
  for (let at = texts.length - 1; at >= 0; at -= 1) {
    const text = texts[at] ?? "";
    size += BYTES.encode(text).length + 1;
    if (size > room) return [leftOut(at + 1), ...kept.reverse()].join("\n");
    kept.push(text);
  }
  return all;
}
