// Agents drive a device through agent-device's commands. Devices pins each
// command to one device and one session, and keeps agent-device's own
// connection, daemon and state its own.

/** Commands that would replace Devices' connection to agent-device's daemon, or
 * boot and shut down devices behind Devices' Start and Stop. */
const MANAGED = new Set(["connect", "disconnect", "auth", "daemon", "boot", "shutdown"]);
/** Commands that run steps Devices can't see (scripted flows), or reach past this
 * computer's devices: a tunnel to the daemon, a server, provider plugins, the web. */
const OUTSIDE = new Set(["replay", "test", "proxy", "mcp", "plugins", "web"]);
/** Commands that download or install on this computer, which nothing does
 * without the person's yes (agent-device 0.21.42: `cdp` runs `npm exec --yes`,
 * `metro prepare` an install, `install-from-source` a download), and what to
 * use instead. */
const ON_THIS_COMPUTER: Record<string, string> = {
  cdp: "cdp isn't available: it downloads a program onto this computer. For a React Native app, use react-devtools, and logs for its log.",
  "metro prepare":
    "metro prepare isn't available: it installs the project's packages and starts its dev server on this computer. Start the dev server with the project's own command, then use metro reload.",
  "install-from-source":
    "install-from-source isn't available: it downloads builds onto this computer. Build or download the app yourself, then use install <path>.",
};
/** Commands that open an app, by any of agent-device's names for it. */
const OPENS = new Set(["open", "launch", "relaunch"]);
/** Flags that would point a command at another device, session, daemon or state. */
const PINNED = new Set([
  "--serial",
  "--udid",
  "--device",
  "--platform",
  "--session",
  "--state-dir",
  "--config",
  "--remote-config",
  "--target",
  "--lease-id",
  "--tenant",
  "--run-id",
  "--daemon-base-url",
  "--daemon-auth-token",
  "--daemon-server-mode",
  "--daemon-transport",
  "--ios-simulator-device-set",
  "--ios-xctestrun-file",
  "--ios-xctest-derived-data-path",
  "--ios-xctest-env-dir",
  "--android-device-allowlist",
  "--session-lock",
  "--session-isolation",
  "--session-locked",
  "--session-lock-conflicts",
  // The device a proxy would lease for the session.
  "--os",
  "--image-tag",
  "--device-mode",
  "--device-baseline",
  "--physical",
  // agent-device's invisible test keyboard, the default on an emulator, hides the
  // real one from the person sharing the device, and what it covers from the app's
  // author. Devices keeps the real keyboard, as a phone has.
  "--test-ime",
  "--no-test-ime",
]);
/** A batch step's input spells the same as camelCase keys, at any depth.
 * `target` is another name for `deviceTarget`. */
const PINNED_KEYS = new Set([
  "serial",
  "udid",
  "device",
  "platform",
  "session",
  "stateDir",
  "config",
  "remoteConfig",
  "leaseId",
  "tenant",
  "runId",
  "daemonBaseUrl",
  "daemonAuthToken",
  "daemonServerMode",
  "daemonTransport",
  "shutdown",
  "testIme",
  "deviceTarget",
  "target",
  "iosSimulatorDeviceSet",
  "iosXctestrunFile",
  "iosXctestDerivedDataPath",
  "iosXctestEnvDir",
  "androidDeviceAllowlist",
  "sessionLock",
  "sessionIsolation",
  "osVersion",
  "imageTag",
  "deviceMode",
  "deviceBaseline",
  "physical",
  "runtime",
]);
const BATCH_STEPS_MAX = 50;

const pinnedKey = (value: unknown): string | undefined => {
  if (Array.isArray(value)) return value.map(pinnedKey).find(Boolean);
  if (typeof value !== "object" || value === null) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    if (PINNED_KEYS.has(key)) return key;
    const found = pinnedKey(inner);
    if (found) return found;
  }
  return undefined;
};

/** A command's own spelling. agent-device trims and lowers what it's given, so
 * anything else would reach it as a command these rules never saw. */
const COMMAND_NAME = /^[a-z][a-z0-9-]*$/;

/** Why a command can't run, whichever way it came: alone, or as a batch's step. */
function refusedCommand(command: string): string | undefined {
  if (!COMMAND_NAME.test(command)) return `${JSON.stringify(command)} isn't a command's name.`;
  if (MANAGED.has(command))
    return command === "boot" || command === "shutdown"
      ? `Devices starts and stops devices itself, so ${command} isn't available: use start or stop.`
      : `Devices keeps agent-device's connection itself, so ${command} isn't available.`;
  if (command === "takeover")
    return "Devices keeps who has a device itself, so takeover isn't available.";
  if (OUTSIDE.has(command))
    return `Devices runs commands on its own devices, so ${command} isn't available.`;
  return ON_THIS_COMPUTER[command];
}

