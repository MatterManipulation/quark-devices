// The window's way to the hub: only the routes that show a device and take
// its input, and only with the hub's token.
import { createServer } from "node:http";
import { type AddressInfo, connect, createServer as createTcpServer } from "node:net";
import { it } from "@effect/vitest";
import { Loopback } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { TestClock } from "effect/testing";
import { afterEach, expect, test } from "vitest";
import { makeEdge } from "../src/edge.js";
import { allowed, heldProxy, type ProxyOptions, startProxy, tokenOf } from "../src/proxy.js";

test("reads and stream sockets pass; actions and serve-sim's shell socket don't", () => {
  expect(allowed("GET", "/vendor/serve-emu/api", false)).toBe(true);
  expect(allowed("GET", "/vendor/serve-emu/api/accessibility", false)).toBe(true);
  expect(allowed("GET", "/vendor/serve-sim/helper/ABC-123/stream.avcc", false)).toBe(true);
  expect(allowed("GET", "/vendor/serve-sim/appstate", false)).toBe(true);
  expect(allowed("GET", "/vendor/serve-emu/ws", true)).toBe(true);
  expect(allowed("GET", "/vendor/serve-sim/helper/ws", true)).toBe(true);

  expect(allowed("POST", "/vendor/serve-emu/api/orientation", false)).toBe(true);
  expect(allowed("POST", "/vendor/serve-sim/grid/api/start", false)).toBe(true);
  expect(allowed("POST", "/vendor/serve-sim/grid/api/shutdown", false)).toBe(false);
  expect(allowed("POST", "/vendor/serve-emu/api/apps/grant", false)).toBe(false);
  expect(allowed("GET", "/vendor/serve-sim/exec-ws", true)).toBe(false);
  expect(allowed("GET", "/api/devices/boot", false)).toBe(false);
  expect(allowed("GET", "/vendor/serve-sim/helper/a/b/stream.avcc", false)).toBe(false);
  expect(allowed("GET", "/vendor/serve-emu/ws", false)).toBe(false);
  // What the screen client asks for and nothing here reads: adb runs for each.
  for (const unread of ["metrics", "stream-settings", "stream-mode", "apps/icon"])
    expect(allowed("GET", `/vendor/serve-emu/api/${unread}`, false)).toBe(false);
});

test("the token comes from a bearer header, the query an <img> uses, or the socket's subprotocol", () => {
  const url = (search = "") => new URL(`http://127.0.0.1/x${search}`);
  expect(tokenOf({ authorization: "Bearer abc" }, url())).toBe("abc");
  expect(tokenOf({}, url("?token=def"))).toBe("def");
  expect(tokenOf({ "sec-websocket-protocol": "other, serve-sim.token.ghi" }, url())).toBe("ghi");
  expect(tokenOf({}, url())).toBeUndefined();
});

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function proxyFor<E>(options: ProxyOptions<E>) {
  const scope = await Effect.runPromise(Scope.make());
  closers.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  return Effect.runPromise(
    Scope.provide(
      Effect.gen(function* () {
        const edge = yield* makeEdge;
        return yield* startProxy(options, edge);
      }),
      scope,
    ),
  );
}

let closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.reverse()) await close();
  closers = [];
});

async function fakeHub() {
  const seen: {
    path: string;
    auth: string | undefined;
    host?: string;
    origin?: string;
    body?: string;
  }[] = [];
  const hub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      seen.push({
        path: req.url ?? "",
        auth: req.headers.authorization,
        host: req.headers.host,
        ...(req.headers.origin ? { origin: req.headers.origin } : {}),
        ...(body ? { body } : {}),
      });
      res.end("hub");
    });
  });
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    hub.close();
  });
  return { port: (hub.address() as AddressInfo).port, seen };
}

test("an allowed read reaches the hub with the token and the proxy's own address, and the window's app:// origin may read it", async () => {
  const hub = await fakeHub();
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
  });
  closers.push(proxy.close);
  const answer = await fetch(`${proxy.url}/vendor/serve-emu/api?device=emulator-5560`, {
    headers: { authorization: "Bearer tok", origin: "app://matter" },
  });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("access-control-allow-origin")).toBe("app://matter");
  expect(await answer.text()).toBe("hub");
  // serve-sim names its helpers from Host, which must lead back through the proxy.
  expect(hub.seen).toEqual([
    {
      path: "/vendor/serve-emu/api?device=emulator-5560",
      auth: "Bearer tok",
      host: new URL(proxy.url).host,
    },
  ]);
});

