import { publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";

export const idleDeviceState = Schema.Literals([
  "off",
  "starting",
  "stopping",
  "unauthorized",
  "no-permission",
  "offline",
]);
export const DeviceSummary = Schema.Struct({
  id: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(200)),
  name: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(500)),
  kind: Schema.Literals(["phone", "emulator", "simulator"]),
  state: Schema.Union([Schema.Literal("ready"), idleDeviceState]),
});

/** Devices offers gluon kind `device`, using the exact id its tools take.
 * List devices.v1 in uses, then hold Gluons.ref(devices.v1, "device", id).
 * Holding starts nothing and grants no allowed action. Actions use Devices' tools. */
export const devices = publicInterface(
  { provider: "devices", name: "devices" },
  {
    v1: {
      /** What Devices already knows. Never waits on adb, simctl or a device. */
      list: { output: Schema.Array(DeviceSummary) },
    },
  },
);
