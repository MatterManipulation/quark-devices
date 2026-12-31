// An Android app's visible web page, read by an agent: what it is told, what it
// is refused, and how a page that misbehaves ends. The traffic is a WebView's,
// recorded on a phone from a test page that holds secrets in its addresses.
import { readFileSync } from "node:fs";
import { duplexPair } from "node:stream";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { AppSocketRefused, asked } from "../src/android/app-socket.js";
import { ADB_PROTOCOL } from "../src/android/link.js";
import { processesOf, socketsOf } from "../src/page.js";
import { devicesService as Devices } from "../src/service.js";
import { type DevtoolsWorld, devtoolsServer } from "./devtools-server.js";
import { agentDevice, frame, LINUX, MAC, named, startDevices } from "./harness.js";
import { ended, type Running, running } from "./programs.js";

const PHONE = "R3CN90TEST1";
const APP = "dev.matter.pagetest";
const recorded = JSON.parse(
  readFileSync(new URL("./fixtures/page-traffic.json", import.meta.url), "utf8"),
) as {
  version: unknown;
  list: Record<string, unknown>[];
  messages: { id?: number; result?: unknown; method?: string }[];
};

/** The recorded page: each question's events, then its answer; what came after
 * the last one before it, so nothing is waited for. */
const replay = (): Pick<DevtoolsWorld, "version" | "list" | "answer"> => ({
  version: recorded.version,
  list: recorded.list,
  answer: ({ id }, send) => {
    const at = (wanted: number) => recorded.messages.findIndex((each) => each.id === wanted);
    const events = recorded.messages.slice(at(id - 1) + 1, at(id));
    const rest = at(id + 1) === -1 ? recorded.messages.slice(at(id) + 1) : [];
    for (const message of [...events, ...rest]) send(message);
    send({ id, result: recorded.messages[at(id)]?.result });
  },
});

const PS = `  PID   UID NAME\n    1     0 init\n 7683 10379 ${APP}\n 7700 10500 com.example.other\n`;
const UNIX = `Num RefCount\n0000: 00000002 @webview_devtools_remote_7683\n0000: 00000002 @webview_devtools_remote_7700\n0000: 00000002 @chrome_devtools_remote\n`;
const PM = `package:${APP} uid:10379\npackage:${APP}.other uid:10400\n`;

const phone = (
  devtools: ReturnType<typeof devtoolsServer>,
  said: { ps?: string; unix?: string; pm?: string } = {},
) =>
  Effect.gen(function* () {
    const trackers = yield* Queue.unbounded<Running>();
    const commands = yield* Queue.unbounded<Running>();
    const stand = agentDevice(commands);
    const started = yield* startDevices(
      {
        host: LINUX,
        installed: ["tools"],
        protocol: ADB_PROTOCOL,
        socket: devtools.socket,
        start: (each) => {
          if (!named(each, "adb")) return stand(each);
          if (each.args.includes("track-devices"))
            return Effect.flatMap(running, (program) =>
              Effect.andThen(Queue.offer(trackers, program), program.command),
            );
          const shell = each.args.at(-1) ?? "";
          if (shell.startsWith("pm list")) return ended({ stdout: said.pm ?? PM });
          if (shell.startsWith("ps ")) return ended({ stdout: said.ps ?? PS });
          if (shell.startsWith("cat ")) return ended({ stdout: said.unix ?? UNIX });
          return ended();
        },
      },
      { permissions: { use: true } },
    );
    yield* (yield* Queue.take(trackers)).print(frame(`${PHONE}\tdevice model:Galaxy_S20`));
    yield* started.quark.until(Devices.state, (state) => state.devices.some((d) => d.id === PHONE));
    return { ...started, commands };
  });

const read = (quark: Effect.Success<ReturnType<typeof phone>>["quark"], seconds = 0, app = APP) =>
  quark.agent.call(Devices.page, { id: PHONE, app, seconds });
