// The built package in Matter's real host, on this computer, with no Android
// tools downloaded: what Matter enforces, and what starts and stops for real.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { vi } from "vitest";
import { devicesService as Devices } from "../src/service.js";
import { currentHost, offered } from "../src/toolchain/host.js";
import { LINUX, startDevices } from "./harness.js";
import { storedJson } from "./stored.js";

const offer = offered(currentHost());
const runsSomething = offer.tools !== undefined || offer.systemAdb || offer.simulator;
// The first test to build and install Devices takes about four minutes on a
// busy Windows laptop, whose antivirus scans each of the package's 1,700 files.
if (process.platform === "win32") vi.setConfig({ testTimeout: 600_000 });

// No test starts a real adb server: where Devices would take the system's adb
// from PATH, the run finds none there.
let noAdb = "";
beforeEach(() => {
  if (!offer.systemAdb) return;
  noAdb = mkdtempSync(join(tmpdir(), "devices-no-adb-"));
  vi.stubEnv("PATH", noAdb);
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (noAdb) rmSync(noAdb, { recursive: true, force: true });
});

it.effect(
  "agents list devices freely and act only once the person allows it; the window is the person's own",
  () =>
    Effect.gen(function* () {
      const kept = {
        licenses: [{ id: "android-sdk-license", sha256: "a".repeat(64) }],
        installed: { "platform-tools": "b".repeat(40) },
      };
      const quark = yield* runQuark({
        folder: join(import.meta.dirname, ".."),
        data: { "toolchain.json": storedJson(kept) },
      });
      expect(yield* quark.read(Devices.toolchain)).toEqual(kept);
      expect((yield* quark.tools).map((tool) => tool.name).sort()).toEqual([
        "matter_devices_copy",
        "matter_devices_list",
        "matter_devices_logs",
        "matter_devices_page",
        "matter_devices_resize",
        "matter_devices_screenshot",
        "matter_devices_start",
        "matter_devices_stop",
        "matter_devices_use",
      ]);

      const listed = yield* quark.agent.call(Devices.list);
      if (runsSomething) expect(listed).toContain("“Use your devices” is off");
      else
        expect(listed).toBe(
          "Devices can't run on this computer. Google makes no Android tools for its kind of processor, and iOS simulators need a Mac.",
        );
      if (offer.emulator) expect(listed).toContain("emulator avd:phone Android phone: off");
      const refused = <A, E extends { readonly _tag: string }>(act: Effect.Effect<A, E>) =>
        Effect.map(Effect.flip(act), (error) => error._tag);
      expect(yield* refused(quark.agent.call(Devices.start, { id: "missing" }))).toBe(
        "PERMISSION_OFF",
      );
      expect(
        yield* refused(quark.agent.call(Devices.use, { id: "missing", args: ["snapshot", "-i"] })),
      ).toBe("PERMISSION_OFF");
      expect(
        yield* refused(quark.agent.call(Devices.copy, { id: "missing", path: "/tmp/a.txt" })),
      ).toBe("PERMISSION_OFF");
      expect(yield* refused(quark.agent.call(Devices.stop, { id: "missing" }))).toBe(
        "PERMISSION_OFF",
      );
      expect(yield* refused(quark.agent.call(Devices.logs, { id: "missing" }))).toBe(
        "PERMISSION_OFF",
      );
      expect(
        yield* refused(quark.agent.call(Devices.page, { id: "missing", app: "com.example.app" })),
      ).toBe("PERMISSION_OFF");
      expect(yield* refused(quark.agent.call(Devices.screenshot, { id: "missing" }))).toBe(
        "PERMISSION_OFF",
      );
      // What the person does in the window needs no allowed action.
      expect(
        (yield* Effect.flip(quark.call(Devices.power, { id: "missing", on: true })))._tag,
      ).toBe("DEVICE_NOT_FOUND");
      if (offer.systemAdb || (offer.tools && !offer.simulator)) {
        // With no adb on PATH, Install adb holds Devices; where Google makes the
        // tools and none are downloaded, Get Android tools does: the person
        // can't allow its actions yet.
        const label = offer.systemAdb ? "Install adb" : "Get Android tools";
        expect((yield* Effect.flip(quark.permit("use", true))).message).toBe(
          `Devices needs setting up first: ${label}`,
        );
        expect(quark.setup).toEqual([{ page: "setup", label }]);
        if (offer.systemAdb)
          expect((yield* Effect.flip(quark.call(Devices.act, { action: "get-tools" })))._tag).toBe(
            "NOT_ON_THIS_COMPUTER",
          );
        return;
      }
      // A computer that runs none of it has nothing to set up, so nothing holds the action.
      yield* quark.permit("use", true);
      expect(yield* quark.agent.call(Devices.list)).not.toContain("“Use your devices” is off");
      expect(
        (yield* Effect.flip(
          quark.agent.call(Devices.use, { id: "missing", args: ["snapshot", "-i"] }),
        ))._tag,
      ).toBe("DEVICE_NOT_FOUND");
      if (!runsSomething) {
        expect(quark.setup).toEqual([]);
        expect((yield* quark.read(Devices.state)).guidance.kind).toBe("unsupported");
        expect((yield* Effect.flip(quark.call(Devices.act, { action: "get-tools" })))._tag).toBe(
          "NOT_ON_THIS_COMPUTER",
        );
      }
    }),
);

