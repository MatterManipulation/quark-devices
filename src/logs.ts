// A device's log as windows follow it, and how an agent's read takes the end of
// one. A follow is Matter's: it is open while a window reads it (`logFollow`, a
// state with the device and app as its input), its lines are kept in the scope
// Matter gives it, and a window pulls them a page at a time. Each line is
// parsed as it arrives and the newest are kept, so a chatty device costs a
// bounded number of lines.
import { randomUUID } from "node:crypto";
import type { MatterFailure } from "@matter/sdk";
import type { Command } from "@matter/sdk/backend";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  appInfoCommand,
  LOGCAT_END,
  type LogScope,
  logDumpCommand,
  logStreamCommand,
  parseAppInfo,
} from "./device-actions.js";
import {
  AppNotFound,
  DeviceActionFailed,
  type DeviceNotFound,
  type DeviceNotReady,
  type Failing,
  type followErrors,
  type IoFailed,
  LogClosed,
  LogStopped,
  LogUnreadable,
  type logErrors,
} from "./errors.js";
import {
  LOG_LINES_KEPT,
  type LogFilter,
  type LogLine,
  logAnswer,
  logMatches,
  parseIosLog,
  parseLogcat,
} from "./log-lines.js";
import { collect } from "./programs.js";
import { Roster } from "./roster.js";
import type { LogFollow, NumberedLogLine, Screen } from "./service.js";

/** Lines wait at most this long before the window hears they arrived. */
const PUBLISH = "250 millis";
/** One read answers at most this many lines; the window reads on until it's caught up. */
const READ_MAX = 500;

const parsed = (command: Command, screen: Screen, hear = (_text: string) => {}) => {
  const parse = screen.platform === "android" ? parseLogcat : parseIosLog;
  return command.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map((text) => {
      hear(text);
      return parse(text);
    }),
    Stream.filter((line): line is LogLine => line !== undefined),
  );
};

/** A finished program's log: its last `keep` lines that pass `filter`, parsed as
 * they arrive, so a search reaches the whole log and not just what's kept. A
 * program that failed is a failure, never an empty log. */
export const readLog = Effect.fn(function* (
  command: Command,
  screen: Screen,
  keep: number,
  filter: LogFilter = {},
) {
  yield* Effect.ignore(command.end);
  let last = "";
  const hear = (text: string) => {
    last = text;
  };
  const [lines, said, exit] = yield* Effect.all(
    [
      parsed(command, screen, hear).pipe(
        Stream.filter((line) => logMatches(line, filter)),
        Stream.runFold(
          () => [] as LogLine[],
          (held, line) => {
            held.push(line);
            if (held.length > keep * 2) held.splice(0, held.length - keep);
            return held;
          },
        ),
      ),
      collect(command.stderr),
      command.exited,
    ],
    { concurrency: 3 },
  );
  const whole = screen.platform !== "android" || last === LOGCAT_END;
  if (exit.kind !== "exited" || exit.code !== 0 || !whole)
    return yield* new LogUnreadable({ said: said.slice(0, 2000) });
  return lines.slice(-keep);
});

type LogFailure = Failing<typeof logErrors> | MatterFailure;
type FollowFailure = Failing<typeof followErrors> | MatterFailure;

/** An open follow: the log it reads, and the lines it keeps, numbered. */
export interface Follow {
  readonly id: string;
  readonly screen: Screen;
  readonly app: string | null;
  readonly kept: Ref.Ref<{ readonly seq: number; readonly lines: readonly NumberedLogLine[] }>;
}

export class Logs extends Context.Service<
  Logs,
  {
    /** Opens a follow of device `id`'s log, of `app` or of the whole device:
     * its lines can be pulled for as long as the scope it is opened in lasts. */
    readonly open: (
      id: string,
      app: string | null,
    ) => Effect.Effect<
      Follow,
      DeviceNotFound | DeviceNotReady | IoFailed | MatterFailure,
      Scope.Scope
    >;
    /** A follow's work: it reads the log into the follow, and `publish` hears
     * how far it has gone; a log that stops fails it. */
    readonly feed: (
      follow: Follow,
      publish: (now: LogFollow) => Effect.Effect<void>,
    ) => Effect.Effect<never, FollowFailure>;
    /** The lines after `after`, oldest first, of open follow `follow`. */
    readonly lines: (
      follow: string,
      after: number,
    ) => Effect.Effect<{ lines: readonly NumberedLogLine[] }, LogClosed>;
    /** The end of a device's log, for an agent. */
    readonly read: (input: {
      readonly id: string;
      readonly app?: string;
      readonly search?: string;
      readonly errors?: boolean;
      readonly limit?: number;
    }) => Effect.Effect<string, LogFailure>;
  }
