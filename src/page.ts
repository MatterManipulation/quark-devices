// What an Android app's visible web page shows a developer, for an agent: read
// through the app's own DevTools socket, for the length of a call. Nothing is
// run in the page and nothing in it is changed: DevTools' Console, Log, Network
// and Performance are listened to, and its load and resources asked for. Page's
// own domain stays off: on, it takes part in the page's dialogs.
import type { MatterFailure } from "@matter/sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { AppSockets } from "./android/app-socket.js";
import { appInfoCommand, parseAppInfo } from "./device-actions.js";
import {
  AppNotFound,
  AppNotRunning,
  DeviceActionFailed,
  type Failing,
  PageNotAndroid,
  PageNotDebuggable,
  PageNotVisible,
  PageSilent,
  PagesVisible,
  PageTooMuch,
  PageUnreadable,
  type pageErrors,
} from "./errors.js";
import { listed, session } from "./page-devtools.js";
import { pageAnswer } from "./page-heard.js";
import { Roster } from "./roster.js";
import type { Screen } from "./service.js";

/** The whole of a read, its watching included, inside an agent's call. */
const READ = "25 seconds";
/** Sockets and targets that are looked at: with more, the one page seen is unknown. */
const SOCKETS_MAX = 4;
const TARGETS_MAX = 100;
const PAGE_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Which of `ps -A -o PID,UID,NAME`'s processes are `app`'s: its own user's and
 * its name's, since a process may take any name. */
export function processesOf(said: string, app: string, uid: string): string[] {
  return said.split(/\r?\n/).flatMap((line) => {
    const [, pid, owner, name] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line) ?? [];
    return pid && owner === uid && (name === app || name?.startsWith(`${app}:`)) ? [pid] : [];
  });
}

/** Which of them a web page's DevTools listens for: WebView names its socket by
 * its process. A browser's tabs listen on one that names no process, and whose
 * visible tab nothing says: they aren't read. */
export function socketsOf(said: string, processes: readonly string[]): string[] {
  const open = new Set(said.match(/@webview_devtools_remote_\d+(?=\s|$)/g) ?? []);
  return processes
    .map((pid) => `webview_devtools_remote_${pid}`)
    .filter((socket) => open.has(`@${socket}`));
}

interface VisiblePage {
  readonly socket: string;
  readonly id: string;
  readonly title: string;
  readonly url: string;
}
/** The visible pages of what a socket's `/json/list` answered; none when one of
 * its targets can't be read, which may be the one that is seen. */
export function visiblePages(list: readonly unknown[], socket: string): VisiblePage[] | undefined {
  const pages: VisiblePage[] = [];
  for (const each of list) {
    const { type, id, title, url, description } = (each ?? {}) as Record<string, unknown>;
    if (typeof type !== "string") return undefined;
    if (type !== "page") continue;
    if (typeof id !== "string" || !PAGE_ID.test(id)) return undefined;
    if (typeof description !== "string" || typeof url !== "string") return undefined;
    try {
      const shown = (JSON.parse(description) ?? {}) as Record<string, unknown>;
      // WebView says visible of one never attached to the screen, or of no size.
      if (shown.visible === true && shown.attached === true && shown.empty === false)
        pages.push({ socket, id, url, title: typeof title === "string" ? title : "" });
    } catch {
      return undefined;
    }
  }
  return pages;
}

type PageFailure = Failing<typeof pageErrors> | MatterFailure;

export class Pages extends Context.Service<
  Pages,
  {
    /** What `app`'s visible web page on device `id` shows a developer, watched
     * for `seconds`. */
    readonly read: (id: string, app: string, seconds: number) => Effect.Effect<string, PageFailure>;
  }
>()("@matter/devices/Pages") {
  static readonly layer = Layer.effect(Pages, make());
}