const refusal = (
  devtools: ReturnType<typeof devtoolsServer>,
  said: Parameters<typeof phone>[1] = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { quark } = yield* phone(devtools, said);
      return (yield* Effect.flip(read(quark)))._tag;
    }),
  );

it.effect("says what the visible page shows a developer, with no secret of its addresses", () =>
  Effect.gen(function* () {
    const devtools = devtoolsServer(replay());
    const { quark, started } = yield* phone(devtools);
    const told = yield* read(quark);
    const lines = told.split("\n");
    expect(lines[0]).toBe(
      `${APP} shows “Page test https://a.example.test/x” at https://app.example.test/home`,
    );
    expect(lines).toContain(
      "Load, from its start: first paint 207 ms, DOM ready 88 ms, load 89 ms",
    );
    expect(lines).toContain("GET https://app.example.test/poll 200 50 B 70 ms fetch");
    expect(lines).toContain("https://app.example.test/a.css stylesheet");
    expect(lines).toContain("error Error: boom (https://app.example.test/home:1)");
    expect(lines).toContain(
      "log hello [object Object] 1,2 see https://api.example.test/v1 and /rel and http://192.168.1.5/ok?shown=1 (https://app.example.test/home:1)",
    );
    expect(told).toContain("Failed to load resource: the server responded with a status of 404");
    expect(told).not.toMatch(/SECRET|session=|user-agent|Mozilla/i);
    // Only what listens: nothing is run, changed, or read of its storage.
    expect(devtools.questions.map(({ method }) => method)).toEqual([
      "Console.enable",
      "Log.enable",
      "Page.setLifecycleEventsEnabled",
      "Performance.enable",
      "Performance.getMetrics",
      "Page.getResourceTree",
      "Network.enable",
    ]);
    // The app's own socket alone, each stream gone with the call, and no forward.
    expect(new Set(devtools.opened.map(({ name }) => name))).toEqual(
      new Set([`${PHONE} webview_devtools_remote_7683`]),
    );
    expect(devtools.opened.every(({ stream }) => stream.destroyed)).toBe(true);
    expect((yield* started).some(({ args }) => args.includes("forward"))).toBe(false);
    expect((yield* quark.read(Devices.state)).drivers[PHONE]).toBe("agents");
  }),
);

it.effect("watches for the seconds asked, then answers what came in them", () =>
  Effect.gen(function* () {
    let late: (() => void) | undefined;
    const devtools = devtoolsServer({
      version: recorded.version,
      list: recorded.list,
      answer: ({ id, method }, send) => {
        send({ id, result: {} });
        if (method !== "Network.enable") return;
        send({
          method: "Network.requestWillBeSent",
          params: {
            requestId: "1",
            timestamp: 1,
            type: "Fetch",
            request: { method: "POST", url: "https://a.test/one?k=SECRET" },
          },
        });
        send({
          method: "Network.requestWillBeSent",
          params: {
            requestId: "1",
            timestamp: 1.5,
            type: "Fetch",
            redirectResponse: { status: 302 },
            request: { method: "GET", url: "https://a.test/two" },
          },
        });
        send({
          method: "Network.loadingFailed",
          params: { requestId: "1", timestamp: 2, errorText: "net::ERR_FAILED" },
        });
        send({
          method: "Network.requestWillBeSent",
          params: {
            requestId: "2",
            timestamp: 3,
            type: "Image",
            request: { method: "GET", url: "data:image/png;base64,SECRET" },
          },
        });
        late?.();
      },
    });
    const { quark } = yield* phone(devtools);
    const listening = new Promise<void>((resolve) => {
      late = resolve;
    });
    const reading = yield* Effect.forkScoped(read(quark, 3));
    yield* Effect.promise(() => listening);
    yield* Effect.promise(
      () => new Promise((resolve) => setImmediate(() => setImmediate(resolve))),
    );
    yield* TestClock.adjust("2 seconds");
    expect(reading.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    const lines = (yield* Fiber.join(reading)).split("\n");
    expect(lines).toContain("Requests in the 3 s watched (3):");
    expect(lines).toContain("POST https://a.test/one 302 0 B 500 ms fetch");
    expect(lines).toContain("GET https://a.test/two net::ERR_FAILED 0 B 500 ms fetch");
    expect(lines).toContain("GET data:… no answer yet 0 B image");
  }),
);

/** A page that says nothing until the test sends its events, and whether it's watched. */
const quietPage = (more: Partial<DevtoolsWorld> = {}) => {
  let send: (message: unknown) => void = () => {};
  const devtools = devtoolsServer({
    version: recorded.version,
    list: recorded.list,
    answer: ({ id, method }, say) => {
      say({ id, result: {} });
      if (method === "Network.enable") send = say;
    },
    ...more,
  });
  const event = (method: string, params: unknown) => send({ method, params });
  const watched = () => devtools.questions.some(({ method }) => method === "Network.enable");
  return { devtools, event, watched };
};
/** Time for what a socket holds to be read. */
const flushed = Effect.promise(
  () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve))),
);
const pressing = { id: PHONE, app: APP, args: ["press", "@e8", "--settle"] };

