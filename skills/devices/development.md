# An app in development

Read the project before you run it: its `package.json` scripts, its README, how it builds. Use its own commands rather than a generic `npx` one.

`install <path>` takes an `.apk`, or a simulator's `.app`, and answers the app id. `open <id> --relaunch` then starts it fresh.

What a change needs before it shows, in a React Native or Expo app run from its dev server:

| Change | Then |
|---|---|
| JavaScript only | `metro reload`, or the dev server's own reload. Start the dev server with the project's own command: `metro prepare` isn't available |
| Native code, a native dependency, configuration built into the app | Rebuild, then `install` again |
| Anything, in a release build | Rebuild: a release build doesn't reload |

If your edit doesn't show, first check that the device runs the build you just made, before you change more code. After two failed builds or installs, stop and tell the person what failed, with the error.

## Dev servers

Open a dev server by its localhost link, such as `open host.exp.exponent exp://127.0.0.1:8081` for Expo Go on Android: agent-device routes the device's localhost to this computer. If the app can't load from it, read the server's output, and check what else listens on that port on 127.0.0.1 before you pick another one. Never stop a server, or any program, the person started. A first deep link may ask "Open in …?": expect it.

A new device has no Expo Go, and `open` then fails. In an Expo project, the project's own start command with `--ios` or `--android` can install it: read what it printed, and check that Expo Go is on the device before you call a failure harmless. `--android` may pick a real phone if one is connected: then download the `.apk` from expo.dev/go and `install` it on the emulator.

React Native's red or yellow overlay often says what's wrong: read it, and report it. When it's in the way of an unrelated step, `react-native dismiss-overlay`. `help react-native` has the rest.
