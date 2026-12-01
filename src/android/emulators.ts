// Android emulators Devices starts: each under Processes.command, on a console port
// Devices picks, so its adb serial (emulator-<port>) is known before it boots.
/** Console ports Devices gives emulators: even, each with the next one for adb. */
export const FIRST_PORT = 5560;
const LAST_PORT = 5680;

/** The first console port whose pair is free, or none. */
export function freePort(taken: ReadonlySet<number>): number | undefined {
  for (let port = FIRST_PORT; port <= LAST_PORT; port += 2)
    if (!taken.has(port) && !taken.has(port + 1)) return port;
  return undefined;
}

/** The emulator's arguments: no window of its own (Devices' window shows it), no sound. */
export function emulatorArgs(avd: string, port: number): string[] {
  return [
    "-avd",
    avd,
    "-port",
    String(port),
    "-no-window",
    "-no-audio",
    "-no-boot-anim",
    "-no-metrics",
    // Quick boot rolls back to the snapshot the last Stop saved. Matter quitting or
    // Devices crashing kills an emulator with no save, so every app and file since
    // then went. A fresh boot is slower, and its disk is simply its disk.
    "-no-snapshot",
  ];
}

export const serialOf = (port: number) => `emulator-${port}`;

/** The adb arguments that wait on the device itself until Android has finished
 * booting and its shared storage takes files, which it refuses for a few seconds
 * after: a device called ready has to take the file an agent copies next. The
 * probe is a file of Devices' own, `probe` a name nobody else has. */
export function bootWaitArgs(serial: string, probe: string): string[] {
  return [
    "-s",
    serial,
    "wait-for-device",
    "shell",
    `while [ "$(getprop sys.boot_completed)" != "1" ]; do sleep 1; done; until mkdir -p /sdcard/Download 2>/dev/null && touch '/sdcard/Download/${probe}' 2>/dev/null; do sleep 1; done; rm -f '/sdcard/Download/${probe}'`,
  ];
}