it.effect("a command given with it runs once the page is watched, and ends the watch early", () =>
  Effect.gen(function* () {
    const { devtools, event, watched } = quietPage();
    const { quark, commands, started } = yield* phone(devtools);
    const reading = yield* Effect.forkScoped(
      quark.agent.call(Devices.page, { ...pressing, seconds: 10 }),
    );
    const press = yield* Queue.take(commands);
    expect(watched()).toBe(true);
    event("Network.requestWillBeSent", {
      requestId: "1",
      timestamp: 1,
      type: "Fetch",
      request: { method: "GET", url: "http://localhost:47420/api/rates" },
    });
    yield* press.print("Tapped @e8\n");
    yield* press.exit(0);
    yield* flushed;
    // Not while the request waits for its answer.
    for (let at = 0; at < 4; at += 1) yield* Effect.andThen(TestClock.adjust("1 second"), flushed);
    expect(reading.pollUnsafe()).toBeUndefined();
    event("Network.responseReceived", {
      requestId: "1",
      timestamp: 1.25,
      response: { status: 404 },
    });
    yield* flushed;
    for (let at = 0; at < 2; at += 1) yield* Effect.andThen(TestClock.adjust("1 second"), flushed);
    const lines = (yield* Fiber.join(reading)).split("\n");
    expect(lines[0]).toBe("Tapped @e8");
    expect(lines[1]).toContain(`${APP} shows`);
    expect(lines).toContain("Requests in the 6 s watched (1):");
    expect(lines).toContain("GET http://localhost:47420/api/rates 404 0 B 250 ms fetch");
    const ran = (yield* started).filter(({ args }) => args[0]?.endsWith("agent-device.mjs"));
    expect(ran).toHaveLength(1);
    expect(ran[0]?.args).toEqual(expect.arrayContaining(["press", "@e8", "--serial", PHONE]));
  }),
);