function make() {
  return Effect.gen(function* () {
    const roster = yield* Roster;
    const sockets = yield* AppSockets;

    /** Work on `socket`, with a stream of its own. */
    const opened = (serial: string, socket: string) =>
      Effect.mapError(sockets.open(serial, socket), () => new PageUnreadable());

    const visible = Effect.fn(function* (serial: string, app: string, socket: string) {
      const version = yield* Effect.scoped(
        Effect.flatMap(opened(serial, socket), (stream) => listed(stream, "/json/version")),
      );
      const says = (version as Record<string, unknown> | null)?.["Android-Package"];
      if (says !== app) return yield* new PageUnreadable();
      const list = yield* Effect.scoped(
        Effect.flatMap(opened(serial, socket), (stream) => listed(stream, "/json/list")),
      );
      if (!Array.isArray(list)) return yield* new PageUnreadable();
      if (list.length > TARGETS_MAX) return yield* new PageTooMuch();
      return visiblePages(list, socket) ?? (yield* new PageUnreadable());
    });

    const watch = Effect.fn(function* (
      serial: string,
      app: string,
      page: VisiblePage,
      seconds: number,
    ) {
      const stream = yield* opened(serial, page.socket);
      const { ask, heard, over } = yield* session(stream, page.id, page.url);
      yield* ask("Console.enable");
      yield* ask("Log.enable");
      yield* ask("Page.setLifecycleEventsEnabled", { enabled: true });
      yield* ask("Performance.enable");
      const metrics = yield* ask("Performance.getMetrics");
      const tree = yield* ask("Page.getResourceTree");
      // Its own buffers of bodies and posted data hold nothing.
      yield* ask("Network.enable", {
        maxTotalBufferSize: 0,
        maxResourceBufferSize: 0,
        maxPostDataSize: 0,
      });
      yield* Effect.raceFirst(Effect.sleep(`${seconds} seconds`), over);
      return { heard: yield* heard, app, title: page.title, seconds, metrics, tree };
    });

    /** Every page `app` shows on the screen now. */
    const seen = Effect.fn(function* (screen: Screen & { platform: "android" }, app: string) {
      const { serial } = screen;
      const asks = (shell: string, description: string) =>
        roster.onDevice({ tool: "adb", args: ["-s", serial, "shell", shell] }, description);
      const unread = "The device didn't say what it runs";
      const info = parseAppInfo(
        screen,
        app,
        yield* roster.onDevice(appInfoCommand(screen, app), unread),
      );
      if (info.kind === "absent") return yield* new AppNotFound({ app });
      if (info.kind === "unread" || !("uid" in info.scope))
        return yield* new DeviceActionFailed({ description: unread });
      const running = processesOf(
        yield* asks("ps -A -o PID,UID,NAME", unread),
        app,
        info.scope.uid,
      );
      if (running.length === 0) return yield* new AppNotRunning({ app });
      const found = socketsOf(yield* asks("cat /proc/net/unix", unread), running);
      if (found.length === 0) return yield* new PageNotDebuggable({ app });
      if (found.length > SOCKETS_MAX) return yield* new PageTooMuch();
      return (yield* Effect.forEach(found, (socket) => visible(serial, app, socket))).flat();
    });

    const read = Effect.fn(function* (id: string, app: string, seconds: number) {
      const screen = yield* roster.screenOf(id);
      if (screen.platform !== "android") return yield* new PageNotAndroid();
      const pages = yield* seen(screen, app);
      const [page, another] = pages;
      if (!page) return yield* new PageNotVisible({ app });
      if (another) return yield* new PagesVisible({ app, count: pages.length });
      const watched = yield* watch(screen.serial, app, page, seconds);
      // What came while it was watched is given only of the page still seen, alone.
      const [still, more] = yield* seen(screen, app);
      if (more || still?.socket !== page.socket || still.id !== page.id)
        return yield* new PageNotVisible({ app });
      return pageAnswer(watched.heard, { ...watched, ended: still.url });
    });

    return Pages.of({
      read: (id, app, seconds) =>
        Effect.scoped(read(id, app, seconds)).pipe(
          Effect.timeoutOrElse({ duration: READ, orElse: () => new PageSilent() }),
        ),
    });
  });
}
