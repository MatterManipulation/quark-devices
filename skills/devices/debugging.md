# Crashes, freezes and slow screens

Reproduce it first, then read the evidence while it's fresh.

The window follows a log while its panel is read. Closing it ends that reader; turning Devices off ends its log programs.

**A crash or an error.** Right after it happens, read `logs` with `app` and `errors` (on a simulator it reaches back a minute for the whole device, five for one app), and `search` for a name or a message. An empty answer for one app proves nothing: read the whole device's log too, without `app`. Look at the screen as well, for a React Native overlay or an "isn't responding" dialog. For a narrow window there is a second log, agent-device's own, kept in a file and run through `matter_devices_use`: once you've kept what you need so far, run `logs clear --restart`, then `logs mark "<what you'll do>"`, reproduce, and search the file `logs path` names. Those commands don't clear or mark what the `logs` tool answers or what the window shows.

**Network.** `network dump --include headers` lists the requests the app's log shows. An app that doesn't log its requests shows none, which doesn't mean it made none.

**Slowness.** Measure it, and report what you measured: call it smooth or slow only against a threshold the person gave or a source you name.

- On Android, `perf frames` counts the app's frames since it was last read. Read it once to start, do the interaction, then read it again: it answers the share of dropped frames and the worst windows.
- `perf memory sample` reads the app's memory now. Take one before and one after repeating a flow a few times, and look for growth. `perf memory snapshot --kind android-hprof --out <absolute path>` saves a heap dump.
- CPU profiles and traces keep their capture in a file: read the bounded report `help perf` shows how to make, not the capture.
- Compare the same device, build and interaction, before and after a change, and say what you measured on: an emulator, a simulator or a debug build doesn't tell how a phone with a release build feels.

React Native renders and rerenders: `help react-devtools`. `help debugging` has the rest.
