// adb's device lines and track-devices frames, as adb 37 prints them.
import { expect, test } from "vitest";
import { parseAddress, parseDeviceLines, takeFrames } from "../src/android/adb.js";

const LIST = `List of devices attached
R3CN90TEST1            device usb:1048576X product:dm1qxeea model:SM_S911B device:dm1q transport_id:1
emulator-5560          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a transport_id:3
0123456789ABCDEF       no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:4
R58N12ABCDE            unauthorized usb:0-1 transport_id:5
192.168.1.20:41237     offline transport_id:6
`;

test("each device line gives its serial, what the person can act on, and its model", () => {
  expect(parseDeviceLines(LIST)).toEqual([
    { serial: "R3CN90TEST1", state: "ready", model: "SM S911B" },
    { serial: "emulator-5560", state: "ready", model: "sdk gphone64 arm64" },
    { serial: "0123456789ABCDEF", state: "no-permission", model: undefined },
    { serial: "R58N12ABCDE", state: "unauthorized", model: undefined },
    { serial: "192.168.1.20:41237", state: "offline", model: undefined },
  ]);
});

test("a state adb names that Devices doesn't know leaves that device out, not the rest", () => {
  const lines = "SERIAL1 recovery usb:1\nSERIAL2 device model:Pixel_8\n";
  expect(parseDeviceLines(lines)).toEqual([
    { serial: "SERIAL2", state: "ready", model: "Pixel 8" },
  ]);
});

test("track-devices frames split on their hex length, an unfinished one kept for the next chunk", () => {
  const first = "R3CN90TEST1\tdevice\n";
  const second = "";
  const length = (text: string) => text.length.toString(16).padStart(4, "0");
  const stream = `${length(first)}${first}${length(second)}${second}00`;
  expect(takeFrames(stream)).toEqual({ frames: [first, second], rest: "00" });
  const whole = takeFrames(`${length(first)}${first.slice(0, 5)}`);
  expect(whole).toEqual({ frames: [], rest: `${length(first)}${first.slice(0, 5)}` });
});

test("a frame without a hex length says the stream lost its place, not a silent empty list", () => {
  expect(takeFrames("zzzzRFCW")).toEqual({ lost: "zzzz" });
});

test("frames whose newlines Windows wrote as CRLF split as adb counted them", () => {
  const lines = "emulator-5554\tdevice product:sdk model:Pixel\nR3CN90TEST1\tdevice\n";
  const length = lines.length.toString(16).padStart(4, "0");
  const crlf = `${length}${lines}${length}${lines}`.replaceAll("\n", "\r\n");
  expect(takeFrames(crlf)).toEqual({ frames: [lines, lines], rest: "" });
});

test("a pairing address is host and port; anything else is refused", () => {
  expect(parseAddress("192.168.1.20:41237")).toEqual({ host: "192.168.1.20", port: 41237 });
  expect(parseAddress(" [fe80::1]:5555 ")).toEqual({ host: "[fe80::1]", port: 5555 });
  expect(parseAddress("192.168.1.20")).toBeUndefined();
  expect(parseAddress("192.168.1.20:70000")).toBeUndefined();
  expect(parseAddress("host:12; rm -rf /")).toBeUndefined();
});
