import { createServer } from "node:net";
import { CodedError } from "@matter/sdk";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Run } from "../programs.js";

export type Accel =
  /** Not checked yet: the emulator isn't installed, or its check runs. */
  | { state: "pending" }
  | { state: "ok" }
  /** `code` is the check's exit code, null when a signal ended it; on Windows,
   * what Windows says about virtualization, which that code doesn't tell. */
  | { state: "failed"; code: number | null; windows?: WindowsVirtualization };

/** What Windows says about virtualization when the emulator can't use it: the
 * emulator reports its driver missing whether the firmware has virtualization off
 * or Windows Hypervisor Platform is. Each is null when Windows doesn't say. */
export interface WindowsVirtualization {
  /** On in the firmware; a hypervisor running already says so. */
  firmware: boolean | null;
  /** Windows Hypervisor Platform is turned on (it starts with the next restart). */
  platform: boolean | null;
}

/** Reads it from Windows' own records, which need no administrator. */
export const WINDOWS_VIRTUALIZATION_SCRIPT = [
  "$p = Get-CimInstance Win32_Processor | Select-Object -First 1",
  "$c = Get-CimInstance Win32_ComputerSystem",
  "$f = Get-CimInstance Win32_OptionalFeature -Filter \"Name='HypervisorPlatform'\"",
  "@{ hypervisor = $c.HypervisorPresent; firmware = $p.VirtualizationFirmwareEnabled; platform = $f.InstallState } | ConvertTo-Json -Compress",
].join("; ");

/** Win32_OptionalFeature's InstallState: 1 is enabled, 2 disabled. */
export function parseWindowsVirtualization(stdout: string): WindowsVirtualization {
  let said: { hypervisor?: unknown; firmware?: unknown; platform?: unknown };
  try {
    said = JSON.parse(stdout) as typeof said;
  } catch {
    return { firmware: null, platform: null };
  }
  const flag = (value: unknown) => (typeof value === "boolean" ? value : null);
  return {
    // With a hypervisor running, Windows reports the firmware's setting as off.
    firmware: said.hypervisor === true ? true : flag(said.firmware),
    platform: said.platform === 1 ? true : said.platform === 2 ? false : null,
  };
}

/** Whether the emulator can use the processor's virtualization, as
 * `emulator -accel-check` says by its exit code alone. */
export const accelCheck = Effect.fn(function* <R>(
  run: Run<R>,
  emulator: string,
  env: Record<string, string>,
) {
  const { code } = yield* run(emulator, ["-accel-check"], { env });
  return code === 0 ? { state: "ok" as const } : { state: "failed" as const, code };
});

/** The port every adb server takes unless told otherwise, Android Studio's
 * included. Devices shares the server there, or starts its own on it. */
export const ADB_DEFAULT_PORT = 5037;

class PortProbeFailed extends CodedError<PortProbeFailed>()("PORT_PROBE_FAILED", {
  fields: { cause: Schema.Defect() },
  message: "Devices couldn't check a loopback port.",
}) {}

/** Whether another program listens on loopback `port`: on adb's default
 * port, that program's adb holds the phones on USB. */
export const loopbackPortTaken = (port: number) =>
  Effect.callback<boolean, PortProbeFailed>((resume) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) =>
      resume(
        error.code === "EADDRINUSE" ? Effect.succeed(true) : new PortProbeFailed({ cause: error }),
      ),
    );
    server.listen(port, "127.0.0.1", () => server.close(() => resume(Effect.succeed(false))));
    return Effect.sync(() => server.close());
  });
