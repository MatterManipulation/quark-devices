import type { LogLine } from "../src/log-lines.js";

export function LogRow({ line }: { line: LogLine }) {
  return (
    <div className="devices-log-line" data-level={line.level}>
      <time>{new Date(line.at).toTimeString().slice(0, 8)}</time>
      <span className="devices-log-source" title={line.source}>
        {line.source}
      </span>
      <span className="devices-log-message">{line.message}</span>
    </div>
  );
}
