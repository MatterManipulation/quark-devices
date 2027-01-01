import { callLine, type Describers } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { deviceBound } from "./agent-device.js";
import type { Roster } from "./roster.js";
import type { devicesService } from "./service.js";

/** A command's own word, as agent-device spells its commands: the line
 * says it as the agent gave it. Anything else as the first word (a flag, a
 * sentence) leaves the tool's title. No list of commands is kept here: the
 * person reads the whole call under Details either way. */
const COMMAND = /^[a-z][a-z-]{0,31}$/;
/** The command `args` run on the device; none where they run elsewhere or are none. */
const commandOf = (args: readonly string[]) =>
  deviceBound(args) ? args[0]?.match(COMMAND)?.[0] : undefined;

export const describeCalls = (roster: Pick<typeof Roster.Service, "devices">) => {
  // As listed now: naming a call for its card looks for nothing.
  const onDevice = (id: string, say: (name: string, platform: string) => string | undefined) =>
    Effect.map(roster.devices, (all) => {
      const device = all.find((each) => each.id === id);
      return device && say(device.name, device.kind === "simulator" ? "iOS" : "Android");
    });
  return {
    start: ({ id }) => onDevice(id, (name, platform) => callLine`Start ${name} (${platform})`),
    stop: ({ id }) => onDevice(id, (name, platform) => callLine`Stop ${name} (${platform})`),
    use: ({ id, args }) => {
      const command = commandOf(args);
      return command
        ? onDevice(id, (name, platform) => callLine`Run ${command} on ${name} (${platform})`)
        : Effect.succeed(undefined);
    },
    logs: ({ id }) =>
      onDevice(id, (name, platform) => callLine`Read logs on ${name} (${platform})`),
    page: ({ id, app, args }) =>
      onDevice(id, (name, platform) => {
        if (!args) return callLine`Read the web page of ${app} on ${name} (${platform})`;
        const command = commandOf(args);
        return command
          ? callLine`Run ${command} and read the web page of ${app} on ${name} (${platform})`
          : undefined;
      }),
    copy: ({ id }) =>
      onDevice(id, (name, platform) => callLine`Copy a file to ${name} (${platform})`),
    resize: ({ id, size }) =>
      onDevice(id, (name, platform) =>
        size === null
          ? callLine`Fit ${name} (${platform}) to the window`
          : callLine`Resize ${name} (${platform}) to ${size} pixels on its long side`,
      ),
  } satisfies Describers<typeof devicesService>;
};
