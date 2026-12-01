import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { type Archive, EMULATOR, PLATFORM_TOOLS, SYSTEM_IMAGE } from "./pins.js";

export type Os = "macos" | "windows" | "linux";
export type Arch = "arm64" | "x64";
export interface Host {
  os: Os;
  arch: Arch;
}

const OS: Partial<Record<NodeJS.Platform, Os>> = {
  darwin: "macos",
  win32: "windows",
  linux: "linux",
};

/** The computer Devices runs on, as Matter's own build for it says. */
export function currentHost(): Host {
  const os = OS[process.platform];
  const arch = process.arch;
  if (!os || (arch !== "arm64" && arch !== "x64"))
    throw new Error(`Devices doesn't know ${process.platform} on ${arch}`);
  return { os, arch };
}

/** The run's computer, replaceable by tests without invoking another platform's tools. */
export class Computer extends Context.Service<Computer, Host>()("@matter/devices/Computer") {
  static readonly layer = Layer.sync(Computer, currentHost);
}

export type Abi = keyof typeof SYSTEM_IMAGE.archives;

/** The system image an emulator boots: the folder its zip unpacks into
 * (`archive.into`) is the AVD's image.sysdir.1. */
export interface SystemImage {
  api: string;
  tagId: string;
  tagDisplay: string;
  abi: Abi;
  archive: Archive;
}

/** What this computer can run at all: each part's archive from Google, or
 * none where Google makes no build that runs here. */
export interface Offer {
  /** platform-tools: adb, for phones and emulators alike. */
  tools: Archive | undefined;
  /** Where Google makes none, the system's own adb from PATH reaches phones. */
  systemAdb: boolean;
  /** The emulator and the image it boots, which also need `tools`. */
  emulator: { program: Archive; image: SystemImage } | undefined;
  /** Apple makes Xcode, and so the iOS Simulator, only for macOS; the hub's
   * simulator capture is built for Apple silicon alone. */
  simulator: boolean;
}

export function offered(host: Host): Offer {
  // Google's list names no processor for platform-tools: its Linux build is
  // x86-64 only (checked with `file`), and Windows on Arm runs the x64 build
  // under emulation.
  const tools = host.os === "linux" && host.arch !== "x64" ? undefined : PLATFORM_TOOLS[host.os];
  const program = (EMULATOR as Partial<Record<string, Archive>>)[`${host.os}-${host.arch}`];
  const abi: Abi = host.arch === "arm64" ? "arm64-v8a" : "x86_64";
  const { api, tagId, tagDisplay } = SYSTEM_IMAGE;
  return {
    tools,
    systemAdb: tools === undefined,
    emulator:
      tools && program
        ? { program, image: { api, tagId, tagDisplay, abi, archive: SYSTEM_IMAGE.archives[abi] } }
        : undefined,
    simulator: host.os === "macos" && host.arch === "arm64",
  };
}
