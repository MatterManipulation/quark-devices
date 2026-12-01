import { Gluons, type Handlers } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { DevicesNotReady } from "./errors.js";
import type { DeviceSnapshot } from "./roster.js";
import type { Device } from "./service.js";

export const DeviceGluon = Gluons.of("device");

const kinds: Record<Device["kind"], string> = {
  phone: "Android phone",
  emulator: "Android emulator",
  simulator: "iPhone simulator",
};
const kindOf = (device: Device) =>
  device.kind === "simulator" && device.tablet ? "iPad simulator" : kinds[device.kind];
const states: Record<Device["state"], string> = {
  ready: "On",
  off: "Off",
  starting: "Starting…",
  stopping: "Stopping…",
  unauthorized: "Allow this computer on the phone",
  "no-permission": "Allow USB access",
  offline: "Offline",
};
/** Only whole kind words already present in the name leave the status. */
const statusOf = (device: Device) => {
  const named = new Set(device.name.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const kind = kindOf(device)
    .split(" ")
    .filter((word) => !named.has(word.toLowerCase()))
    .join(" ");
  return [kind, states[device.state]].filter(Boolean).join(" · ");
};
/** A picker lists what runs first, then a section's phones before its
 * tablets, as Devices' own list does; otherwise in the roster's order. */
const rank = (device: Device) => (device.state === "off" ? 2 : 0) + (device.tablet ? 1 : 0);

// Device names come from adb or simctl; a gluon's title is one bounded line.
const title = (name: string) =>
  Array.from(name.replace(/\s|\p{Cc}/gu, " ").trim())
    .slice(0, 200)
    .join("") || "Device";

/** Reads the roster owner's snapshot. Holding and searching never probe or start a device. */
export const deviceHolders = (known: Effect.Effect<DeviceSnapshot>) =>
  ({
    find: Effect.fn(function* ({ query, limit }) {
      const words = (query ?? "").trim().toLowerCase();
      const { devices, complete } = yield* known;
      const matches = devices
        .filter((device) =>
          words ? device.name.toLowerCase().includes(words) : device.state === "ready",
        )
        .sort((a, b) => rank(a) - rank(b));
      if (matches.length === 0 && !complete) return yield* new DevicesNotReady();
      return {
        items: matches
          .slice(0, limit)
          .map((device) => ({ id: device.id, title: title(device.name) })),
        more: matches.length > limit,
      };
    }),
    describe: Effect.fn(function* ({ id }) {
      const { devices, complete } = yield* known;
      const device = devices.find((each) => each.id === id);
      if (device) return { title: title(device.name), status: statusOf(device) };
      if (!complete) return yield* new DevicesNotReady();
      return { gone: true as const };
    }),
  }) satisfies Handlers<typeof DeviceGluon>;
