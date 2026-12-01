import { defineViews } from "@matter/sdk/window";
import * as Schema from "effect/Schema";
import { startedInput, startResult } from "../src/started.js";

export const views = defineViews({
  main: {
    title: "Devices",
    oneWindow: true,
    params: Schema.Struct({
      device: Schema.optionalKey(Schema.String),
      connect: Schema.optionalKey(Schema.Literal(true)),
    }),
  },
  device: { title: "Device", gluon: { place: "main", param: "device" } },
  started: {
    title: "Started device",
    // Drawn under the agent's call from its start: the download, the boot,
    // then that the device is ready.
    card: { input: startedInput, result: startResult, running: true },
  },
});
