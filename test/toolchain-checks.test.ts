import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import type { Run } from "../src/programs.js";
import {
  accelCheck,
  loopbackPortTaken,
  parseWindowsVirtualization,
} from "../src/toolchain/checks.js";

/** A Run that answers `code` and records what it was asked to run. */
function exits(code: number | null): { run: Run<never>; asked: unknown[][] } {
  const asked: unknown[][] = [];
  return {
    asked,
    run: (file, args, options) =>
      Effect.sync(() => {
        asked.push([file, args, options?.env]);
        return { code, stdout: "accel:\n0\nwhatever it prints\naccel", stderr: "" };
      }),
  };
}

describe("accelCheck", () => {
  it("runs the emulator's own check with Devices' environment", async () => {
    const { run, asked } = exits(0);
    await Effect.runPromise(
      accelCheck(run, "/data/sdk/emulator/emulator", { ANDROID_HOME: "/data/sdk" }),
    );
    expect(asked).toEqual([
      ["/data/sdk/emulator/emulator", ["-accel-check"], { ANDROID_HOME: "/data/sdk" }],
    ]);
  });

  it("decides by the exit code alone, whatever the check prints", async () => {
    expect(await Effect.runPromise(accelCheck(exits(0).run, "emulator", {}))).toEqual({
      state: "ok",
    });
    expect(await Effect.runPromise(accelCheck(exits(10).run, "emulator", {}))).toEqual({
      state: "failed",
      code: 10,
    });
    expect(await Effect.runPromise(accelCheck(exits(null).run, "emulator", {}))).toEqual({
      state: "failed",
      code: null,
    });
  });
});

describe("loopbackPortTaken", () => {
  it("is true while another program listens on the port, false once it stops", async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { port } = other.address() as AddressInfo;
    expect(await Effect.runPromise(loopbackPortTaken(port))).toBe(true);
    await new Promise((resolve) => other.close(resolve));
    expect(await Effect.runPromise(loopbackPortTaken(port))).toBe(false);
  });
});

describe("parseWindowsVirtualization", () => {
  it("reads the firmware's setting and Hypervisor Platform's state", () => {
    // A laptop with VT-x off in its firmware and Hypervisor Platform on.
    expect(
      parseWindowsVirtualization('{"hypervisor":false,"firmware":false,"platform":1}'),
    ).toEqual({ firmware: false, platform: true });
    expect(parseWindowsVirtualization('{"hypervisor":false,"firmware":true,"platform":2}')).toEqual(
      { firmware: true, platform: false },
    );
  });

  it("counts a running hypervisor as virtualization on, which Windows then reports as off", () => {
    expect(parseWindowsVirtualization('{"hypervisor":true,"firmware":false,"platform":2}')).toEqual(
      { firmware: true, platform: false },
    );
  });

  it("says nothing it wasn't told", () => {
    expect(parseWindowsVirtualization("")).toEqual({ firmware: null, platform: null });
    expect(parseWindowsVirtualization('{"platform":3}')).toEqual({
      firmware: null,
      platform: null,
    });
  });
});
