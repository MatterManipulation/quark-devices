// What adb says: its device lines and its track-devices frames. Pure.

/** What adb says of a device, reduced to what the person can act on. */
export type AdbState = "ready" | "unauthorized" | "no-permission" | "offline";

export interface AdbDevice {
  serial: string;
  state: AdbState;
  /** adb's `model:` field, underscores as spaces. */
  model: string | undefined;
}

const STATES: Record<string, AdbState> = {
  device: "ready",
  unauthorized: "unauthorized",
  offline: "offline",
  authorizing: "offline",
  connecting: "offline",
};

/** The device lines of `adb devices -l` or of one track-devices frame. A
 * state may span words ("no permissions (missing udev rules? …)"); the
 * `key:value` fields after it start with a lowercase name and a colon. */
export function parseDeviceLines(text: string): AdbDevice[] {
  const devices: AdbDevice[] = [];
  for (const line of text.split(/\r?\n/)) {
    const words = line.trim().split(/\s+/);
    const serial = words[0];
    if (!serial || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const rest = words.slice(1);
    const fieldAt = rest.findIndex((word) => /^[a-z_]+:/.test(word));
    const stateWords = fieldAt === -1 ? rest : rest.slice(0, fieldAt);
    const said = stateWords.join(" ");
    const state = said.startsWith("no permissions") ? "no-permission" : STATES[said];
    if (!state) continue;
    const model = rest.find((word) => word.startsWith("model:"))?.slice("model:".length);
    devices.push({ serial, state, model: model?.replaceAll("_", " ") });
  }
  return devices;
}

/** Splits adb's track-devices output into whole frames: four hex digits of
 * length, then that many bytes of device lines. Read as latin1, so a byte is a
 * character. What's left is an unfinished frame to prepend to the next chunk;
 * a frame without a length means the stream lost its place. */
export function takeFrames(buffer: string): { frames: string[]; rest: string } | { lost: string } {
  // adb on Windows writes its frames' newlines as CRLF, which their lengths
  // don't count; a device line never holds a carriage return.
  const text = buffer.replaceAll("\r", "");
  const frames: string[] = [];
  let at = 0;
  while (text.length - at >= 4) {
    const head = text.slice(at, at + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(head)) return { lost: head };
    const length = Number.parseInt(head, 16);
    if (text.length - at - 4 < length) break;
    frames.push(text.slice(at + 4, at + 4 + length));
    at += 4 + length;
  }
  return { frames, rest: text.slice(at) };
}

/** An address the person typed for Wi-Fi pairing or connecting: `host:port`. */
export function parseAddress(text: string): { host: string; port: number } | undefined {
  const match = /^\s*(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+):(\d{1,5})\s*$/.exec(text);
  if (!match?.[1] || !match[2]) return undefined;
  const port = Number(match[2]);
  return port > 0 && port < 65536 ? { host: match[1], port } : undefined;
}
