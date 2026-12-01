import { describe, expect, it } from "vitest";
import { type Host, offered } from "../src/toolchain/host.js";
import { licensesFor } from "../src/toolchain/licenses.js";
import { androidEnv, toolchainPaths } from "../src/toolchain/paths.js";
import { EMULATOR, PLATFORM_TOOLS, SYSTEM_IMAGE } from "../src/toolchain/pins.js";

describe("offered", () => {
  it.each<[Host, string | undefined, string | undefined, string | undefined, boolean]>([
    [
      { os: "macos", arch: "arm64" },
      PLATFORM_TOOLS.macos.url,
      EMULATOR["macos-arm64"].url,
      "arm64-v8a",
      true,
    ],
    // The hub's simulator capture is built for Apple silicon alone.
    [
      { os: "macos", arch: "x64" },
      PLATFORM_TOOLS.macos.url,
      EMULATOR["macos-x64"].url,
      "x86_64",
      false,
    ],
    [
      { os: "windows", arch: "x64" },
      PLATFORM_TOOLS.windows.url,
      EMULATOR["windows-x64"].url,
      "x86_64",
      false,
    ],
    // Windows on Arm runs the x64 platform-tools, and no emulator.
    [{ os: "windows", arch: "arm64" }, PLATFORM_TOOLS.windows.url, undefined, undefined, false],
    [
      { os: "linux", arch: "x64" },
      PLATFORM_TOOLS.linux.url,
      EMULATOR["linux-x64"].url,
      "x86_64",
      false,
    ],
    // Google's Linux platform-tools are x86-64 programs.
    [{ os: "linux", arch: "arm64" }, undefined, undefined, undefined, false],
  ])("%o gets the builds that run on it", (host, tools, emulator, abi, simulator) => {
    const offer = offered(host);
    expect(offer.tools?.url).toBe(tools);
    expect(offer.emulator?.program.url).toBe(emulator);
    expect(offer.emulator?.image.abi).toBe(abi);
    expect(offer.emulator?.image.archive.url).toBe(
      abi && SYSTEM_IMAGE.archives[abi as "x86_64"].url,
    );
    expect(offer.simulator).toBe(simulator);
    // Where Google makes no adb, the system's own reaches phones.
    expect(offer.systemAdb).toBe(tools === undefined);
  });
});

describe("licensesFor", () => {
  it("asks for the Arm image's license only where the Arm image downloads", () => {
    expect(licensesFor(offered({ os: "macos", arch: "arm64" }))).toEqual([
      "android-sdk-license",
      "android-sdk-arm-dbt-license",
    ]);
    expect(licensesFor(offered({ os: "linux", arch: "x64" }))).toEqual(["android-sdk-license"]);
    expect(licensesFor(offered({ os: "windows", arch: "arm64" }))).toEqual(["android-sdk-license"]);
    expect(licensesFor(offered({ os: "linux", arch: "arm64" }))).toEqual([]);
  });
});

describe("toolchainPaths", () => {
  it("names Windows' programs with .exe", () => {
    expect(toolchainPaths("data", "windows").adb.endsWith("adb.exe")).toBe(true);
    expect(toolchainPaths("data", "windows").emulator.endsWith("emulator.exe")).toBe(true);
    expect(toolchainPaths("data", "linux").adb.endsWith("adb")).toBe(true);
  });
});

it("Android clients connect to the owned or shared server without starting one implicitly", () => {
  const env = androidEnv(toolchainPaths("data", "linux"), 5037);
  expect(env.ANDROID_ADB_SERVER_ADDRESS).toBe("127.0.0.1");
  expect(env.ADB_SERVER_SOCKET).toBe("tcp:127.0.0.1:5037");
});