/** A batch's steps, each checked as its command would be alone, or why not. The
 * steps go inline, where Devices reads them, never in a file it doesn't. An Android
 * `open` keeps the real keyboard here too. */
function batchSteps(
  target: Target,
  args: readonly string[],
): { steps: string; rest: string[] } | { refused: string } {
  const at = args.indexOf("--steps");
  const text = args[at + 1];
  if (at < 0 || text === undefined)
    return { refused: `Devices reads a batch's steps itself: pass them with --steps '<json>'.` };
  const rest = args.filter((_, index) => index !== 0 && index !== at && index !== at + 1);
  if (rest.some((arg) => arg.startsWith("--steps")))
    return { refused: `Devices reads a batch's steps itself: pass them with --steps '<json>'.` };
  let steps: unknown;
  try {
    steps = JSON.parse(text);
  } catch {
    return { refused: `A batch's --steps is a JSON array of {"command","input"} steps.` };
  }
  if (!Array.isArray(steps) || steps.length === 0)
    return { refused: `A batch's --steps is a JSON array of {"command","input"} steps.` };
  if (steps.length > BATCH_STEPS_MAX)
    return { refused: `A batch takes at most ${BATCH_STEPS_MAX} steps.` };
  const checked: unknown[] = [];
  for (const step of steps as unknown[]) {
    const { command, input } = (step ?? {}) as { command?: unknown; input?: unknown };
    if (typeof command !== "string") return { refused: `Each batch step is {"command","input"}.` };
    if (command === "batch") return { refused: "A batch can't hold another batch." };
    // Its prepare and its reload aren't told apart in a step: run metro reload alone.
    if (command === "metro")
      return { refused: "A batch can't hold metro: run metro reload alone." };
    const refused = refusedCommand(command);
    if (refused) return { refused };
    // A step's own keys never beat the batch's pins: none of them is taken.
    const key = pinnedKey(step);
    // agent-device named a step's element this way before 0.21.42.
    if (key === "target")
      return {
        refused:
          "target isn't taken: name a step's element in its input with selector, ref, or x and y. Devices picks the device from id.",
      };
    if (key)
      return { refused: `Devices picks the device and session from id, so ${key} isn't taken.` };
    checked.push(
      OPENS.has(command) && target.platform === "android"
        ? { command, input: { ...(input as object | undefined), testIme: false } }
        : step,
    );
  }
  return { steps: JSON.stringify(checked), rest };
}

/** Commands about agent-device itself, which take no device or session, and
 * react-devtools, which reads the app connected to its dev server, on whichever
 * device, and takes every flag that isn't its own as text: the session, which
 * names that server and its saved profile, is its own. */
const UNPINNED = new Set(["help", "react-devtools"]);

/** A bare -- ends flags: anything after it is the command's text. agent-device
 * takes one right after a flag as that flag's value, and reads on: `commandArgs`
 * refuses it there, so here it is always the end. */
const commandFlags = (args: readonly string[]) => {
  const end = args.indexOf("--");
  return end === -1 ? args : args.slice(0, end);
};

/** Whether Devices adds its device and session pins to this command. */
export const deviceBound = (args: readonly string[]): boolean =>
  !UNPINNED.has(args[0] ?? "") && !commandFlags(args).includes("--help");

/** The device a command runs on, as agent-device selects it. */
export type Target =
  | { platform: "android"; serial: string; session: string }
  | { platform: "ios"; udid: string; session: string };

const pins = (target: Target) => [
  ...(target.platform === "android"
    ? ["--platform", "android", "--serial", target.serial]
    : ["--platform", "ios", "--udid", target.udid]),
  "--session",
  target.session,
];

