import { expect, it } from "@effect/vitest";
import { defineService, gluonLines } from "@matter/sdk";
import { defineQuark, Gluons, implement } from "@matter/sdk/backend";
import { startQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { devices } from "../public/devices.js";
import { deviceHolders } from "../src/gluons.js";
import type { Device } from "../src/service.js";

const held = defineService("held", {
  read: {
    tool: { title: "Read a held device", description: "Read the held device identity." },
    input: { id: Schema.String },
    output: Schema.String,
  },
});
const holder = defineQuark({
  services: [held],
  uses: [devices.v1],
  start: Effect.succeed([
    implement(held, {
      read: ({ id }) =>
        Gluons.ref(devices.v1, "device", id).pipe(Effect.map((ref) => gluonLines([ref]))),
    }),
  ]),
});

it.effect("an agent handed a device gets the exact id Devices' tools take", () =>
  Effect.gen(function* () {
    const device: Device = {
      id: "avd:phone",
      name: "Android phone",
      kind: "emulator",
      state: "off",
      startable: true,
      tablet: false,
    };
    const provider = deviceHolders(Effect.succeed({ devices: [device], complete: true }));
    const { items } = yield* provider.find({ query: "Android", limit: 5 });
    const quark = yield* startQuark(holder, {
      gluons: {
        devices: {
          title: "Devices",
          kinds: { device: (id) => (id === device.id ? { title: device.name } : { gone: true }) },
        },
      },
    });
    const id = items[0]?.id;
    expect(id).toBe(device.id);
    const text = yield* quark.agent.call(held.read, { id: id ?? "" });
    expect(text).toContain('"Android phone", a device of quark devices (id "avd:phone")');
  }),
);
