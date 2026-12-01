// A page's DevTools, over a stream to its app's own socket: what its server
// lists, and one page's session. What comes is the app's and the page's: read
// as data, bounded, and never followed (the addresses it lists least of all).
import { type ClientRequest, get } from "node:http";
import type { Duplex } from "node:stream";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { WebSocket } from "ws";
import { PageSilent, PageTooMuch, PageUnreadable } from "./errors.js";
import { type Heard, hears, nothingHeard } from "./page-heard.js";

const LIST_MAX = 256_000;
/** One message, all of a session's, and how many may wait at once. */
const MESSAGE_MAX = 2_000_000;
const SESSION_MAX = 8_000_000;
const WAITING_MAX = 5000;
const ANSWER = "5 seconds";

const within = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.timeoutOrElse(work, { duration: ANSWER, orElse: () => new PageSilent() });

/** What the DevTools server on `stream` answers for `path`. */
export const listed = (stream: Duplex, path: "/json/version" | "/json/list") =>
  within(
    Effect.callback<unknown, PageUnreadable | PageTooMuch>((resume) => {
      const unreadable = () => resume(Effect.fail(new PageUnreadable()));
      const request: ClientRequest = get(
        { createConnection: () => stream, path, headers: { host: "localhost" } },
        (response) => {
          const chunks: Buffer[] = [];
          let held = 0;
          response.on("data", (chunk: Buffer) => {
            held += chunk.length;
            if (held > LIST_MAX) {
              request.destroy();
              return resume(Effect.fail(new PageTooMuch()));
            }
            chunks.push(chunk);
          });
          response.on("error", unreadable);
          response.on("end", () => {
            if (response.statusCode !== 200) return unreadable();
            try {
              resume(Effect.succeed(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
            } catch {
              unreadable();
            }
          });
        },
      );
      request.on("error", unreadable);
      return Effect.sync(() => request.destroy());
    }),
  );

const Json = Schema.fromJsonString(Schema.Unknown);
type Message = {
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: unknown;
} | null;

/** Page `id`'s session, over `stream`, for as long as its scope: what it has
 * said so far, a question of it, and how it ends by itself. */
export const session = Effect.fn(function* (stream: Duplex, id: string, page: string) {
  const heard = yield* Ref.make<Heard>(nothingHeard(page));
  const messages = yield* Queue.bounded<string, PageUnreadable | PageTooMuch | Cause.Done>(
    WAITING_MAX,
  );
  const over = yield* Deferred.make<never, PageUnreadable | PageTooMuch>();
  const pending = new Map<number, Deferred.Deferred<unknown, PageUnreadable>>();
  // It ends with its stream, whose scope this shares.
  const socket = yield* Effect.sync(() => {
    const opened = new WebSocket(`ws://localhost/devtools/page/${id}`, {
      createConnection: () => stream,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: MESSAGE_MAX,
    });
    let held = 0;
    const ends = (failure: PageUnreadable | PageTooMuch) =>
      Queue.failCauseUnsafe(messages, Cause.fail(failure));
    opened.on("message", (data) => {
      const text = data.toString();
      held += text.length;
      if (held > SESSION_MAX || !Queue.offerUnsafe(messages, text)) ends(new PageTooMuch());
    });
    opened.on("error", (error) =>
      ends(
        "code" in error && error.code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
          ? new PageTooMuch()
          : new PageUnreadable(),
      ),
    );
    opened.on("close", () => ends(new PageUnreadable()));
    return opened;
  });
  yield* Stream.fromQueue(messages).pipe(
    Stream.runForEach((text) =>
      Effect.gen(function* () {
        const said = (yield* Effect.mapError(
          Schema.decodeUnknownEffect(Json)(text),
          () => new PageUnreadable(),
        )) as Message;
        if (typeof said?.id === "number") {
          const waiting = pending.get(said.id);
          // What failed, or says nothing, is no quiet page.
          if (waiting)
            yield* said.error === undefined && said.result !== undefined
              ? Deferred.succeed(waiting, said.result)
              : Deferred.fail(waiting, new PageUnreadable());
          return;
        }
        if (typeof said?.method === "string") {
          const { method, params } = said;
          yield* Ref.update(heard, (now) => hears(now, method as string, params));
        }
      }),
    ),
    Effect.catch((failure) => Deferred.fail(over, failure)),
    Effect.forkScoped,
  );
  yield* within(
    Effect.raceFirst(
      Effect.callback<void>((resume) => {
        const open = () => resume(Effect.void);
        socket.on("open", open);
        return Effect.sync(() => socket.off("open", open));
      }),
      Deferred.await(over),
    ),
  );
  let next = 0;
  return {
    heard: Ref.get(heard),
    over: Deferred.await(over),
    ask: Effect.fn(function* (method: string, params: Readonly<Record<string, unknown>> = {}) {
      next += 1;
      const answer = yield* Deferred.make<unknown, PageUnreadable>();
      pending.set(next, answer);
      socket.send(yield* Effect.orDie(Schema.encodeEffect(Json)({ id: next, method, params })));
      return yield* within(Effect.raceFirst(Deferred.await(answer), Deferred.await(over)));
    }),
  };
});
