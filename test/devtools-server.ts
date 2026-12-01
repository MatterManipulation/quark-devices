// An app's DevTools socket, as a stand-in: what its server lists, and a page
// that answers each question as the test has it.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type Duplex, duplexPair } from "node:stream";
import { WebSocketServer } from "ws";

export interface Question {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}
export interface DevtoolsWorld {
  readonly version: unknown;
  readonly list: unknown;
  /** Answers one question on `page`'s socket; the test sends what it likes first. */
  readonly answer?: (
    question: Question,
    send: (message: unknown) => void,
    close: () => void,
  ) => void;
  /** Answers an HTTP request in place of what is listed. */
  readonly http?: (request: IncomingMessage, response: ServerResponse) => boolean;
}

export function devtoolsServer(world: DevtoolsWorld) {
  const opened: { readonly name: string; readonly stream: Duplex }[] = [];
  const questions: Question[] = [];
  const pages: string[] = [];
  const server = createServer((request, response) => {
    if (world.http?.(request, response)) return;
    const body = request.url === "/json/version" ? world.version : world.list;
    response.end(JSON.stringify(body));
  });
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    pages.push(request.url ?? "");
    sockets.handleUpgrade(request, socket, head, (page) => {
      page.on("error", () => {});
      page.on("message", (data) => {
        const question = JSON.parse(data.toString()) as Question;
        questions.push(question);
        const send = (message: unknown) =>
          page.send(typeof message === "string" ? message : JSON.stringify(message));
        if (world.answer) return world.answer(question, send, () => page.terminate());
        send({ id: question.id, result: {} });
      });
    });
  });
  return {
    /** `World.socket`: each opening is a connection of its own. */
    socket: (serial: string, name: string): Duplex => {
      const [ours, theirs] = duplexPair();
      theirs.on("error", () => {});
      ours.on("error", () => {});
      // As a socket's: either end closing closes the other.
      theirs.on("close", () => ours.destroy());
      ours.on("close", () => theirs.destroy());
      opened.push({ name: `${serial} ${name}`, stream: ours });
      server.emit("connection", theirs);
      return ours;
    },
    opened,
    questions,
    pages,
  };
}