test("a wrong token or a route outside the list never reaches the hub, and each is told once", async () => {
  const hub = await fakeHub();
  const refused: string[] = [];
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: (what) => refused.push(what),
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
  });
  closers.push(proxy.close);
  const wrong = await fetch(`${proxy.url}/vendor/serve-emu/api`, {
    headers: { authorization: "Bearer nope" },
  });
  const action = await fetch(`${proxy.url}/vendor/serve-emu/api/apps/grant`, {
    method: "POST",
    headers: { authorization: "Bearer tok" },
  });
  // The screen client polls: a route refused again is refused quietly.
  const again = await fetch(`${proxy.url}/vendor/serve-emu/api/apps/grant`, {
    method: "POST",
    headers: { authorization: "Bearer tok" },
  });
  expect([wrong.status, action.status, again.status]).toEqual([403, 403, 403]);
  expect(hub.seen).toEqual([]);
  expect(refused).toEqual(["GET /vendor/serve-emu/api", "POST /vendor/serve-emu/api/apps/grant"]);
});

test("carried to a port on another computer, a connection without the token is refused, and one with it passes", async () => {
  const hub = await fakeHub();
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
  });
  closers.push(proxy.close);
  // Matter's forward: its own port, the bytes as they are, no credential of its own.
  const carried = createTcpServer((client) => {
    const there = connect(Number(new URL(proxy.url).port), "127.0.0.1");
    client.on("error", () => there.destroy());
    there.on("error", () => client.destroy());
    client.pipe(there).pipe(client);
  });
  await new Promise<void>((resolve) => carried.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    carried.close();
  });
  const here = `127.0.0.1:${(carried.address() as AddressInfo).port}`;
  const read = `http://${here}/vendor/serve-emu/api?device=R3CN90TEST1`;
  expect((await fetch(read)).status).toBe(403);
  expect((await fetch(read, { headers: { authorization: "Bearer nope" } })).status).toBe(403);
  const stream = (token: string) =>
    new Promise<string>((resolve) => {
      const socket = connect(Number(here.split(":")[1]), "127.0.0.1", () =>
        socket.write(
          `GET /vendor/serve-emu/ws?device=R3CN90TEST1&token=${token} HTTP/1.1\r\nHost: ${here}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
        ),
      );
      let said = "";
      socket.on("data", (data) => {
        said += String(data);
      });
      socket.on("close", () => resolve(said));
    });
  expect(await stream("nope")).toMatch(/^HTTP\/1\.1 403 /);
  expect(hub.seen).toEqual([]);
  expect((await fetch(read, { headers: { authorization: "Bearer tok" } })).status).toBe(200);
  expect(hub.seen.map(({ host }) => host)).toEqual([here]);
});

test("another computer's window is the same routes, said to be away, and its video streams told apart", async () => {
  const hub = await fakeHub();
  const viewers: [string, string | undefined][] = [];
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: (serial, viewer) =>
      Effect.sync(() => {
        viewers.push([serial, viewer]);
        return () => {};
      }),
  });
  closers.push(proxy.close);
  const asked = (path: string, token = "tok") =>
    fetch(`${proxy.url}${path}`, { headers: { authorization: `Bearer ${token}` } });
  expect((await asked("/away/vendor/serve-emu/api?device=S")).status).toBe(200);
  expect(hub.seen.map(({ path }) => path)).toEqual(["/vendor/serve-emu/api?device=S"]);
  expect((await asked("/away/vendor/serve-emu/api?device=S", "nope")).status).toBe(403);
  expect((await asked("/away/vendor/serve-emu/api/apps/grant")).status).toBe(403);
  expect((await asked("/away/away/vendor/serve-emu/api?device=S")).status).toBe(403);
  const stream = (path: string) =>
    new Promise<void>((resolve) => {
      const socket = connect(Number(new URL(proxy.url).port), "127.0.0.1", () =>
        socket.write(
          `GET ${path}&token=tok HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
        ),
      );
      // The hub's stand-in upgrades nothing: what matters is who was told.
      socket.on("data", () => socket.destroy());
      socket.on("close", () => resolve());
      socket.on("error", () => resolve());
    });
  viewers.length = 0;
  await stream("/away/vendor/serve-emu/ws?frame-meta=1&device=S");
  await stream("/vendor/serve-emu/ws?frame-meta=1&device=S");
  // A socket for input alone shows nothing.
  await stream("/away/vendor/serve-emu/ws?video=0&device=S");
  expect(viewers).toEqual([
    ["S", "away"],
    ["S", "here"],
    ["S", undefined],
  ]);
});

