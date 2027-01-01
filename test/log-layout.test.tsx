// Layout in Electron, without Matter, its engines or a device.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { renderToStaticMarkup } from "react-dom/server";
import { LogGroup, LogRow } from "../ui/LogRow.js";

const MESSAGE = "This log message needs the full panel width when the pane is narrow.";
const SOURCE = "a.long.application.process.name";
/** What `script` finds in a page of `rows` in the log's list, in Electron. */
function inElectron<Found>(rows: string, script: string): Found {
  const folder = mkdtempSync(join(tmpdir(), "devices-log-layout-"));
  try {
    const css = readFileSync(new URL("../ui/logs.css", import.meta.url), "utf8");
    const html = `<style>:root{--matter-font-mono:monospace}body{margin:0}${css}</style><section class="devices-logs"><div class="devices-logs-lines" role="log">${rows}</div></section>`;
    const main = join(folder, "layout.cjs");
    writeFileSync(
      main,
      `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(folder, "home"))});
app.whenReady().then(async()=>{try{
const win=new BrowserWindow({show:false,width:1000,height:800,webPreferences:{backgroundThrottling:false}});
await win.loadURL('data:text/html,'+encodeURIComponent(${JSON.stringify(html)}));
require('node:fs').writeFileSync(${JSON.stringify(join(folder, "found.json"))},JSON.stringify(await win.webContents.executeJavaScript(${JSON.stringify(script)})));
}catch(error){console.error(error);process.exitCode=1;}finally{app.quit();}});`,
    );
    const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
    const electron = [process.execPath, "--no-sandbox", "--disable-gpu", main];
    const ran =
      process.platform === "linux"
        ? spawnSync("xvfb-run", ["-a", "-s", "-screen 0 1024x768x24 -noreset", ...electron], {
            env,
            encoding: "utf8",
          })
        : spawnSync(process.execPath, electron.slice(1), { env, encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(0);
    return JSON.parse(readFileSync(join(folder, "found.json"), "utf8")) as Found;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

it.live("narrow logs give the message a full row; wide logs keep the three columns", () =>
  Effect.sync(() => {
    const row = renderToStaticMarkup(
      <LogRow line={{ at: 0, level: "info", source: SOURCE, message: MESSAGE }} />,
    );
    const [narrow, wide] = inElectron<
      { width: number; top: number; sourceTop: number; overflow: boolean; message: string }[]
    >(
      row,
      `(() => [320,700].map(width => {
      const pane = document.querySelector('section'); pane.style.width = width+'px';
      const spans = [...document.querySelectorAll('span')];
      const message = spans.find(el => el.textContent === ${JSON.stringify(MESSAGE)});
      const source = spans.find(el => el.textContent === ${JSON.stringify(SOURCE)});
      const m = message.getBoundingClientRect(), s = source.getBoundingClientRect();
      return { width: m.width, top: m.top, sourceTop: s.top, overflow: pane.scrollWidth > pane.clientWidth, message: message.textContent };
    }))()`,
    );
    expect(narrow?.top).toBeGreaterThan(narrow?.sourceTop ?? 0);
    expect(narrow?.width).toBeGreaterThan(280);
    expect(wide?.top).toBe(wide?.sourceTop);
    for (const layout of [narrow, wide]) {
      expect(layout?.overflow).toBe(false);
      expect(layout?.message).toBe(MESSAGE);
    }
  }),
);

it.live("the list ends at its newest lines, however they wrap", () =>
  Effect.sync(() => {
    const group = (at: number) =>
      renderToStaticMarkup(
        <LogGroup
          lines={Array.from({ length: 50 }, (_, row) => ({
            seq: at * 50 + row,
            at: 0,
            level: "info",
            source: SOURCE,
            message: MESSAGE.repeat(5),
          }))}
        />,
      );
    const fromEnd = inElectron<number>(
      [0, 1, 2].map(group).join(""),
      `(async () => {
      const pane = document.querySelector('section'), list = document.querySelector('[role=log]');
      pane.style.cssText = 'width:700px;height:300px';
      const end = async () => {
        list.scrollTop = list.scrollHeight;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done))));
      };
      await end();
      list.insertAdjacentHTML('beforeend', ${JSON.stringify(group(3))});
      await end();
      return Math.round(list.scrollHeight - list.scrollTop - list.clientHeight);
    })()`,
    );
    expect(fromEnd).toBe(0);
  }),
);