it.effect("what the command said is answered whatever becomes of it or the page", () =>
  Effect.gen(function* () {
    // Each closes the page's socket as it runs, as an app does whose page goes.
    const closing = Effect.fn(function* (
      left: { list?: unknown; ps?: string },
      seconds: number,
      code = 0,
    ) {
      let gone = false;
      const { devtools } = quietPage({
        http: (request, response) => {
          if (!gone || !left.list || request.url !== "/json/list") return false;
          return !!response.end(JSON.stringify(left.list));
        },
      });
      const { quark, commands } = yield* phone(devtools, {
        get ps() {
          return (gone && left.ps) || PS;
        },
      });
      const reading = yield* Effect.forkScoped(
        quark.agent.call(Devices.page, { ...pressing, seconds }),
      );
      const command = yield* Queue.take(commands);
      gone = true;
      for (const { stream } of devtools.opened) stream.destroy();
      yield* flushed;
      yield* command.print("What it said.\n");
      yield* command.exit(code);
      return yield* Fiber.join(reading);
    });
    for (const seconds of [0, 3]) {
      expect(yield* closing({ ps: "  PID   UID NAME\n" }, seconds)).toBe(
        `What it said.\n${APP} isn't running.`,
      );
      // One that failed did something all the same.
      expect(yield* closing({ list: [] }, seconds, 1)).toBe(
        `What it said.\n${APP} shows no web page on the screen.`,
      );
    }
    // Its page is still there, or another came: it isn't said to show none.
    expect(yield* closing({}, 3)).toBe("What it said.\nThe app's web page couldn't be read.");
    const moved = [{ ...recorded.list[0], id: "OTHER" }];
    expect(yield* closing({ list: moved }, 3)).toBe(
      "What it said.\nThe app's web page couldn't be read.",
    );
    // With no command, nothing explains a page that went away.
    const alone = quietPage();
    let running = true;
    const { quark } = yield* phone(alone.devtools, {
      get ps() {
        return running ? PS : "";
      },
    });
    const reading = yield* Effect.forkScoped(Effect.flip(read(quark, 3)));
    while (!alone.watched()) yield* flushed;
    yield* flushed;
    running = false;
    for (const { stream } of alone.devtools.opened) stream.destroy();
    expect((yield* Fiber.join(reading))._tag).toBe("PAGE_UNREADABLE");
    // Refused as it is alone, and none runs where there is no page to watch.
    const other = yield* phone(quietPage().devtools);
    expect(
      yield* Effect.flip(other.quark.agent.call(Devices.page, { ...pressing, args: ["shutdown"] })),
    ).toMatchObject({ _tag: "COMMAND_REFUSED" });
    const none = yield* phone(listing([]));
    expect(yield* Effect.flip(none.quark.agent.call(Devices.page, pressing))).toMatchObject({
      _tag: "PAGE_NOT_VISIBLE",
    });
    expect(yield* Queue.size(none.commands)).toBe(0);
  }),
);

it.effect("an app is read only by its own name, user and socket", () =>
  Effect.gen(function* () {
    // A process may take any name: the app's user tells its own.
    const other = ` 7683 10999 ${APP}\n 7701 10379 ${APP}:web\n 7702 10379 ${APP}.other\n`;
    expect(processesOf(other, APP, "10379")).toEqual(["7701"]);
    expect(
      socketsOf("x @webview_devtools_remote_77010\n@chrome_devtools_remote", ["7701"]),
    ).toEqual([]);
    const devtools = devtoolsServer(replay());
    expect(yield* refusal(devtools, { pm: "" })).toBe("APP_NOT_FOUND");
    expect(yield* refusal(devtools, { ps: ` 7683 10999 ${APP}\n` })).toBe("APP_NOT_RUNNING");
    expect(
      yield* refusal(devtools, {
        unix: "@webview_devtools_remote_7700\n@chrome_devtools_remote\n",
      }),
    ).toBe("PAGE_NOT_DEBUGGABLE");
    // Nothing of another app's was opened for any of them.
    expect(devtools.opened).toEqual([]);
    const { quark } = yield* phone(devtools);
    for (const app of ["com.a; reboot", "com.a' ", "--serial", "com", "a.b\nc", "com.a -s other"])
      expect(Exit.isFailure(yield* Effect.exit(read(quark, 0, app))), app).toBe(true);
    expect(
      yield* refusal(devtoolsServer({ ...replay(), version: { "Android-Package": "com.other" } })),
    ).toBe("PAGE_UNREADABLE");
  }),
);

const listing = (pages: readonly Record<string, unknown>[]) =>
  devtoolsServer({ ...replay(), list: pages });
