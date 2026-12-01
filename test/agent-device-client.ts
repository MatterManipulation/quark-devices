// agent-device's own client, run against a stand-in daemon that records each
// request and answers with what it's given, or nothing it understands.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(
  new URL("../node_modules/agent-device/bin/agent-device.mjs", import.meta.url),
);

export interface Sent {
  readonly command: string;
  readonly session: string;
  readonly positionals: readonly string[];
  readonly flags: Record<string, unknown>;
}

/** The command agent-device's client sends its daemon for `args`, and what it
 * prints of a daemon's answer with `data`, or of its own failure. */
export async function agentDeviceClient(
  args: readonly string[],
  data?: unknown,
): Promise<{ readonly sent: Sent | undefined; readonly printed: string; readonly failed: string }> {
  const home = await mkdtemp(join(tmpdir(), "devices-agent-device-"));
  const requests: { params: Sent }[] = [];
  const daemon = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const asked = request.url === "/rpc" ? JSON.parse(body) : undefined;
      if (asked) requests.push(asked);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          asked && data ? { jsonrpc: "2.0", id: asked.id, result: { ok: true, data } } : {},
        ),
      );
    });
  });
  await new Promise<void>((listening) => daemon.listen(0, "127.0.0.1", listening));
  const { port } = daemon.address() as AddressInfo;
  let printed = "";
  let failed = "";
  try {
    await new Promise<void>((ended) => {
      const client = spawn(process.execPath, [BIN, ...args], {
        cwd: home,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          AGENT_DEVICE_STATE_DIR: join(home, "state"),
          AGENT_DEVICE_DAEMON_BASE_URL: `http://127.0.0.1:${port}`,
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: "t0ken",
          AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
        },
      });
      client.stdout.setEncoding("utf8").on("data", (text: string) => {
        printed += text;
      });
      client.stderr.setEncoding("utf8").on("data", (text: string) => {
        failed += text;
      });
      client.on("close", () => ended());
    });
  } finally {
    daemon.close();
    await rm(home, { recursive: true, force: true });
  }
  return { sent: requests[0]?.params, printed, failed };
}
