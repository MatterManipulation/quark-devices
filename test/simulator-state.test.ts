import { readFileSync } from "node:fs";
import { createServer, type RequestListener, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { devicesService as Devices } from "../src/service.js";
import { MAC, named, startDevices } from "./harness.js";
import { ended, running } from "./programs.js";

const ID = "EXACT-SIM";
const RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-27-2";
const computer = (hubPort?: number) =>
  Effect.gen(function* () {
    let booted = true;
    const started = yield* startDevices({
      host: MAC,
      start: (each) => {
        if (hubPort && each.args.some((arg) => arg.endsWith(join("/server", "cli.mjs"))))
          return Effect.flatMap(running, (program) =>
            Effect.andThen(
              program.print(`Local: http://localhost:${hubPort}/?token=tok\n`),
              program.command,
            ),
          );
        if (named(each, "xcode-select"))
          return ended({ stdout: "/Applications/Xcode.app/Contents/Developer\n" });
        if (named(each, "xcodebuild")) return ended();
        if (!named(each, "xcrun")) return undefined;
        if (each.args.includes("runtimes"))
          return ended({
            stdout: JSON.stringify({
              runtimes: [
                {
                  identifier: RUNTIME,
                  name: "iOS 27.2",
                  version: "27.2",
                  platform: "iOS",
                  isAvailable: true,
                },
              ],
            }),
          });
        if (each.args.includes("bootstatus")) {
          booted = true;
          return ended();
        }
        if (each.args.includes("devices"))
          return ended({
            stdout: JSON.stringify({
              devices: {
                [RUNTIME]: [
                  {
                    udid: ID,
                    name: "My iPhone",
                    state: booted ? "Booted" : "Shutdown",
                    isAvailable: true,
                    deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18",
                  },
                  {
                    udid: "OTHER-SIM",
                    name: "Other iPhone",
                    state: "Booted",
                    isAvailable: true,
                    deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-18",
                  },
                ],
              },
            }),
          });
        return ended({ code: 149 });
      },
    });
    yield* started.quark.until(Devices.state, (state) =>
      state.devices.some((device) => device.id === ID && device.state === "ready"),
    );
    return {
      ...started,
      shutdown: Effect.sync(() => {
        booted = false;
      }),
    };
  });

const upstream = (receive: RequestListener) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const server = createServer(receive);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      }),
  );

it.effect(
  "capture rechecks the exact simulator and refuses it off despite another booted simulator",
  () =>
    Effect.gen(function* () {
      let requests = 0;
      const hub = yield* upstream((_req, res) => {
        requests++;
        res.end("capture started");
      });
      const { quark, shutdown, started } = yield* computer((hub.address() as AddressInfo).port);
      yield* quark.call(Devices.open);
      const state = yield* quark.until(Devices.state, (state) => state.hub.kind === "ready");
      if (state.hub.kind !== "ready") throw new Error("No hub");
      const base = state.hub.url;
      expect(state.devices.find((device) => device.id === ID)?.state).toBe("ready");
      yield* shutdown;
      const refused = yield* Effect.promise(() =>
        fetch(`${base}/vendor/serve-sim/grid/api/start`, {
          method: "POST",
          headers: { authorization: "Bearer tok" },
          body: JSON.stringify({ udid: ID }),
        }),
      );
      expect(refused.status).toBe(409);
      expect(requests).toBe(0);
      const updated = yield* quark.until(Devices.state, (state) =>
        state.devices.some((device) => device.id === ID && device.state === "off"),
      );
      expect(updated.devices.find((device) => device.id === "OTHER-SIM")?.state).toBe("ready");
      expect(
        (yield* started).filter((each) => each.args.includes("boot") || each.args.includes("-b")),
      ).toEqual([]);
    }),
);

it.effect("a stale simulator read refuses off and updates the roster without a boot", () =>
  Effect.gen(function* () {
    const { quark, shutdown, started } = yield* computer();
    yield* shutdown;
    const failed = yield* Effect.flip(quark.call(Devices.appearance, { id: ID }));
    expect(failed).toMatchObject({ _tag: "DEVICE_STOPPED", message: "My iPhone was stopped." });
    expect(
      (yield* quark.until(Devices.state, (state) =>
        state.devices.some((device) => device.id === ID && device.state === "off"),
      )).devices.find((device) => device.id === ID)?.state,
    ).toBe("off");
    expect(
      (yield* started).filter((each) => each.args.includes("boot") || each.args.includes("-b")),
    ).toEqual([]);
    yield* quark.call(Devices.power, { id: ID, on: true });
    expect(
      (yield* quark.until(Devices.state, (state) =>
        state.devices.some((device) => device.id === ID && device.state === "ready"),
      )).devices.find((device) => device.id === ID)?.state,
    ).toBe("ready");
    expect((yield* started).filter((each) => each.args.includes("bootstatus"))).toMatchObject([
      { args: ["simctl", "bootstatus", ID, "-b"] },
    ]);
  }),
);