it.effect("only one visible page is read", () =>
  Effect.gen(function* () {
    const page = recorded.list[0] ?? {};
    const hidden = { ...page, id: "B", description: '{"visible":false}' };
    expect(yield* refusal(listing([hidden]))).toBe("PAGE_NOT_VISIBLE");
    expect(yield* refusal(listing([page, { ...page, id: "C" }]))).toBe("PAGES_VISIBLE");
    // As an S20's WebView lists pages that are nowhere on its screen: one of no
    // size, one never attached and one that loaded nothing each say "visible".
    const nowhere = [
      '{"attached":true,"empty":true,"never_attached":false,"screenX":0,"screenY":246,"visible":true}',
      '{"attached":false,"empty":true,"never_attached":true,"screenX":0,"screenY":0,"visible":true}',
      '{"attached":false,"empty":false,"never_attached":false,"visible":true}',
      '{"attached":true,"empty":false,"height":2010,"never_attached":false,"screenX":0,"screenY":246,"visible":false,"width":1080}',
    ].map((description, at) => ({
      ...page,
      id: `N${at}`,
      url: at === 1 ? "" : page.url,
      description,
    }));
    for (const each of nowhere) expect(yield* refusal(listing([each]))).toBe("PAGE_NOT_VISIBLE");
    const among = yield* phone(
      listing([...nowhere, page, { type: "worker", id: "W", url: "", description: "" }]),
    );
    expect(yield* read(among.quark)).toContain("Page test");
    // What isn't a page is passed by; a page that can't be read whole isn't.
    expect(yield* refusal(listing([{ ...page, type: "worker", id: 7 }]))).toBe("PAGE_NOT_VISIBLE");
    for (const odd of [
      { ...page, description: "" },
      { ...page, description: "{" },
      { ...page, type: 7 },
      null,
      // An ID is never an address: nor is the one the app offers followed.
      ...["../browser", "A/../../x", "a b", "", 7].map((id) => ({ ...page, id })),
    ])
      expect(yield* refusal(listing([page, odd as Record<string, unknown>]))).toBe(
        "PAGE_UNREADABLE",
      );
    const lead = listing([hidden, { ...page, webSocketDebuggerUrl: "ws://evil.test/x" }]);
    const { quark } = yield* phone(lead);
    yield* read(quark);
    expect(lead.pages).toEqual([`/devtools/page/${page.id}`]);
  }),
);

it.effect("pages that can't all be looked at are refused, and none is picked of them", () =>
  Effect.gen(function* () {
    const page = recorded.list[0] ?? {};
    const worker = { type: "worker" };
    const full = yield* phone(listing([page, ...Array.from({ length: 99 }, () => worker)]));
    expect(yield* read(full.quark)).toContain("Page test");
    expect(yield* refusal(listing([page, ...Array.from({ length: 100 }, () => worker)]))).toBe(
      "PAGE_TOO_MUCH",
    );
    const pids = [7683, 7684, 7685, 7686, 7687];
    const processes = (count: number) => ({
      ps: pids
        .slice(0, count)
        .map((pid, at) => ` ${pid} 10379 ${APP}${at ? `:p${at}` : ""}\n`)
        .join(""),
      unix: pids.map((pid) => `x @webview_devtools_remote_${pid}\n`).join(""),
    });
    const five = devtoolsServer(replay());
    expect(yield* refusal(five, processes(5))).toBe("PAGE_TOO_MUCH");
    expect(five.opened).toEqual([]);
    // Four are each looked at: each shows a page here.
    expect(yield* refusal(devtoolsServer(replay()), processes(4))).toBe("PAGES_VISIBLE");
  }),
);