it.effect("the device view starts for real, and is gone once Devices restarts", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: join(import.meta.dirname, "..") });
    expect((yield* quark.read(Devices.state)).hub.kind).toBe("off");
    yield* quark.call(Devices.open);
    const { hub } = yield* quark.until(Devices.state, (state) => state.hub.kind === "ready");
    const url = hub.kind === "ready" ? hub.url : "";
    const reachable = Effect.promise(() =>
      fetch(url).then(
        () => true,
        () => false,
      ),
    );
    expect(yield* reachable).toBe(true);
    yield* quark.restart;
    expect(yield* reachable).toBe(false);
    expect((yield* quark.read(Devices.state)).hub.kind).toBe("off");
  }),
);

it.effect(
  "window and agent resize a listed device, keep its size through restart, and Fit forgets it",
  () =>
    Effect.gen(function* () {
      const { quark } = yield* startDevices({ host: LINUX, start: () => undefined });
      const id = "avd:phone";
      yield* quark.until(Devices.state, (state) =>
        state.devices.some((device) => device.id === id),
      );
      expect(yield* quark.call(Devices.resize, { id, size: 600 })).toBe(
        "Resized Android phone to 600 pixels on its long side.",
      );
      yield* quark.restart;
      expect(yield* quark.read(Devices.sizes)).toEqual({ [id]: 600 });
      expect(yield* quark.agent.call(Devices.resize, { id, size: null })).toBe(
        "Fit Android phone to the window.",
      );
      expect(yield* quark.read(Devices.sizes)).toEqual({});
      expect(
        (yield* Effect.flip(quark.agent.call(Devices.resize, { id: "gone", size: 600 })))._tag,
      ).toBe("DEVICE_NOT_FOUND");
      expect(yield* quark.read(Devices.sizes)).toEqual({});
    }),
);

it.effect.each([
  {
    file: "toolchain.json",
    text: storedJson({ licenses: [], installed: {} }, 2),
    newer: { saved: 2, reads: 1 },
  },
  { file: "toolchain.json", text: storedJson({ format: 0 }) },
  { file: "toolchain.json", text: storedJson({ format: 2 }) },
  { file: "sizes.json", text: storedJson({ device: "large" }) },
])("refuses incompatible $file and preserves its data", ({ file, text, newer }) =>
  Effect.gen(function* () {
    const { quark } = yield* startDevices({ discover: false, start: () => undefined });
    yield* quark.stop;
    const path = join(quark.dataDir, file);
    const before = Buffer.from(text);
    writeFileSync(path, before);
    const failure = Cause.squash(yield* Effect.flip(Effect.sandbox(quark.restart)));
    expect(failure).toMatchObject({
      _tag: "STATE_UNREADABLE",
      file,
      ...(newer === undefined ? {} : { newer }),
    });
    expect(readFileSync(path)).toEqual(before);
  }),
);
