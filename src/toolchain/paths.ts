import { join } from "node:path";
import type { Os } from "./host.js";
import type { EMULATOR, PLATFORM_TOOLS } from "./pins.js";

type Into<Pins> = Pins[keyof Pins] extends { into: infer Folder } ? Folder : never;
// Typed by the pins, so a reprint that moves either folder fails to compile here.
const TOOLS: Into<typeof PLATFORM_TOOLS> = "platform-tools";
const EMULATOR_FOLDER: Into<typeof EMULATOR> = "emulator";

/** Where Devices keeps Google's tools in its data folder: `sdk` is laid out as
 * an Android SDK root, each archive in the folder its `into` names. */
export interface ToolchainPaths {
  sdk: string;
  /** platform-tools, which the hub needs first on its PATH. */
  platformTools: string;
  adb: string;
  emulator: string;
  /** The emulators Devices made (ANDROID_AVD_HOME). */
  avd: string;
}

export function toolchainPaths(dataDir: string, os: Os): ToolchainPaths {
  const sdk = join(dataDir, "sdk");
  const exe = os === "windows" ? ".exe" : "";
  return {
    sdk,
    platformTools: join(sdk, TOOLS),
    adb: join(sdk, TOOLS, `adb${exe}`),
    emulator: join(sdk, EMULATOR_FOLDER, `emulator${exe}`),
    avd: join(dataDir, "avd"),
  };
}

/** The environment for every Android program Devices starts: its own SDK and
 * emulators, and its own adb server on `adbPort`, which an emulator also tells
 * when it starts. Both keep the person's ~/.android: adb keeps its key there
 * whatever the environment says (platform-tools 37 reads no ANDROID_USER_HOME),
 * and the emulator lets adb in with the key it finds in its own home
 * (ANDROID_EMULATOR_HOME), so moving that home locks adb out. */
export function androidEnv(paths: ToolchainPaths, adbPort: number): Record<string, string> {
  return {
    ANDROID_HOME: paths.sdk,
    ANDROID_SDK_ROOT: paths.sdk,
    ANDROID_AVD_HOME: paths.avd,
    ANDROID_ADB_SERVER_PORT: String(adbPort),
    // adb treats numeric loopback as a remote server (socket_spec.cpp): when
    // it disappears, clients fail instead of detaching a replacement server.
    // https://android.googlesource.com/platform/packages/modules/adb/+/refs/heads/main/socket_spec.cpp
    ANDROID_ADB_SERVER_ADDRESS: "127.0.0.1",
    ADB_SERVER_SOCKET: `tcp:127.0.0.1:${adbPort}`,
  };
}
