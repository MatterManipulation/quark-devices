# Devices

A quark for Matter: Android phones, Android emulators and iPhone simulators that the person and their agents use together. `DESIGN.md` holds its owners and the calls made while building it.

## Working here

- With npm 12 or later (Matter's own is in `<Matter home>/kit/<sha>/bin`) and the installed Matter's `bin` on PATH (`~/.matter/bin` by default): `npm install`, then `npm run validate` (type check, tests, Biome). `npm test` alone while iterating. `matter-quark link` after an npm install or a Matter update.
- The kit is under `node_modules/@matter/<package>/.kit/`: a path the contract names in `src/sdk/` or `src/testing/` is there (the test API is `@matter/testing/.kit/api.ts`).
- Run it in a throwaway Matter, never the person's: `home=$(matter-quark home)`, start Matter on it (macOS: `MATTER_HOME="$home" /Applications/Matter.app/Contents/MacOS/Matter`; Linux: `MATTER_HOME="$home" matter`), then `MATTER_HOME="$home" "$home/bin/matter-quark" dev` installs each change. `"$home/bin/matter-quark" mcp` connects you to that Matter: `matter_window_open` opens the quark, `matter_screenshot` shows you its window. Quit that Matter and remove the home when done.
- Tests run Devices' real owners against stand-in programs on the test's clock: `test/programs.ts` (a program the test drives) and `test/harness.ts` (a computer, adb's port, and every start). `test/agent-device-cli.test.ts` runs agent-device's own client against a stand-in daemon. `test/log-lifetime.test.ts` uses `testProcesses` for real stand-in programs, including one outside the reader's process group. No test starts a real adb server, emulator, simulator or phone. Code that ends a process it didn't start through Matter (`src/apple/runners.ts`) uses a recorder in place of the signal.
- Nothing about a real device can be seen on a machine without one: say which changes a person must check on a device.

## What it keeps to

- Every program runs under Matter's `Processes`, in a scope of its own, and ends with Devices' run; adb clients never start a server of their own.
- Nothing downloads or installs on the computer without the person's yes: Google's downloads ask for its license in the call, and an agent's `cdp`, `metro prepare` and `install-from-source` are refused.
- An agent's command runs on the device and in the session Devices picked: the pins go after every flag of the agent's and before its text, a `--` right after a flag is refused (agent-device would take it as the flag's value and read on), only the second word says a command's action (`metro reload`), and every other way agent-device has to pick a device, session or runner is refused (`src/agent-device.ts`). `react-devtools` keeps only the session: it reads the app connected to the dev server it reaches, on whichever device.
- A web page is read through its app's own DevTools socket (`src/page.ts`), on a stream through adb's server: no forward, so no port and nothing left. Only the app named, by its user and process; only its one visible page; nothing is run in it (`Runtime`, `Page.enable` and `Debugger` stay off). What it says is data: bounded, cleaned and never followed.
- A device has one driver at a time, held where agents' commands and page reads run (`src/agent.ts`): agents, from their first command until a minute after their last, or the person, whose first input takes it from them until they give it back.
- Agents can always list devices; seeing a screen, starting, stopping, using, reading a log or a web page and copying need "Use your devices". What the person does in the window needs none.
- Android arrivals and logs use streams (`adb track-devices`, the log stream). Pending emulator boots use a declared ten-second Matter pace; appearance waits for `sys.boot_completed=1`. Simulator snapshots use one declared ten-second Matter pace while Devices or Setup is on screen; a capture ending also refreshes them. adb links at the first window or agent's list; logs are followed only while read.

## Held devices

`public/devices.ts` is `@matter/devices/devices`, contract v1. Its `list` reads the published roster; `src/gluons.ts` reads the roster owner's snapshot, with no refresh or device command. An absent item or empty search fails `DEVICES_NOT_READY` while initial discovery or Android's reconnect is pending. Simulator refreshes retain the last answer while reading or if a read fails; before its first answer, a failed read stays pending. Sources not offered or set up, and Android idle or failed without a retry, have answered with no devices. `src/index.ts` tells Matter when that snapshot changes, including discovery answering with no devices.

The list reads every computer that runs Devices (`EveryDeviceList`). Whether the person is at the computer, and its name, is the kit's `useComputer` (`useElsewhere`, `ui/here.ts`): away from it, a dropped file's path and Save… aren't offered. The device view answers on that computer's loopback; `useView` (`ui/here.ts`) is the one way to it, carried to another of the person's computers by the kit's `useLoopbackPort`, and where it isn't reached (a phone) what goes through it isn't offered. Any program on a computer it is carried to reaches the proxy there, so the proxy refuses each connection without its token (`src/proxy.ts`). Its port is offered to Matter for as long as it listens (`heldProxy`); no other of Devices' is carried. `ui/DeviceGluon.tsx` draws the same `StageRow` and log panel as the window; `ui/use-device-view.ts` holds their shared calls. Its ID stays chosen when it disappears. Holding a device grants nothing and owns no device lifetime.

## How we work

The standards are `node_modules/@matter/sdk/.kit/docs/building-quarks.md`; the contract is `quark-contract.md` beside it, and `matter_quark_guide` is the guide Matter's agent reads. Read the standards before changing code, tests, UI or text, and their Reviewing section before reviewing.

- `main` is what people install, and pushing it publishes. Work on a branch.
- A change in behaviour gets another agent's review before it merges. Fix what a person or an agent would plausibly hit, or what crosses a security boundary; the rest is one line in your report.
- Before "done", look at every surface you touched in a dev Matter, in every state, dark and light, narrow and wide. What a tool call leaves in a conversation is a surface: have an agent use the tools and read its whole reply.
- Agents and people do the same things. Every act on the work has its tool, one act per tool, and a tool's answer names what acts on it next. No tool for what only arranges the person's view. Only approvals stay the person's.
- Less machinery: the smallest change that makes the product true, also against a reviewer's fuller proposal. A rare edge gets a sentence, not code.
- A rebuild keeps what it had. Set the old tools and behaviours beside the new before calling it done, and say which would go.
- Versioned stored shapes. A shape that changes raises its version and brings each older one to it after a copy; a file from a newer version, or without one, is refused unchanged with a coded failure (the contract's A stored shape that changes, and A database of its own).
- No slop. Plain words, one idea per sentence, nothing said twice. An action is a plain verb and its object ("Generate name").
- The README is for someone choosing and using the quark; `AGENTS.md`, `DESIGN.md` and `docs/` are for building it. Tool descriptions, guidance and the skill change in the same commit as the behaviour.
- Never touch the person's own Matter, its home or any quark's data there. Stop only processes you started, by PID. Never print a secret.
- Say "done" or "confirmed" only for what you ran or traced, and say what you didn't run.

### Publishing

Matter's own marketplace (`MatterManipulation/quarks`) lists this repository. People install from `main`; `README.md` and any `screenshots/` make its page. Matter offers an update whenever `main` changes, whatever `version` says: raise the version in the push that publishes.