>()("@matter/devices/Logs") {
  static readonly layer = Layer.effect(Logs, make());
}

function make() {
  return Effect.gen(function* () {
    const roster = yield* Roster;
    /** The follows open now, by their id: each is here while Matter holds it. */
    const open = yield* Ref.make<ReadonlyMap<string, Follow>>(new Map());

    /** What narrows the log to `app`, or fails saying why; none for the whole device. */
    const scopeOf = Effect.fn(function* (screen: Screen, app: string | null) {
      if (!app) return null;
      const description = "Devices couldn't read about that app";
      const said = yield* roster.onDevice(appInfoCommand(screen, app), description);
      const info = parseAppInfo(screen, app, said);
      if (info.kind === "found") return info.scope;
      if (info.kind === "absent") return yield* new AppNotFound({ app });
      return yield* new DeviceActionFailed({ description, said: said.slice(0, 2000) });
    });
    const dump = (screen: Screen, scope: LogScope, keep: number, filter?: LogFilter) =>
      Effect.scoped(
        Effect.flatMap(roster.command(logDumpCommand(screen, scope, keep, filter)), (command) =>
          readLog(command, screen, keep, filter),
        ),
      );

    /** Keeps `lines` in `follow`, numbered on, and says how far it has gone. */
    const take = (
      follow: Follow,
      lines: Iterable<LogLine>,
      publish: (now: LogFollow) => Effect.Effect<void>,
    ) =>
      Effect.flatMap(
        Ref.modify(follow.kept, (now) => {
          let { seq } = now;
          const added = Array.from(lines, (line) => ({ ...line, seq: ++seq }));
          return [seq, { seq, lines: [...now.lines, ...added].slice(-LOG_LINES_KEPT) }];
        }),
        (seq) => publish({ follow: follow.id, seq }),
      );

    return Logs.of({
      open: Effect.fn(function* (id, app) {
        const screen = yield* roster.screenOf(id);
        const follow: Follow = {
          id: `f-${randomUUID()}`,
          screen,
          app,
          kept: yield* Ref.make({ seq: 0, lines: [] as readonly NumberedLogLine[] }),
        };
        yield* Effect.acquireRelease(
          Ref.update(open, (now) => new Map(now).set(follow.id, follow)),
          () =>
            Ref.update(open, (now) => {
              const next = new Map(now);
              next.delete(follow.id);
              return next;
            }),
        );
        return follow;
      }),
      /** Follows before it reads what the log holds, so little falls between
       * the two (a log busier than the wait's 2,000 lines loses its oldest):
       * lines wait for the read, and those up to its last moment are dropped
       * however late they arrive. Lines come in order, so the first past that
       * moment ends the overlap, and a device clock set back later hides nothing. */
      feed: (follow, publish) =>
        Effect.gen(function* () {
          const { screen } = follow;
          const scope = yield* scopeOf(screen, follow.app);
          const command = yield* roster.command(logStreamCommand(screen, scope));
          yield* Effect.forkScoped(Stream.runDrain(command.stderr).pipe(Effect.ignore));
          const waiting = yield* Queue.sliding<LogLine, Cause.Done>(LOG_LINES_KEPT);
          yield* parsed(command, screen).pipe(
            Stream.runForEach((line) => Queue.offer(waiting, line)),
            Effect.ignore,
            Effect.ensuring(Queue.end(waiting)),
            Effect.forkScoped,
          );
          const recent = yield* dump(screen, scope, LOG_LINES_KEPT);
          yield* take(follow, recent, publish);
          const readUntil = recent.at(-1)?.at ?? Number.NEGATIVE_INFINITY;
          yield* Stream.fromQueue(waiting).pipe(
            Stream.dropWhile((line) => line.at <= readUntil),
            Stream.groupedWithin(READ_MAX, PUBLISH),
            Stream.runForEach((lines) => take(follow, lines, publish)),
          );
          return yield* new LogStopped();
        }).pipe(Effect.scoped),
      lines: Effect.fn(function* (follow, after) {
        const found = (yield* Ref.get(open)).get(follow);
        if (!found) return yield* new LogClosed();
        const { lines } = yield* Ref.get(found.kept);
        return { lines: lines.filter((line) => line.seq > after).slice(0, READ_MAX) };
      }),
      read: Effect.fn(function* ({ id, app, search, errors, limit = 100 }) {
        const screen = yield* roster.screenOf(id);
        const scope = yield* scopeOf(screen, app ?? null);
        return logAnswer(yield* dump(screen, scope, limit, { search, errors }));
      }),
    });
  });
}
