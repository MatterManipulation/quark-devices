// The window's way to the hub: a loopback server that answers CORS for Matter's
// app:// page (the hub allows only http(s) origins) and passes only the routes
// that show a device and take the window's own controls. It narrows routes for
// the window's code, which is trusted and holds the hub's token: it doesn't
// hide the hub from that code. serve-sim's shell socket (/exec-ws) stays out.
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { type AddressInfo, connect } from "node:net";
import type { Duplex } from "node:stream";
import { Loopback } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import { AWAY } from "./away.js";
import type { Viewer } from "./away-rate.js";
import type { Edge } from "./edge.js";
import { HubFailed } from "./errors.js";
import { type Answer, stillAnswers } from "./still-answers.js";

const ANDROID = "/vendor/serve-emu";
const IOS = "/vendor/serve-sim";
// Not /api/metrics, /api/stream-settings, /api/stream-mode or /api/apps/icon: the
// screen client always asks for them and nothing here reads them. The hub runs adb
// for each, and for the last copies the whole app off the device, for each app that
// comes to the front.
const READS = [
  new RegExp(`^${ANDROID}/api(/(foreground|accessibility))?$`),
  new RegExp(`^${IOS}/(api(/events)?|appstate)$`),
  new RegExp(`^${IOS}/helper/[^/]+/(stream\\.avcc|stream\\.mjpeg|stream-settings)$`),
];
/** An Android device's stream, which names its device: `?device=<serial>`. */
const ANDROID_STREAM = `${ANDROID}/ws`;
const SOCKETS = [ANDROID_STREAM, `${IOS}/helper/ws`];
const ROTATE = `${ANDROID}/api/orientation`;
/** The actions the window's own controls make: Android's Rotate, and starting
 * a simulator's capture once it has booted. */
const ACTIONS = [ROTATE, `${IOS}/grid/api/start`];
/** The message by which the hub's stream says its screen turned. */
const TURNED = '"video-session"';
/** Starting a capture boots a simulator that's off, so Devices' one owner of
 * starts and stops decides each (`mayCapture`). */
const CAPTURE = `${IOS}/grid/api/start`;
/** What a capture start carries: the simulator's udid. */
const CAPTURE_BODY_MAX = 4096;

/** Whether a request may reach the hub. */
export function allowed(method: string, path: string, upgrade: boolean): boolean {
  if (upgrade) return method === "GET" && SOCKETS.includes(path);
  if (method === "POST") return ACTIONS.includes(path);
  return (method === "GET" || method === "HEAD") && READS.some((route) => route.test(path));
}

/** The token a request carries: a bearer header, the `?token=` an <img> or an
 * EventSource must use, or the hub's WebSocket subprotocol. */
export function tokenOf(headers: IncomingMessage["headers"], url: URL): string | undefined {
  const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? "")?.[1];
  if (bearer) return bearer;
  const query = url.searchParams.get("token");
  if (query) return query;
  return String(headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((each) => each.trim())
    .map((each) => /^serve-(emu|sim)\.token\.(.+)$/.exec(each)?.[2])
    .find((each) => each !== undefined);
}

function cors(origin: string | undefined): Record<string, string> {
  return origin?.startsWith("app://")
    ? { "access-control-allow-origin": origin, vary: "Origin" }
    : { vary: "Origin" };
}

/** A request's target as the hub reads it, and where its viewer is; none for
 * one that isn't a path a URL can hold. */
function parseTarget(
  target = "/",
): { readonly url: URL; readonly path: string; readonly viewer: Viewer } | undefined {
  try {
    const url = new URL(target, "http://127.0.0.1");
    if (!url.pathname.startsWith(`${AWAY}/`)) return { url, path: target, viewer: "here" };
    url.pathname = url.pathname.slice(AWAY.length);
    return { url, path: `${url.pathname}${url.search}`, viewer: "away" };
  } catch {
    return undefined;
  }
}

/** A request's body up to `max` bytes; past that, or on an error, none. */
function readBody(req: IncomingMessage, max: number) {
  return Effect.callback<Buffer | undefined>((resume) => {
    const resolve = (body: Buffer | undefined) => resume(Effect.succeed(body));
    if (req.destroyed) return resolve(undefined);
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        resolve(undefined);
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", () => resolve(undefined));
  });
}

/** The simulator a capture start names. */
export function udidOf(body: Buffer | undefined): string | undefined {
  try {
    const { udid } = JSON.parse(body?.toString("utf8") ?? "") as { udid?: unknown };
    return typeof udid === "string" && udid.length > 0 ? udid : undefined;
  } catch {
    return undefined;
  }
}