/** The full argument list for one agent's command on `target`, or why it's refused. */
export function commandArgs(
  target: Target,
  args: readonly string[],
): { args: string[] } | { refused: string } {
  const [command] = args;
  // The command comes first, so it's the one Devices checks: agent-device also
  // takes flags before it.
  if (!command || command.startsWith("-"))
    return { refused: "Start with an agent-device command, such as snapshot -i." };
  const refused = refusedCommand(command);
  if (refused) return { refused };
  // What agent-device reads as flags: all after a bare `--` is text to it,
  // and so to Devices. A `--help` typed as text doesn't make a command one
  // about agent-device itself, which would run without its device.
  const flags = commandFlags(args);
  // Nothing else of the agent's goes with it: it runs without its device.
  if (flags.includes("--help")) return { args: ["help", command] };
  const text = args.slice(flags.length);
  if (text.length > 0 && flags.at(-1)?.startsWith("-"))
    return {
      refused: `-- can't come right after ${flags.at(-1)}, which agent-device would read it as the value of: put a word between them.`,
    };
  if (flags.includes("--shutdown"))
    return { refused: "Devices stops devices itself, so --shutdown isn't taken: use stop." };
  const flag = flags.find((arg) => PINNED.has(arg.split("=")[0] ?? ""));
  if (flag)
    return {
      refused: `Devices picks the device and session from id, so ${flag.split("=")[0]} isn't taken.`,
    };
  // agent-device takes the action from wherever it stands, in any case.
  if (command === "metro" && args[1] !== "reload")
    return { refused: ON_THIS_COMPUTER["metro prepare"] ?? "" };
  if (command === "react-devtools")
    return { args: [...flags, "--session", target.session, ...text] };
  if (!deviceBound(args)) return { args: [...args] };
  // After every flag of the agent's, since agent-device keeps the last of each,
  // and before its text, which holds no flags. A flag left without its value
  // can't take one of these: agent-device refuses a flag it knows as a value.
  const keyboard = OPENS.has(command) && target.platform === "android" ? ["--no-test-ime"] : [];
  const pinned = [...keyboard, ...pins(target)];
  if (command === "batch") {
    const batch = batchSteps(target, flags);
    if ("refused" in batch) return batch;
    return { args: ["batch", "--steps", batch.steps, ...batch.rest, ...pinned, ...text] };
  }
  return { args: [...flags, ...pinned, ...text] };
}

/** agent-device prints an error's line first and again last. */
const TWICE = /^(Error \(.+\n)((?:.*\n)*?)\1/m;
/** All a command said, each thing once. */
export const commandSaid = ({ stdout, stderr }: { stdout: string; stderr: string }): string =>
  `${stdout}${stderr.replace(TWICE, "$1$2")}`;

/** What reads the screen a batch left, of which it prints nothing: waited for
 * where its last step didn't wait itself, or it failed. Nothing once a batch ended
 * by closing its app, or with an uninstall: of agent-device's helper, reading the
 * screen would put it back. */
export function screenAfter(
  target: Target,
  built: readonly string[],
  completed: boolean,
): { wait: string[] | undefined; read: string[] } | undefined {
  if (built[0] !== "batch") return undefined;
  const { command, input } = JSON.parse(built[2] ?? "").at(-1);
  if (completed && (command === "close" || command === "uninstall")) return undefined;
  const still = completed && (command === "wait" || input?.settle === true);
  return {
    wait: still ? undefined : ["wait", "stable", "500", "2000", ...pins(target)],
    read: ["snapshot", "-i", "--force-full", ...pins(target)],
  };
}

/** Commands that press, by agent-device's names for them. */
const PRESSES = new Set(["press", "tap", "click", "longpress", "long-press"]);
/** A settled screen that is as it was: the line agent-device 0.21.42 prints of
 * its diff (dist/src/cli-output.js), which the client's test holds it to. */
const UNCHANGED = /^(?:not )?settled after \d+ms: \+0 -0 \(/m;
/** What an agent reads of a command's output. A press that was sent may not
 * have landed: one whose settled screen is as it was says so. */
export const commandAnswer = (args: readonly string[], output: string): string =>
  PRESSES.has(args[0] ?? "") && UNCHANGED.test(output)
    ? `${output.trimEnd()}\nNothing changed on the screen's tree. Look before pressing again.`
    : output || "Done.";

/** This much of a command's output is answered: one answer shouldn't fill a session. */
const OUTPUT_MAX = 24_000;

/** The line that ends an output that was cut. */
const CUT =
  "… cut here; the rest isn't kept. Ask for less: of a screen, `snapshot -i` or `snapshot -s @ref`.";

/** A command's output as an agent reads it: whole lines up to what fits, then a
 * line saying it was cut, all within `OUTPUT_MAX`. */
export function commandOutput(text: string): string {
  if (Buffer.byteLength(text) <= OUTPUT_MAX) return text;
  const room = OUTPUT_MAX - Buffer.byteLength(CUT);
  const kept: string[] = [];
  let size = 0;
  for (const line of text.split("\n")) {
    size += Buffer.byteLength(line) + 1;
    if (size > room) break;
    kept.push(line);
  }
  return `${kept.join("\n")}\n${CUT}`;
}