test("the proxy's port is offered to Devices' windows for as long as it listens", async () => {
  const hub = await fakeHub();
  const offered = new Set<number>();
  const scope = await Effect.runPromise(Scope.make());
  const proxy = await Effect.runPromise(
    Scope.provide(
      Effect.gen(function* () {
        const edge = yield* makeEdge;
        return yield* heldProxy(
          {
            hubPort: hub.port,
            token: "tok",
            simulatorChanged: () => Effect.void,
            refused: () => {},
            mayCapture: () => Effect.succeed(false),
            look: () => Effect.succeed(undefined),
            androidDevice: () => Effect.succeed(() => {}),
          },
          edge,
        );
      }).pipe(
        Effect.provideService(Loopback, {
          offer: (port) =>
            Effect.acquireRelease(
              Effect.sync(() => void offered.add(port)),
              () => Effect.sync(() => void offered.delete(port)),
            ),
        }),
      ),
      scope,
    ),
  );
  expect([...offered]).toEqual([Number(new URL(proxy.url).port)]);
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect([...offered]).toEqual([]);
  await expect(fetch(`${proxy.url}/`)).rejects.toThrow();
});

test("a request whose target isn't a URL is refused, and the proxy keeps serving", async () => {
  const hub = await fakeHub();
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
  });
  closers.push(proxy.close);
  const said = await new Promise<string>((resolve) => {
    const socket = connect(Number(new URL(proxy.url).port), "127.0.0.1", () =>
      socket.write("GET //[ HTTP/1.1\r\nHost: x\r\n\r\n"),
    );
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk.toString();
      socket.end();
    });
    socket.on("close", () => resolve(text));
  });
  expect(said).toMatch(/^HTTP\/1\.1 400/);
  const after = await fetch(`${proxy.url}/vendor/serve-emu/api?device=emulator-5560`, {
    headers: { authorization: "Bearer tok" },
  });
  expect(after.status).toBe(200);
});

test("a simulator's capture starts only when Devices allows it, and actions reach the hub without the window's origin", async () => {
  const hub = await fakeHub();
  const allowed = new Set(["SIM-READY"]);
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: (udid) => Effect.succeed(allowed.has(udid)),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
  });
  closers.push(proxy.close);
  const start = (udid: string) =>
    fetch(`${proxy.url}/vendor/serve-sim/grid/api/start`, {
      method: "POST",
      headers: {
        authorization: "Bearer tok",
        origin: "app://matter",
        "content-type": "application/json",
      },
      body: JSON.stringify({ udid }),
    });
  expect((await start("SIM-OFF")).status).toBe(409);
  expect((await start("SIM-READY")).status).toBe(200);
  const rotate = await fetch(`${proxy.url}/vendor/serve-emu/api/orientation?device=emulator-5560`, {
    method: "POST",
    headers: { authorization: "Bearer tok", origin: "app://matter" },
    body: "{}",
  });
  expect(rotate.status).toBe(200);
  expect(hub.seen.map(({ path, origin, body }) => ({ path, origin, body }))).toEqual([
    { path: "/vendor/serve-sim/grid/api/start", origin: undefined, body: '{"udid":"SIM-READY"}' },
    {
      path: "/vendor/serve-emu/api/orientation?device=emulator-5560",
      origin: undefined,
      body: "{}",
    },
  ]);
});

test("a refused socket the window resets doesn't stop the proxy", async () => {
  const hub = await fakeHub();
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
  });
  closers.push(proxy.close);
  // serve-sim's client asks for its shell socket on every page load, and a
  // reload resets the refused connection rather than closing it.
  await new Promise<void>((resolve) => {
    const socket = connect(Number(new URL(proxy.url).port), "127.0.0.1", () =>
      socket.write(
        "GET /vendor/serve-sim/exec-ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nAuthorization: Bearer tok\r\n\r\n",
      ),
    );
    socket.once("data", () => {
      socket.resetAndDestroy();
      resolve();
    });
  });
  const after = await fetch(`${proxy.url}/vendor/serve-emu/api?device=emulator-5560`, {
    headers: { authorization: "Bearer tok" },
  });
  expect(after.status).toBe(200);
});

