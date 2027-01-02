<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/icon-dark.svg">
    <img src=".github/readme/icon-light.svg" width="72" height="72" alt="">
  </picture>
</p>

<h1 align="center">Devices</h1>

<p align="center">
  Android phones, Android emulators and iOS simulators that you and your agents use together.<br>
  A quark for <a href="https://mattermanipulation.com">Matter</a>: get it in Matter’s <b>Marketplace</b>.
</p>

<p align="center">
  <img src=".github/readme/flight-9-check-in.png" alt="Acme guest phone listed under iOS simulators and showing the Flight 9 check-in form for Stand B beside its toolbar">
</p>

Use an Android phone or emulator inside Matter, or an iPhone simulator on a Mac. Your agent can read the screen and use the device when you allow it.

## Before you start

Android emulators download about **2.5 GB** after you accept Google's license. They use **7 GB** on disk and need **9 GB free** during setup. Google's image has no Play Store.

iPhone and iPad simulators need an Apple silicon Mac, Xcode and Matter for Apple silicon.

Linux on Arm supports Android phones with your system's adb. It cannot download or start emulators. On Debian or Ubuntu, install adb with `sudo apt install adb`.

## Start a device, or connect your phone

With nothing connected, Devices says what this computer can show and the next step for each kind.

Under **Android phones**, choose **Download** before connecting a phone, then **Connect a phone over Wi-Fi or USB**. Connect with a USB cable, or pair over Wi-Fi with the code the phone shows on Android 11 or later. The window gives the setup steps. Allow this computer when the phone asks.

Under **Android emulators**, start the Android phone. Its first start downloads the tools and image. The phone has a 1080 × 2400 screen and 2 GB of memory. Emulators started by another program, such as Android Studio, also appear, and that program starts and stops them.

Under **iOS simulators**, choose one of Xcode's iPhones or iPads. **Setup**, in Settings, covers Xcode and virtualization.

## Use the screen

Click, type and scroll as you would on the device. The toolbar has **Home**, **Rotate**, **Switch to light** or **Switch to dark**, and **Open a link**; an Android device also has **Back** and **Recent apps**. In a short window, the ones that don't fit are under **More**: its button, a right click on the toolbar, or Menu or Shift+F10 on a toolbar control. **Stop device** is last.

Each device fits the window, beside the others. To make one smaller or larger, drag its lower right corner, or focus the corner and use the arrow keys, and Devices keeps that size. Double-click the corner, or choose **Fit to window**, to fit the window again.

A link to this computer's `localhost`, such as a dev server, reaches it from an Android device too.

![Acme guest phone with booking code ACME9 entered and Ada Novak’s Flight 9 guest badge for Stand B](screenshots/1-flight-9-guest-badge.png)

## Screenshots and files

A screenshot is copied at once and offered to save. Drop an `.apk` or a simulator's `.app` on the screen to install it. Drop another file to copy it to the device, one at a time.

![Ada Novak’s Flight 9 badge above the confirmation that Flight-9-guest-pass.txt was copied to the iPhone’s Files app](screenshots/2-copy-guest-pass.png)

## Read logs

**Show logs** follows the app on screen or the whole device. Narrow it with search or the **Errors only** icon. The icons beside them copy or clear it. Search and Clear affect the last 2,000 lines held in the panel, not the device's own log. Each line is limited to 2,000 characters.

Closing the panel ends its log reader. Turning Devices off ends its log programs too.

![Ada Novak’s Flight 9 badge in Safari above the live MobileSafari log, filtered to cache messages](screenshots/3-safari-live-logs.png)

## Beside a conversation

Hold a device beside a conversation or a coding thread: choose **Add from a quark** in the message box's **+** menu, then Devices and a device. Devices that are on appear first. Type to find one that is off. The list names each device's kind: iPad simulator, iPhone simulator, Android emulator or Android phone.

Open it beside the chat to use its screen. Closing either view leaves it running in Devices. Adding an off device leaves it off.

## On several computers, or from your phone

With Matter on several computers, the list shows each computer's devices under its name. Picking one opens it in that computer's Devices. **Run on**, at the top of **Connect a phone**, chooses which computer the phone connects to.

A device's screen shows, and takes your taps and its toolbar's buttons, in Matter on each of your computers that added the one it is connected to. Matter carries it inside your own Tailscale network while the device is on screen. An Android screen only other computers show is sent at 2.5 Mbit/s, and at the full rate while its own computer shows it too. On a connection that carries less, the picture can lag by seconds. Files are dropped on its screen in Matter on that computer.

On a phone, a device's page shows a picture of its screen, taken as you open it and again with **Take a new picture**. Take over, Give back, links, appearance, logs and Stop work from there; the live screen, Back, Home and Rotate need a computer.

Agents on the computer you are at that may see Matter's windows see the device's screen in a picture of the window, as they do on the device's own computer.

On a touch screen, every control is a finger's size and the corner to resize a device is always shown.

## When your agent uses it

Agents can always list devices. Turn on **Use your devices** in Matter's allowed actions to let them do more.

When an agent starts a device, the card under its request shows the download, the start and then that the device is ready, with **Cancel** or **Stop** while it waits.

A ring marks agent control until a minute after its last command. Your first tap, key, scroll or toolbar press stops its command. Further use, start and stop calls wait until you choose **Resume agent**.

![Ada Novak’s Flight 9 badge on the iPhone with a blue ring and the line An agent is using it](screenshots/4-agent-control.png)

Reading an Android screen installs a small helper app, `com.callstack.agentdevice.snapshothelper`. It stays on the device. Agents are told to remove it from your phone when they finish, and you can uninstall it yourself.

Stopping a device or losing its connection ends its running commands, screenshots, installs, file copies and log reads with a failure naming it. A command running as a task ends too. Matter tells its agent the result. What the command did before it ended is unknown.

### What an agent reads of a web page

Only of an app built for debugging, on an Android phone or emulator, and only the page on its screen: what it wrote to its console, the requests it makes while the agent watches (address, status, size and time) and how long it took to load. Addresses come without their query, unless they are your own computer's or your network's. Headers, contents, cookies and storage are never read, nothing is run in the page, and no port is opened on your computer. Your first input on the device ends it.

## What your agent can do

- List connected devices, why no phone is listed, and the adb Devices uses.
- Read a screen and use the device when you allow it.
- Read what a debuggable Android app's visible web page shows a developer: its console, its requests and its load timing, when you allow **Use your devices**.
- Start and stop devices, read logs and copy files.
- Resize a device in the window, or fit it to the window again. Stop and resize each confirm what they did, naming the device.
