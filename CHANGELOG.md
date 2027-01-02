# Changes

## Unreleased

- On a phone Devices shows each device by its own screen, two across, with its name and state under it: a small picture taken as it comes into sight and as the device turns on, your other computers' devices too. It is never a file, and your own screenshots stay as they are; a device is asked at most once in 30 seconds, however many phones look. One that is off or asleep is an empty shape, one starting says so in it, and one that needs you has a warning. Each has a page: a picture of its screen, taken as you open it and again with **Take a new picture**, **Take over** and **Give back** while an agent uses it, and its log as the page beside. **Connect a phone** is in the bar. A device that goes while its page shows returns you to the list.
- After Matter restarts, an agent's call finds a device by the id it already had, without listing first.
- When adb restarts and takes over three seconds, as it does while a connected phone still waits for you to allow USB debugging, the device view comes back by itself. It ended for every device, with “The device view stopped.”
- Stopping an Android emulator keeps what was saved just before: Android writes it to its disk first. A file or contact saved seconds before a Stop could be empty or gone at the next start.
- Reading an Android device's log no longer copies all of it over adb (54 MB on one phone). The whole device's newest lines come in under a second, and over Wi-Fi errors and most searches come far sooner. A read cut off by a lost connection fails, instead of passing for the whole log.
- Showing an Android screen no longer copies the app in front off the device, all of it, for an icon that nothing shows.
- An agent's look at an Android screen always reaches it: a detailed screen, such as a photo, was refused as too large. The picture is at most 1,568 pixels on the long side, and its line gives the scale, so a point divided by it is the one to press. The person's own screenshot stays full size.
- `page` takes a command in `args` and runs it once the page is watched, so its answer holds the requests a press causes. Watching in one call and pressing in another missed them: an agent's calls can run one after another.
- A batch's answer ends with the screen it left, also when a step failed, so an agent needn't ask for it. An error agent-device prints twice is answered once.
- A log that fills fast takes about a third of the work it did: only the lines that arrive are drawn, not all 2,000 again, and typing in its search answers sooner. The list keeps following the newest line when long lines arrive.
- On another computer, an Android screen you come back to after a minute is sent at 2.5 Mbit/s again, as when you first opened it, and not at the full rate, which a slower connection fell seconds behind.
- While an Android screen shows and doesn't move, Devices runs 19 to 26 adb commands a minute (on a Galaxy S20), not 208.
- Once Xcode is ready, an action on an iPhone simulator, and each 10-second look at the list, runs one of Apple's programs first instead of four: it asks for the simulators, not for Xcode's state too. Xcode is checked again when that list fails or is empty, when Devices opens, when an agent lists devices, when a simulator starts or stops, and with **Check again**.
- An Android download that breaks off goes on from the bytes that came, instead of from its first: by itself up to five times while it runs, and on the next **Download** or **Try again** after Cancel, a lost connection or Matter's end. What came is kept for a week.

- Agents can read what a debuggable Android app's visible web page shows a developer: its console, its requests while watched and its load timing, without headers, bodies, cookies or storage.

- A device's screen shows on your other computers: Devices' window there shows it live and takes your taps and every toolbar button, carried by Matter inside your own network, an Android screen at 2.5 Mbit/s while only other computers show it. Where it can't, its place says why, with **Try again**. Agents there that may see Matter's windows see it in their pictures. A phone still shows where the screen is.

- Where no adb runs, Devices starts its own with Google's adb too: it aborted on the address Devices gave it, so on a Mac no phone was listed until another program ran adb. It listens on this computer alone, mDNS off, so a phone paired over Wi-Fi that Devices' own adb holds is connected by its address. What adb said when it doesn't start is in Devices' Log.
- `react-devtools` keeps each device's dev server and saved profile apart.

- Security: an agent's command could name another device or session, or run `metro prepare`, by words that Devices and agent-device read differently (`snapshot --scope -- --serial …`, `metro --json prepare`). Such words are refused, and Devices' own device and session come last.

- Agents drive devices with agent-device 0.21.42, whose taps and keys on Android no longer wait for every animation to end, and which adds `audit`, `shake` and `scroll refresh`. A batch step names its element with `selector`, `ref`, or `x` and `y`. `close` closes the app.
- Devices still ends its iPhone simulator test runners when it stops: agent-device now writes their start another way.
- Refused: agent-device's `takeover`, the flags that describe a device a proxy would lease, and `target` in a batch step, which now picks a kind of device.