/** Opens a socket to the proxy with `path` and answers what the proxy first says. */
function upgrade(proxy: { url: string }, path: string) {
  const socket = connect(Number(new URL(proxy.url).port), "127.0.0.1", () =>
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nAuthorization: Bearer tok\r\n\r\n`,
    ),
  );
  const said = new Promise<string>((resolve) =>
    socket.once("data", (data) => resolve(String(data))),
  );
  return { socket, said };
}

test("an Android stream reaches the hub only once Devices lets it, and says when it closes; one without its device is refused", async () => {
  const opened = deferred();
  const closed = deferred();
  const reached: string[] = [];
  const hub = createServer();
  hub.on("upgrade", (req, socket) => {
    reached.push(req.url ?? "");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    hub.close();
  });
  let letIn: () => void = () => {};
  const events: string[] = [];
  const proxy = await proxyFor({
    hubPort: (hub.address() as AddressInfo).port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: (serial) =>
      Effect.callback<() => void>((resume) => {
        events.push(`open ${serial}`);
        opened.resolve();
        letIn = () =>
          resume(
            Effect.succeed(() => {
              events.push(`closed ${serial}`);
              closed.resolve();
            }),
          );
      }),
  });
  closers.push(proxy.close);
  const stream = upgrade(proxy, "/vendor/serve-emu/ws?device=R5CW1");
  await opened.promise;
  expect(events).toEqual(["open R5CW1"]);
  expect(reached).toEqual([]);
  letIn();
  expect(await stream.said).toContain("101");
  expect(reached).toEqual(["/vendor/serve-emu/ws?device=R5CW1"]);
  stream.socket.destroy();
  await closed.promise;
  expect(events).toEqual(["open R5CW1", "closed R5CW1"]);
  for (const path of ["/vendor/serve-emu/ws", "/vendor/serve-emu/ws?device="]) {
    const nameless = upgrade(proxy, path);
    expect(await nameless.said).toContain("400");
    nameless.socket.destroy();
  }
  expect(reached).toHaveLength(1);
});

test("an Android read holds its device until it's answered, and one that names no device is refused", async () => {
  const opened = deferred();
  const closed = deferred();
  const hub = await fakeHub();
  const events: string[] = [];
  let letIn: () => void = () => {};
  const proxy = await proxyFor({
    hubPort: hub.port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: (serial) =>
      Effect.callback<() => void>((resume) => {
        events.push(`use ${serial}`);
        opened.resolve();
        letIn = () =>
          resume(
            Effect.succeed(() => {
              events.push(`over ${serial}`);
              closed.resolve();
            }),
          );
      }),
  });
  closers.push(proxy.close);
  const asking = fetch(`${proxy.url}/vendor/serve-emu/api/foreground?device=R5CW1`, {
    headers: { authorization: "Bearer tok" },
  });
  await opened.promise;
  expect(events).toEqual(["use R5CW1"]);
  expect(hub.seen).toEqual([]);
  letIn();
  expect((await asking).status).toBe(200);
  await closed.promise;
  expect(events).toEqual(["use R5CW1", "over R5CW1"]);
  const nameless = await fetch(`${proxy.url}/vendor/serve-emu/api`, {
    headers: { authorization: "Bearer tok" },
  });
  expect(nameless.status).toBe(400);
  expect(hub.seen).toHaveLength(1);
});

test("closing the proxy ends an active upgraded socket and releases its capture", async () => {
  const hub = createServer();
  hub.on("upgrade", (_req, socket) => {
    socket.on("error", () => {});
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    hub.close();
  });
  const released = deferred();
  const proxy = await proxyFor({
    hubPort: (hub.address() as AddressInfo).port,
    token: "tok",
    simulatorChanged: () => Effect.void,
    refused: () => {},
    mayCapture: () => Effect.succeed(false),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => released.resolve()),
  });
  closers.push(proxy.close);
  const stream = upgrade(proxy, "/vendor/serve-emu/ws?device=test-phone");
  expect(await stream.said).toContain("101");
  const ended = new Promise<void>((resolve) => stream.socket.once("close", () => resolve()));
  proxy.close();
  await released.promise;
  await ended;
  expect(
    await fetch(proxy.url).then(
      () => true,
      () => false,
    ),
  ).toBe(false);
});

test("an iOS stream ending and a failed capture each report their exact simulator", async () => {
  const hub = createServer((req, res) => {
    if (req.url?.endsWith("/start")) res.statusCode = 500;
    res.end("ended");
  });
  await new Promise<void>((resolve) => hub.listen(0, "127.0.0.1", resolve));
  closers.push(() => {
    hub.close();
  });
  const changed: string[] = [];
  const first = deferred();
  const second = deferred();
  const proxy = await proxyFor({
    hubPort: (hub.address() as AddressInfo).port,
    token: "tok",
    refused: () => {},
    mayCapture: () => Effect.succeed(true),
    look: () => Effect.succeed(undefined),
    androidDevice: () => Effect.succeed(() => {}),
    simulatorChanged: (udid: string) =>
      Effect.sync(() => {
        changed.push(udid);
        (changed.length === 1 ? first : second).resolve();
      }),
  });
  closers.push(proxy.close);
  const headers = { authorization: "Bearer tok" };
  await (
    await fetch(`${proxy.url}/vendor/serve-sim/helper/EXACT-SIM/stream.avcc`, { headers })
  ).text();
  await first.promise;
  expect(changed).toEqual(["EXACT-SIM"]);
  const failed = await fetch(`${proxy.url}/vendor/serve-sim/grid/api/start`, {
    method: "POST",
    headers,
    body: JSON.stringify({ udid: "EXACT-OTHER" }),
  });
  expect(failed.status).toBe(500);
  await failed.text();
  await second.promise;
  expect(changed).toEqual(["EXACT-SIM", "EXACT-OTHER"]);
});

it.effect(
  "a still screen's polls are answered as before until its stream turns or ends, or Rotate is asked",
  () =>
    Effect.gen(function* () {
      const asked: string[] = [];
      const released = deferred();
      let turn: (piece: string) => void = () => {};
      const hub = createServer((req, res) => {
        asked.push(`${req.method} ${req.url?.split("?")[0]?.replace("/vendor/serve-emu", "")}`);
        res.setHeader("content-type", "application/json");
        res.end(
          req.url?.includes("foreground")
            ? '{"ok":true,"app":{"packageName":"com.one","debuggable":false}}'
            : '{"status":"streaming","pose":"portrait","size":{"width":576,"height":1280}}',
        );
      });
      hub.on("upgrade", (_req, socket) => {
        socket.on("error", () => {});
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
        );
        turn = (piece) => socket.write(piece);
      });
      yield* Effect.promise(() => new Promise<void>((done) => hub.listen(0, "127.0.0.1", done)));
      const edge = yield* makeEdge;
      const proxy = yield* startProxy(
        {
          hubPort: (hub.address() as AddressInfo).port,
          token: "tok",
          simulatorChanged: () => Effect.void,
          refused: () => {},
          mayCapture: () => Effect.succeed(false),
          look: () => Effect.succeed("as before"),
          androidDevice: (_serial, viewer) =>
            Effect.succeed(() => {
              if (viewer) released.resolve();
            }),
        },
        edge,
      );
      closers.push(proxy.close, () => {
        hub.close();
      });
      const poll = (path: string, method = "GET") =>
        Effect.promise(async () => {
          const answer = await fetch(`${proxy.url}/vendor/serve-emu/api${path}?device=S20`, {
            method,
            headers: { authorization: "Bearer tok", origin: "app://matter" },
          });
          expect(answer.headers.get("access-control-allow-origin")).toBe("app://matter");
          return answer.json();
        });
      /** Polls until the answers are kept; then the hub is asked for none. */
      const settle = Effect.gen(function* () {
        yield* poll("/foreground");
        yield* poll("");
        yield* TestClock.adjust("4 seconds");
        yield* poll("/foreground");
        yield* poll("");
        asked.length = 0;
        expect((yield* poll("/foreground")).app.packageName).toBe("com.one");
        expect((yield* poll("")).size).toEqual({ width: 576, height: 1280 });
        expect(asked).toEqual([]);
      });
      const stream = upgrade(proxy, "/vendor/serve-emu/ws?device=S20");
      expect(yield* Effect.promise(() => stream.said)).toContain("101");
      yield* settle;

      // The message, parted between two chunks.
      const heard = new Promise<void>((done) => {
        stream.socket.on("data", (piece) => String(piece).includes("ession") && done());
      });
      turn('{"type":"video-s');
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 20)));
      turn('ession","size":{}}');
      yield* Effect.promise(() => heard);
      yield* poll("");
      expect(asked).toEqual(["GET /api"]);

      yield* settle;
      yield* poll("/orientation", "POST");
      yield* poll("");
      expect(asked).toEqual(["POST /api/orientation", "GET /api"]);

      // Its stream ends, as when it's unplugged: it may come back turned.
      yield* settle;
      stream.socket.destroy();
      yield* Effect.promise(() => released.promise);
      yield* poll("");
      expect(asked).toEqual(["GET /api"]);
    }),
);