export interface ProxyOptions<E = never> {
  hubPort: number;
  token: string;
  /** A request it refused, told once each. */
  refused(what: string): void;
  /** Whether a simulator's capture may start now (it boots one that's off). */
  mayCapture(udid: string): Effect.Effect<boolean>;
  /** A simulator's stream ended, or a capture request finished. */
  simulatorChanged(udid: string): Effect.Effect<void>;
  /** A request or stream about an Android device starts: answers once it may
   * reach the hub, with how to say it's over. Each one starts the hub's capture.
   * A video stream says where its `viewer` is. */
  androidDevice(serial: string, viewer?: Viewer): Effect.Effect<() => void, E>;
  /** What an Android device shows, its app in front and rotation, in one adb
   * command; nothing where it can't tell. */
  look(serial: string): Effect.Effect<string | undefined>;
}

export interface HubProxy {
  url: string;
  close(): void;
}

/** Serves the hub at `hubPort` to the window, on a loopback port of its own.
 * The window holds the hub's token: it's trusted code, and the hub listens on
 * loopback only; this server adds CORS and narrows the routes. */
export const startProxy = Effect.fn(function* <E>(options: ProxyOptions<E>, edge: Edge) {
  const { hubPort, token, refused, mayCapture } = options;
  // The screen client polls routes Devices doesn't pass every few seconds: each is told once.
  const told = new Set<string>();
  const refuse = (what: string) => {
    if (told.has(what) || told.size >= 100) return;
    told.add(what);
    refused(what);
  };
  const still = stillAnswers(options.look);
  const sockets = new Set<Duplex>();
  const hold = (socket: Duplex) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  const server = createServer((req, res) => {
    const asked = parseTarget(req.url);
    const origin = req.headers.origin;
    if (!asked) {
      res.writeHead(400, cors(origin));
      res.end();
      return;
    }
    const { url, path } = asked;
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...cors(origin),
        "access-control-allow-methods": "GET, HEAD, POST",
        "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-private-network": "true",
        "access-control-max-age": "600",
      });
      res.end();
      return;
    }
    if (tokenOf(req.headers, url) !== token || !allowed(req.method ?? "GET", url.pathname, false)) {
      refuse(`${req.method} ${url.pathname}`);
      res.writeHead(403, cors(origin));
      res.end();
      return;
    }
    // Host stays the window's: serve-sim names its helpers' addresses from it,
    // and the window reaches them only through here. Origin goes: the window's
    // app:// is checked above, and serve-emu refuses its actions from it.
    const headers = { ...req.headers, authorization: `Bearer ${token}` };
    delete headers.origin;
    const changed = (udid: string) => {
      res.once("close", () => {
        edge.tell(options.simulatorChanged(udid));
      });
    };
    const stream = new RegExp(`^${IOS}/helper/([^/]+)/stream\\.(avcc|mjpeg)$`).exec(url.pathname);
    if (stream?.[1]) changed(stream[1]);
    // Every Android request names its device, which it holds as shown until it's
    // over; one that doesn't would start the capture of whichever the hub picks.
    if (url.pathname.startsWith(`${ANDROID}/`)) {
      const device = url.searchParams.get("device");
      if (!device) {
        refuse(`${req.method} ${url.pathname} without a device`);
        res.writeHead(400, cors(origin));
        res.end();
        return;
      }
      let gone = false;
      res.on("close", () => {
        gone = true;
      });
      void edge
        .ask(
          Effect.gen(function* () {
            const over = yield* options.androidDevice(device);
            if (gone) return over();
            res.on("close", over);
            if (url.pathname === ROTATE) still.forget(device);
            const asked = req.method === "GET" ? yield* still.ask(device, url.pathname) : undefined;
            if (gone) return;
            if (asked && "again" in asked) {
              res.writeHead(200, {
                "content-type": asked.again.type,
                "cache-control": "no-store",
                ...cors(origin),
              });
              res.end(asked.again.body);
              return;
            }
            forward(undefined, asked?.keep);
          }),
        )
        .catch(() => {
          if (!res.headersSent) res.writeHead(502, cors(origin));
          res.end();
        });
      return;
    }
    if (url.pathname === CAPTURE) {
      void edge
        .ask(
          Effect.gen(function* () {
            const body = yield* readBody(req, CAPTURE_BODY_MAX);
            const udid = udidOf(body);
            return udid && (yield* mayCapture(udid)) ? body : undefined;
          }),
        )
        .catch(() => undefined)
        .then((body) => {
          if (body) {
            const udid = udidOf(body);
            if (udid) changed(udid);
            return forward(body);
          }
          res.writeHead(409, cors(origin));
          res.end();
        });
      return;
    }
    forward(undefined);
    function forward(body: Buffer | undefined, keep?: (answer: Answer) => void) {
      const upstream = httpRequest(
        {
          host: "127.0.0.1",
          port: hubPort,
          method: req.method,
          path,
          headers: body ? { ...headers, "content-length": String(body.length) } : headers,
        },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, { ...answer.headers, ...cors(origin) });
          if (keep && answer.statusCode === 200) {
            const chunks: Buffer[] = [];
            answer.on("data", (chunk: Buffer) => chunks.push(chunk));
            answer.on("end", () =>
              keep({
                type: answer.headers["content-type"] ?? "application/json",
                body: Buffer.concat(chunks),
              }),
            );
          }
          answer.pipe(res);
        },
      );
      upstream.on("socket", hold);
      upstream.on("error", () => {
        if (!res.headersSent) res.writeHead(502, cors(origin));
        res.end();
      });
      res.on("close", () => upstream.destroy());
      if (body) upstream.end(body);
      else req.pipe(upstream);
    }
  });
  server.on("connection", hold);
  server.on("upgrade", (req, socket, head) => {
    // An upgraded socket is the server's no longer, nor its error handling: a
    // reset, as a reload makes, would end the quark.
    socket.on("error", () => socket.destroy());
    const asked = parseTarget(req.url);
    if (!asked) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const { url, path } = asked;
    if (tokenOf(req.headers, url) !== token || !allowed(req.method ?? "GET", url.pathname, true)) {
      refuse(`upgrade ${url.pathname}`);
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    // A device's stream names it, and holds it as shown until it closes; one that
    // doesn't is a stream of whichever device the hub picks.
    const device =
      url.pathname === ANDROID_STREAM ? (url.searchParams.get("device") ?? "") : undefined;
    if (device === "") {
      refuse(`upgrade ${url.pathname} without a device`);
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    let release = () => {};
    let gone = false;
    // The window has gone once its side ends: the server keeps a socket half open.
    const leave = () => {
      if (gone) return;
      gone = true;
      release();
      // Another viewer's answers are asked for again, which is all it costs.
      if (device) still.forget(device);
    };
    socket.on("end", leave);
    socket.on("close", leave);
    const forward = () => {
      // The same token reaches the hub in the same subprotocol, so the hub's
      // answer names the protocol the window offered and passes through as is.
      const upstream = connect(hubPort, "127.0.0.1", () => {
        const lines = [`${req.method} ${path} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2)
          lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (head.length > 0) upstream.write(head);
        // Heard before the window hears it, wherever the stream's chunks part.
        if (device) {
          let tail = Buffer.alloc(0);
          upstream.on("data", (chunk: Buffer) => {
            const heard = Buffer.concat([tail, chunk]);
            if (heard.includes(TURNED)) still.forget(device);
            tail = heard.subarray(1 - TURNED.length);
            still.carried(device, chunk.length);
          });
        }
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      hold(upstream);
      const end = () => {
        upstream.destroy();
        socket.destroy();
      };
      upstream.on("error", end);
      socket.on("close", end);
    };
    if (!device) {
      try {
        forward();
      } catch {
        socket.destroy();
      }
      return;
    }
    void edge
      .ask(
        Effect.gen(function* () {
          // One for input alone shows nothing.
          const close = yield* options.androidDevice(
            device,
            url.searchParams.get("video") === "0" ? undefined : asked.viewer,
          );
          if (gone) return close();
          release = close;
          forward();
        }),
      )
      .catch(() => socket.destroy());
  });
  yield* Effect.callback<void, HubFailed>((resume) => {
    const failed = (cause: Error) => resume(new HubFailed({ cause }));
    server.once("error", failed);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", failed);
      resume(Effect.void);
    });
    return Effect.sync(() => server.close());
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      server.closeAllConnections();
      server.close();
    },
  } satisfies HubProxy;
});

/** The proxy for as long as the scope it is started in, its port offered to
 * Devices' windows on the person's other computers, which hold its token. */
export const heldProxy = <E>(options: ProxyOptions<E>, edge: Edge) =>
  Effect.acquireRelease(startProxy(options, edge), (proxy) =>
    Effect.sync(() => proxy.close()),
  ).pipe(Effect.tap(({ url }) => Loopback.offer(Number(new URL(url).port))));