- An agent's press that left the screen's tree as it was says so, so the agent looks before it presses again.
- An agent's first list waits for adb's devices, up to three seconds where Devices started adb itself, and says when it isn't whole. It says why there are no phones on every system, and names the adb Devices uses once **Use your devices** is allowed.
- The skill and the guide name the helper app agent-device leaves on an Android device, and the skill says how to remove it from a person's phone. The skill also says which adb work is fine, how to read text, how to save a smaller picture, what to do if a keyboard stays, and to leave secrets to the person.

- With nothing connected, Devices no longer draws an empty phone that says **Pick a device**: it says what this computer can show and the next step for each kind, or why a kind can't run here.
- In a short or narrow pane, a device keeps its size and the stage scrolls, instead of shrinking to a dot.
- On Linux on Arm, Matter no longer says Devices needs setup, with **Install adb**, while adb is installed and Devices' window hasn't opened yet.

- Running work ends with a named, coded failure when its device stops or disconnects, including work that became a task. Its programs end before the failure is answered.
- Stop and resize confirm what they did and name the device. Resizing a device that left the list fails instead of saving an unseen size.

- In a short window, open the folded controls with **More**, a right click on the toolbar, or Menu or Shift+F10 on a toolbar control. Android’s controls keep Back, Home, Recent apps and Power; appearance says Switch to light or Switch to dark. **Stop device** is last.

- A device on the stage stands alone, with no frame round it: its tools in a quiet pill at its side, and its name under it with its system, or who has it, on a second line. Its resize handle is a short arc at its lower right corner, shown when you reach for it.
- A device has a thin dark body and one quiet edge around its screen, with a soft outer shadow. Its accent still shows agent control or a file dragged over it.

- The list and Setup name each platform: **Android phones**, **Android emulators** and **iOS simulators**. Tool descriptions name the platforms too.

- **Connect a phone** is in the list alone; the empty stage no longer repeats it.

- Approval lines keep long or multiline device names from hiding their platform or requested size.

- Approvals name the device, platform and action. Command lines name only a kind bound to that device, never its arguments.
- Saved data Devices can't read is refused and left as it is, and the words name its file; data a newer version of Devices saved says to update Devices.

- Devices shows Android phones, Android emulators and iPhone and iPad simulators together. Each screen has its own frame and controls in Matter’s icon style, with a name below it when several screens are shown.
- **Setup** uses rows with actions beside them. Android downloads show what is missing and one progress indicator; phone connections use one link and **Resume** returns control to agents.
- **Add from a quark** and **Add gluon** start with devices that are on; type to find the others. Phones precede tablets, with iPhones and iPads distinguished.
- Saved emulators appear at startup; external emulators use their AVD names. Simulator groups show the iOS version once.
- Add a device to a conversation or another quark as a live gluon. It fills its holder, shows its system beneath the screen and opens at that device. Holding an off device leaves it off.
- Logs have named **Errors only**, **Copy** and **Clear** icons beside search. Narrow panels keep controls and messages in view; an empty log explains what to do, and connection failures show the tool’s reason.
- Updating Android’s tools keeps the previous copy until the new one is in place.
- An Android emulator’s light and dark controls wait for boot and work from its first start. Failures appear on the control’s tooltip.
- An agent's start of an emulator or simulator shows under its request in the conversation: Google's license, the download as far as it is, the start, then that the device is ready. **Cancel** and **Stop** there act as the window's do.
- A simulator shut down outside Devices clears its live screen; capture checks whether it is still running.
- A device keeps its shape while its screen hasn't said its size: a phone that was on no longer draws as a small pill without a screen. An iPad's frame is an iPad's before its picture arrives, and a stopped device keeps the shape its screen had.
- Every device fits its window and gets smaller with it, down to 240 px on its long side, beside the others; only below that does the stage scroll. In a short window the controls that don't fit beside a device go under **…**.
- Drag a device's lower right corner to make it smaller or larger; Devices keeps each device's size. Double-click the corner, or choose **Fit to window** under **…**, to fit the window again; a device larger than its window keeps its picture and the stage scrolls. An agent can do the same (**Resize a device in Devices' window**).

## 0.1.0

A device that takes adb over the network without pairing connects by its address and port, beside pairing; a failed connect says what adb said. An Android screen says it scrolls by dragging when the mouse wheel turns over it.

On Linux on Arm, where Google makes no Android tools, Devices uses the adb your system installs for phones over USB or Wi-Fi.

Devices is a new quark, which takes over from Phones and carries nothing over: its Android tools and emulators download again, and an installed Phones keeps its data until you remove it.
