import { createServer, type Socket } from "node:net";
import { expect, it } from "@effect/vitest";
import { Processes } from "@matter/sdk/backend";
import { testProcesses } from "@matter/testing";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { logStreamCommand } from "../src/device-actions.js";

// A quiet log: it says when ready and ends only when its owner signals it.
const PROGRAM = `
process.on('SIGTERM', () => { console.log('stopped'); process.exit(0); });
setInterval(() => {}, 60_000);
console.log('reading');
`;

// Like simctl: the inside program leads a group the host's stop cannot reach.
const SIMCTL = `
const { spawn } = require('node:child_process');
const [file, ...args] = JSON.parse(process.argv[1]);
const child = spawn(file, args, { detached: true, stdio: ['pipe', 'inherit', 'inherit'] });
process.stdin.pipe(child.stdin);
child.on('exit', code => process.exit(code ?? 1));
`;

it.live.skipIf(process.platform === "win32")(
  "closing a simulator log's input ends the quiet program inside it",
  () =>
    Effect.gen(function* () {
      const processes = yield* Processes;
      const { args } = logStreamCommand({ platform: "ios", udid: "own-simulator" }, null);
      // Stand in for simctl and log, retaining the program's actual ownership wrapper.
      const inside = args.slice(3);
      const log = inside.indexOf("log");
      const command = yield* processes.command(
        inside[0] === "log" ? process.execPath : (inside[0] ?? ""),
        [...inside.slice(1, log), ...(log > 0 ? [process.execPath] : []), "-e", PROGRAM],
        { env: { ELECTRON_RUN_AS_NODE: "1" } },
      );
      expect(
        yield* command.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead),
      ).toMatchObject({ value: "reading" });
      yield* command.end;
      expect(yield* command.exited).toEqual({ kind: "exited", code: 0 });
    }).pipe(Effect.provide(testProcesses), Effect.scoped),
);

it.live.skipIf(process.platform === "win32")(
  "stopping the host reader ends its detached simulator program",
  () =>
    Effect.gen(function* () {
      const processes = yield* Processes;
      const { args } = logStreamCommand({ platform: "ios", udid: "own-simulator" }, null);
      const inside = args.slice(3);
      const log = inside.indexOf("log");
      let connected: (socket: Socket) => void = () => {};
      const connection = new Promise<Socket>((resolve) => {
        connected = resolve;
      });
      const server = createServer((socket) => connected(socket));
      yield* Effect.acquireRelease(
        Effect.promise(
          () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
        ),
        () =>
          Effect.sync(() => {
            server.close();
          }),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("The stand-in needs a TCP port.");
      const { port } = address;
      const command = yield* processes.command(
        process.execPath,
        [
          "-e",
          SIMCTL,
          JSON.stringify([
            ...inside.slice(0, log),
            process.execPath,
            "-e",
            `${PROGRAM}require('node:net').createConnection(${port}, '127.0.0.1');`,
          ]),
        ],
        { env: { ELECTRON_RUN_AS_NODE: "1" } },
      );
      // Its independent connection closes when the inside program exits, even
      // after the host reader and its stdout subscription are gone.
      const socket = yield* Effect.promise(() => connection);
      const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
      yield* command.stop;
      yield* Effect.promise(() => closed);
    }).pipe(Effect.provide(testProcesses), Effect.scoped),
);
