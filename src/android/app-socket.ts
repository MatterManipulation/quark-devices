// A socket of an Android app's own, reached through adb's server as its clients
// reach one: the stream is the connection itself. There is no forward, so no
// port on this computer, and nothing to take away when it ends.
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { ADB_DEFAULT_PORT } from "../toolchain/checks.js";

export class AppSocketRefused extends Schema.TaggedError<AppSocketRefused>()(
  "AppSocketRefused",
  {},
) {}

/** Says `words` to adb's server on `stream`, each once the one before is
 * answered OKAY; then the stream is the socket's own, which speaks only when asked. */
export const asked = (stream: Duplex, words: readonly string[]) =>
  Effect.callback<void, AppSocketRefused>((resume) => {
    const left = [...words];
    let said = Buffer.alloc(0);
    const say = () => {
      const word = left.shift() ?? "";
      stream.write(`${Buffer.byteLength(word).toString(16).padStart(4, "0")}${word}`);
    };
    const stop = () => {
      stream.off("data", heard);
      stream.off("close", refused);
    };
    const refused = () => {
      stop();
      resume(Effect.fail(new AppSocketRefused()));
    };
    const heard = (chunk: Buffer) => {
      said = Buffer.concat([said, chunk]);
      if (said.length < 4) return;
      if (said.subarray(0, 4).toString("latin1") !== "OKAY") return refused();
      said = said.subarray(4);
      if (left.length > 0) return say();
      stop();
      resume(Effect.void);
    };
    stream.on("data", heard);
    stream.on("close", refused);
    say();
    return Effect.sync(stop);
  });

export class AppSockets extends Context.Service<
  AppSockets,
  {
    /** The stream of `socket`, an abstract socket on device `serial`, for as
     * long as the scope it is opened in. */
    readonly open: (
      serial: string,
      socket: string,
    ) => Effect.Effect<Duplex, AppSocketRefused, Scope.Scope>;
  }
>()("@matter/devices/AppSockets") {
  static readonly layer = Layer.succeed(AppSockets, {
    open: Effect.fn(function* (serial, socket) {
      const stream = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const opened = connect(ADB_DEFAULT_PORT, "127.0.0.1");
          // It ends as a close, which whoever reads it hears.
          opened.on("error", () => {});
          return opened;
        }),
        (opened) => Effect.sync(() => opened.destroy()),
      );
      yield* asked(stream, [`host:transport:${serial}`, `localabstract:${socket}`]);
      return stream;
    }),
  });
}
