// What `scripts/quiet-screens.mjs` changes in the hub, in the hub as installed here.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, test } from "vitest";

const quark = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(quark, "scripts", "quiet-screens.mjs");
const HUB = "node_modules/expo-device-hub/vendor/serve-emu/dist";
const FILES = [
  "node_modules/@expo/hub-client/dist/useAndroidDevice.mjs",
  `${HUB}/middleware.js`,
  `${HUB}/app-info.js`,
  `${HUB}/display-orientation.js`,
];
const load = (name: string) => import(pathToFileURL(join(quark, HUB, name)).href);

test("installing again changes nothing, and a build it doesn't know is refused whole", () => {
  const root = mkdtempSync(join(tmpdir(), "devices-quiet-"));
  try {
    for (const file of FILES) cpSync(join(quark, file), join(root, file));
    const read = () => FILES.map((file) => readFileSync(join(root, file), "utf8"));
    const installed = read();
    expect(spawnSync(process.execPath, [script], { cwd: root }).status).toBe(0);
    expect(read()).toEqual(installed);

    writeFileSync(join(root, FILES[0] as string), "export const another = 'build';\n");
    const before = read();
    const run = spawnSync(process.execPath, [script], { cwd: root });
    expect(run.status).toBe(1);
    expect(run.stderr.toString()).toContain("Devices cannot quiet");
    expect(read()).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the app in front is one command until its window is another", async () => {
  const { getForegroundApp } = await load("app-info.js");
  const ran: string[] = [];
  let focus = "mCurrentFocus=Window{1a u0 com.example.app/com.example.app.Main}\n";
  let details = "";
  const run = (_adb: string, [, , , ...args]: string[]) => {
    const command = args.join(" ");
    ran.push(command);
    if (command.startsWith("dumpsys package"))
      return Promise.resolve({ status: details ? 0 : 1, stdout: details, stderr: "" });
    return Promise.resolve({ status: 0, stdout: command === "pidof" ? "7" : focus, stderr: "" });
  };
  const front = () => getForegroundApp("PHONE", run);

  // Details that couldn't be read aren't kept: Reload would never show.
  expect((await front()).debuggable).toBe(null);
  details = "versionName=1.0\npkgFlags=[ DEBUGGABLE ]";
  expect(await front()).toMatchObject({ packageName: "com.example.app", debuggable: true });
  ran.length = 0;
  expect(await front()).toMatchObject({ packageName: "com.example.app", debuggable: true });
  expect(ran).toEqual([expect.stringContaining("dumpsys window | grep")]);

  // The same app started again, another build of it.
  focus = focus.replace("1a", "2b");
  details = "versionName=1.1";
  expect(await front()).toMatchObject({ versionName: "1.1", debuggable: false });
});

test("the pose is read each time it's asked for, however slow the phone", async () => {
  const { createDisplayOrientationReader } = await load("display-orientation.js");
  let pose = "portrait";
  let readMs = 0;
  const { reader } = createDisplayOrientationReader({
    read: async () => {
      await new Promise((resolve) => setTimeout(resolve, readMs));
      return pose;
    },
  });
  expect(await reader.fresh()).toBe("portrait");
  // Turned within a second of that reading.
  pose = "landscape_right";
  expect(await reader.fresh()).toBe("landscape_right");
  pose = "portrait";
  readMs = 400;
  expect(await reader.fresh()).toBe("portrait");
});

test("a streaming device is asked without listing adb's devices; one that stopped isn't", async () => {
  const { createRouter } = await load("middleware.js");
  let listed = 0;
  let streaming = true;
  const router = createRouter(
    {},
    {
      listDevices: async () => {
        listed++;
        return streaming ? [{ serial: "PHONE" }] : [];
      },
      createApp: async () => ({
        session: { meta: { deviceName: "Phone" } },
        isStreaming: () => streaming,
        handleRequest: async () => new Response("here"),
        stop: async () => {},
      }),
    },
  );
  const ask = async () =>
    (await router.handleRequest(new Request("http://127.0.0.1/api?device=PHONE"))).status;
  expect([await ask(), await ask(), await ask()]).toEqual([200, 200, 200]);
  expect(listed).toBe(1);
  streaming = false;
  expect(await ask()).toBe(503);
  await router.stopAll();
});
