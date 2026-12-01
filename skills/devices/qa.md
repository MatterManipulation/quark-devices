# Testing an app

Two jobs, each with its own contract:

- **Following steps**, theirs or a test plan: do each exactly as written and report each step's result. A step that fails is a result, not something to work around.
- **Hunting for bugs**: map the flow they asked about, choose your checks for it, then finish each one or say what stopped it.

Findings come from what the app does on the device, never from reading its code. Write each one down as you find it, then go on: the commands that reproduce it, what you expected, what happened, how bad it is (blocks a main flow, crashes or loses data; breaks a feature; has a workaround; polish), and the evidence that shows it: a screenshot for how it looks, a recording for anything that moves, log lines for a crash. Reproduce it once more when that's safe, and say how often it happens when it doesn't always.

Where phone apps break beyond the happy path:

- the keyboard covering a field or a button
- Back in the middle of a flow
- `orientation landscape-left`
- leaving and returning: `home`, then `open` the app again
- a permission denied
- no network, on Android: `settings airplane on` (Wi-Fi off alone leaves an emulator's mobile data on), then check that a request really fails. An iPhone simulator uses the Mac's network, and `airplane` there changes only its status bar
- `settings appearance dark` and the largest `settings text-size`
- the first run against a returning one: `settings clear-app-state` erases the app's data, so only when the person said it can go

A few well-evidenced findings beat many thin ones. With none, say what you covered and what you didn't, rather than that the app has no bugs. Save the report where the person asked, or in their project, else in a temporary folder, and give them its path. `help dogfood` and `help manual-qa` have more.