it.effect("a page that isn't the one still seen after it was watched gives nothing", () =>
  Effect.gen(function* () {
    const page = recorded.list[0] ?? {};
    const hidden = { ...page, description: '{"visible":false}' };
    /** What is listed once it was watched, in place of what was. */
    const after = (then: readonly Record<string, unknown>[], more: Partial<DevtoolsWorld> = {}) => {
      let lists = 0;
      return devtoolsServer({
        ...replay(),
        http: (request, response) => {
          if (request.url !== "/json/list") return false;
          lists += 1;
          return !!response.end(JSON.stringify(lists === 1 ? recorded.list : then));
        },
        ...more,
      });
    };
    expect(yield* refusal(after([hidden]))).toBe("PAGE_NOT_VISIBLE");
    expect(yield* refusal(after([]))).toBe("PAGE_NOT_VISIBLE");
    expect(yield* refusal(after([hidden, { ...page, id: "B" }]))).toBe("PAGE_NOT_VISIBLE");
    expect(yield* refusal(after([page, { ...page, id: "B" }]))).toBe("PAGE_NOT_VISIBLE");
    const same = after([{ ...page, title: "moved on" }]);
    const { quark } = yield* phone(same);
    expect(yield* read(quark)).toContain("Page test");
    // The same page at another address says so; one whose query alone changed is where it was.
    const at = (url: string) => after([{ ...page, url }]);
    const gone = yield* phone(at("https://other.example.test/in?token=SECRET"));
    expect((yield* read(gone.quark)).split("\n").slice(0, 2)).toEqual([
      `${APP} shows “Page test https://a.example.test/x” at https://app.example.test/home`,
      "It went to https://other.example.test/in while watched; its load times are of the page it started on.",
    ]);
    const stayed = yield* phone(at("https://app.example.test/home?session=OTHER"));
    expect(yield* read(stayed.quark)).not.toContain("It went to");
  }),
);

it.effect("load times are the first page's, whatever loads while it is watched", () =>
  Effect.gen(function* () {
    const came = (loaderId: string, name: string, timestamp: number) => ({
      method: "Page.lifecycleEvent",
      params: { frameId: "F", loaderId, name, timestamp },
    });
    const devtools = devtoolsServer({
      version: recorded.version,
      list: recorded.list,
      answer: ({ id, method }, send) => {
        if (method === "Page.setLifecycleEventsEnabled")
          send(came("ONE", "DOMContentLoaded", 10.1));
        if (method === "Network.enable") {
          send(came("TWO", "DOMContentLoaded", 13));
          send(came("TWO", "load", 14));
        }
        const result =
          method === "Performance.getMetrics"
            ? { metrics: [{ name: "NavigationStart", value: 10 }] }
            : method === "Page.getResourceTree"
              ? { frameTree: { frame: { id: "F", loaderId: "ONE" } } }
              : {};
        send({ id, result });
      },
    });
    const { quark } = yield* phone(devtools);
    expect(yield* read(quark)).toContain("Load, from its start: DOM ready 100 ms\n");
  }),
);