it.effect("one declared pace follows an outside simulator shutdown", () =>
  Effect.gen(function* () {
    const { quark, shutdown } = yield* computer();
    yield* shutdown;
    yield* TestClock.adjust("10 seconds");
    expect(
      (yield* quark.read(Devices.state)).devices.find((device) => device.id === ID)?.state,
    ).toBe("off");
  }),
);

it.effect(
  "an outside shutdown ends the shown capture and updates off on that signal; selecting it never boots",
  () =>
    Effect.gen(function* () {
      const stream = yield* Deferred.make<ServerResponse>();
      const hub = yield* upstream((req, res) => {
        if (req.url?.includes("stream.avcc")) {
          res.writeHead(200);
          res.write("frame");
          Deferred.doneUnsafe(stream, Effect.succeed(res));
        } else {
          res.statusCode = 500;
          res.end();
        }
      });
      const { quark, shutdown, started } = yield* computer((hub.address() as AddressInfo).port);
      yield* quark.call(Devices.open);
      const state = yield* quark.until(Devices.state, (state) => state.hub.kind === "ready");
      if (state.hub.kind !== "ready") throw new Error("No hub");
      const base = state.hub.url;
      const headers = { authorization: "Bearer tok" };
      const showing = yield* Effect.forkScoped(
        Effect.promise(() =>
          fetch(`${base}/vendor/serve-sim/helper/${ID}/stream.avcc`, { headers }).then((res) =>
            res.text(),
          ),
        ),
      );
      const response = yield* Deferred.await(stream);
      yield* shutdown;
      response.end();
      yield* Fiber.join(showing);
      yield* quark.until(Devices.state, (state) =>
        state.devices.some((device) => device.id === ID && device.state === "off"),
      );
      const refused = yield* Effect.promise(() =>
        fetch(`${base}/vendor/serve-sim/grid/api/start`, {
          method: "POST",
          headers,
          body: JSON.stringify({ udid: ID }),
        }),
      );
      expect(refused.status).toBe(409);
      expect(
        (yield* started).filter((each) => each.args.includes("boot") || each.args.includes("-b")),
      ).toEqual([]);
    }),
);

it.live("a simulator screenshot keeps its exact target, authorization and PNG bytes", () =>
  Effect.gen(function* () {
    const png = Buffer.from([137, 80, 78, 71, 0, 255, 19, 42]);
    const requests: unknown[] = [];
    const hub = yield* upstream((req, res) => {
      requests.push({ path: req.url, method: req.method, auth: req.headers.authorization });
      res.end(png);
    });
    const { quark } = yield* computer((hub.address() as AddressInfo).port);
    const result = yield* quark.call(Devices.takeScreenshot, { id: ID });
    expect(readFileSync(result.path)).toEqual(png);
    expect(requests).toEqual([
      {
        path: `/vendor/serve-sim/api/screenshot?device=${ID}`,
        method: "POST",
        auth: "Bearer tok",
      },
    ]);
  }),
);

it.live("a screenshot HTTP failure keeps its coded words and refreshes the simulator", () =>
  Effect.gen(function* () {
    const requested = yield* Deferred.make<ServerResponse>();
    const hub = yield* upstream((_req, res) => {
      Deferred.doneUnsafe(requested, Effect.succeed(res));
    });
    const { quark, shutdown } = yield* computer((hub.address() as AddressInfo).port);
    const taking = yield* Effect.forkScoped(
      Effect.flip(quark.call(Devices.takeScreenshot, { id: ID })),
    );
    const response = yield* Deferred.await(requested);
    yield* shutdown;
    response.writeHead(503);
    response.end("unavailable");
    const failure = yield* Fiber.join(taking);
    expect(failure).toMatchObject({
      _tag: "DEVICE_ACTION_FAILED",
      message: "The iOS simulator didn't take a screenshot.",
      said: "Error: HTTP 503",
    });
    const state = yield* quark.until(Devices.state, (state) =>
      state.devices.some((device) => device.id === ID && device.state === "off"),
    );
    expect(state.devices.find((device) => device.id === "OTHER-SIM")?.state).toBe("ready");
  }),
);
