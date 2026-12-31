import { memo, useState } from "react";
import type { LogLine } from "../src/log-lines.js";
import type { NumberedLogLine } from "../src/service.js";

/** Memo: a line never changes, so a row is drawn once, whatever arrives after it. */
export const LogRow = memo(function LogRow({ line }: { line: LogLine }) {
  return (
    <div className="devices-log-line" data-level={line.level}>
      <time>{new Date(line.at).toTimeString().slice(0, 8)}</time>
      <span className="devices-log-source" title={line.source}>
        {line.source}
      </span>
      <span className="devices-log-message">{line.message}</span>
    </div>
  );
});

type Lines = readonly NumberedLogLine[];
const GROUP_LINES = 50;
/** A row's height while its message fits on one line, as in logs.css. */
const ROW_HEIGHT = 18;

/** Lines in groups by their number, so a line stays in its group while others
 * arrive and the oldest go. */
export function logGroups(lines: Lines): ReadonlyMap<number, Lines> {
  const groups = new Map<number, NumberedLogLine[]>();
  for (const line of lines) {
    const at = Math.floor(line.seq / GROUP_LINES);
    const group = groups.get(at);
    if (group) group.push(line);
    else groups.set(at, [line]);
  }
  return groups;
}

/** Rows the browser skips together while they are out of sight: only the groups
 * whose lines changed are drawn and laid out again. */
export const LogGroup = memo(
  function LogGroup({ lines }: { lines: Lines }) {
    // Its first guess for good: a new one as the oldest lines go would have the
    // browser lose the place of whoever reads there.
    const [height] = useState(lines.length * ROW_HEIGHT);
    return (
      <div className="devices-log-group" style={{ containIntrinsicSize: `auto ${height}px` }}>
        {lines.map((line) => (
          <LogRow key={line.seq} line={line} />
        ))}
      </div>
    );
  },
  (before, now) =>
    before.lines.length === now.lines.length &&
    before.lines.every((line, at) => line === now.lines[at]),
);