it.effect("a page that misbehaves ends in a coded failure", () =>
  Effect.gen(function* () {
    const answering = (answer: DevtoolsWorld["answer"]) =>
      devtoolsServer({
        version: recorded.version,
        list: recorded.list,
        ...(answer ? { answer } : {}),
      });
    const says = (text: string) => ({
      method: "Console.messageAdded",
      params: { message: { level: "log", text } },
    });
    expect(yield* refusal(answering((_, send) => send("not json")))).toBe("PAGE_UNREADABLE");
    // An answer that failed, at any question, is no quiet page.
    for (let at = 1; at <= 7; at += 1)
      expect(
        yield* refusal(
          answering(({ id }, send) =>
            send(id === at ? { id, error: { code: -32601, message: "no" } } : { id, result: {} }),
          ),
        ),
        String(at),
      ).toBe("PAGE_UNREADABLE");
    expect(yield* refusal(answering(({ id }, send) => send({ id })))).toBe("PAGE_UNREADABLE");
    expect(yield* refusal(answering((_, _send, close) => close()))).toBe("PAGE_UNREADABLE");
    expect(yield* refusal(answering((_, send) => send(says("x".repeat(2_100_000)))))).toBe(
      "PAGE_TOO_MUCH",
    );
    expect(
      yield* refusal(
        answering((_, send) => {
          for (let i = 0; i < 100; i += 1) send(says("x".repeat(100_000)));
        }),
      ),
    ).toBe("PAGE_TOO_MUCH");
    const http = (answer: DevtoolsWorld["http"]) =>
      devtoolsServer({ ...replay(), ...(answer ? { http: answer } : {}) });
    expect(yield* refusal(http((_, response) => !!response.end(`"${"x".repeat(300_000)}"`)))).toBe(
      "PAGE_TOO_MUCH",
    );
    expect(yield* refusal(http((_, response) => !!response.end("{")))).toBe("PAGE_UNREADABLE");
    expect(
      yield* refusal(
        http((_, response) => {
          response.writeHead(302, { location: "http://127.0.0.1:9/" });
          return !!response.end();
        }),
      ),
    ).toBe("PAGE_UNREADABLE");
    expect(yield* refusal(http((request) => !!request.socket.destroy()))).toBe("PAGE_UNREADABLE");
    expect(yield* refusal(listing([]))).toBe("PAGE_NOT_VISIBLE");
    expect(yield* refusal(devtoolsServer({ ...replay(), list: { a: 1 } }))).toBe("PAGE_UNREADABLE");
    // Odd events and answers are data: they say nothing, and break nothing.
    const odd = answering(({ id }, send) => {
      for (const params of [null, 7, "x", [], { message: 7 }, { request: null }, { requestId: {} }])
        for (const method of [
          "Console.messageAdded",
          "Network.requestWillBeSent",
          "Network.loadingFinished",
          "Page.lifecycleEvent",
          "__proto__",
        ])
          send({ method, params });
      send({ id: 9999, result: 1 });
      send(null);
      send({ id, result: null });
    });
    const { quark } = yield* phone(odd);
    expect(yield* read(quark)).toContain("Load: not timed");
  }),
);

it.effect("a huge console costs its newest lines, in a bounded answer", () =>
  Effect.gen(function* () {
    const devtools = devtoolsServer({
      version: recorded.version,
      list: recorded.list,
      answer: ({ id, method }, send) => {
        if (method === "Console.enable")
          for (let i = 0; i < 1000; i += 1)
            send({
              method: "Console.messageAdded",
              params: { message: { level: "log", text: `line ${i} ${"y".repeat(3000)}` } },
            });
        send({ id, result: {} });
      },
    });
    const { quark } = yield* phone(devtools);
    const told = yield* read(quark);
    expect(told).toContain("Console (newest 22 of 1000):");
    expect(told).toContain("line 999 ");
    expect(told).not.toContain("line 1 ");
    expect(Buffer.byteLength(told)).toBeLessThanOrEqual(24_100);
  }),
);

it.effect("a socket that goes quiet ends in time, wherever it does", () =>
  Effect.gen(function* () {
    const quiet = (until: (ready: () => void) => ReturnType<typeof devtoolsServer>) =>
      Effect.scoped(
        Effect.gen(function* () {
          let ready = () => {};
          const reached = new Promise<void>((resolve) => {
            ready = resolve;
          });
          const devtools = until(() => ready());
          const { quark } = yield* phone(devtools);
          const reading = yield* Effect.forkScoped(Effect.flip(read(quark, 10)));
          yield* Effect.promise(() => reached);
          yield* Effect.promise(
            () => new Promise((resolve) => setImmediate(() => setImmediate(resolve))),
          );
          yield* TestClock.adjust("5 seconds");
          const failed = yield* Fiber.join(reading);
          expect(devtools.opened.every(({ stream }) => stream.destroyed)).toBe(true);
          return failed._tag;
        }),
      );
    expect(
      yield* quiet((ready) =>
        devtoolsServer({
          ...replay(),
          http: () => {
            ready();
            return true;
          },
        }),
      ),
    ).toBe("PAGE_SILENT");
    expect(
      yield* quiet((ready) =>
        devtoolsServer({ version: recorded.version, list: recorded.list, answer: () => ready() }),
      ),
    ).toBe("PAGE_SILENT");
  }),
);

it.effect("the person's hold refuses it, and their first input ends one under way", () =>
  Effect.gen(function* () {
    let watching = () => {};
    const reached = new Promise<void>((resolve) => {
      watching = resolve;
    });
    const devtools = devtoolsServer({
      version: recorded.version,
      list: recorded.list,
      answer: ({ id, method }, send) => {
        send({ id, result: {} });
        if (method === "Network.enable") watching();
      },
    });
    const { quark } = yield* phone(devtools);
    const reading = yield* Effect.forkScoped(Effect.flip(read(quark, 10)));
    yield* Effect.promise(() => reached);
    yield* quark.until(Devices.state, (state) => state.drivers[PHONE] === "agents");
    yield* quark.call(Devices.takeOver, { id: PHONE });
    expect((yield* Fiber.join(reading))._tag).toBe("PERSON_TOOK_OVER");
    expect(devtools.opened.every(({ stream }) => stream.destroyed)).toBe(true);
    const before = devtools.opened.length;
    expect((yield* Effect.flip(read(quark)))._tag).toBe("PERSON_USING");
    expect(devtools.opened.length).toBe(before);
    // The person's own switch, before anything of the device's is asked.
    yield* quark.permit("use", false);
    expect((yield* Effect.flip(read(quark)))._tag).toBe("PERMISSION_OFF");
  }),
);

it.effect("a simulator's pages aren't read", () =>
  Effect.gen(function* () {
    const { quark } = yield* startDevices(
      {
        host: MAC,
        start: ({ file, args }) => {
          if (file === "/usr/bin/xcode-select")
            return ended({ stdout: "/Applications/Xcode.app/Contents/Developer\n" });
          if (file === "/usr/bin/xcodebuild") return ended();
          if (file !== "/usr/bin/xcrun") return undefined;
          if (args.includes("runtimes"))
            return ended({
              stdout: readFileSync(
                new URL("./fixtures/simctl-runtimes.json", import.meta.url),
                "utf8",
              ),
            });
          return ended({
            stdout: JSON.stringify({
              devices: {
                "com.apple.CoreSimulator.SimRuntime.iOS-26-1": [
                  {
                    udid: "SIM-1",
                    name: "iPhone 17",
                    state: "Booted",
                    isAvailable: true,
                    deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
                  },
                ],
              },
            }),
          });
        },
      },
      { permissions: { use: true } },
    );
    yield* quark.until(Devices.state, (state) =>
      state.devices.some((d) => d.id === "SIM-1" && d.state === "ready"),
    );
    expect(
      (yield* Effect.flip(quark.agent.call(Devices.page, { id: "SIM-1", app: APP })))._tag,
    ).toBe("PAGE_NOT_ANDROID");
  }),
);

it.effect("an app's socket is reached as adb's clients reach one, and a refusal is one", () =>
  Effect.gen(function* () {
    const server = (answers: readonly string[]) => {
      const [ours, theirs] = duplexPair();
      const heard: string[] = [];
      const left = [...answers];
      theirs.on("data", (chunk: Buffer) => {
        heard.push(chunk.toString());
        const answer = left.shift();
        // In pieces, as a socket may give it.
        if (answer) for (const byte of answer) theirs.write(byte);
      });
      return { ours, theirs, heard };
    };
    const words = [`host:transport:${PHONE}`, "localabstract:webview_devtools_remote_1"];
    const open = server(["OKAY", "OKAY"]);
    yield* asked(open.ours, words);
    expect(open.heard).toEqual([`001a${words[0]}`, `0027${words[1]}`]);
    expect(
      yield* Effect.flip(asked(server(["OKAY", "FAIL0006closed"]).ours, words)),
    ).toBeInstanceOf(AppSocketRefused);
    const gone = server(["OKAY"]);
    const waiting = yield* Effect.forkScoped(Effect.flip(asked(gone.ours, words)));
    yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
    gone.ours.destroy();
    expect(yield* Fiber.join(waiting)).toBeInstanceOf(AppSocketRefused);
  }),
);
