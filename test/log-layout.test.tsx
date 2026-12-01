// Layout in Electron, without Matter, its engines or a device.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { renderToStaticMarkup } from "react-dom/server";
import { LogRow } from "../ui/LogRow.js";

const MESSAGE = "This log message needs the full panel width when the pane is narrow.";
const SOURCE = "a.long.application.process.name";
it.live("narrow logs give the message a full row; wide logs keep the three columns", () =>
  Effect.sync(() => {
    const folder = mkdtempSync(join(tmpdir(), "devices-log-layout-"));
    try {
      const css = readFileSync(new URL("../ui/logs.css", import.meta.url), "utf8");
      const row = renderToStaticMarkup(
        <LogRow line={{ at: 0, level: "info", source: SOURCE, message: MESSAGE }} />,
      );
      const html = `<style>:root{--matter-font-mono:monospace}body{margin:0}.devices-log-line{content-visibility:visible}${css}</style><section class="devices-logs"><div class="devices-logs-lines" role="log">${row}</div></section>`;
      const measure = `(() => [320,700].map(width => {
      const pane = document.querySelector('section'); pane.style.width = width+'px';
      const spans = [...document.querySelectorAll('span')];
      const message = spans.find(el => el.textContent === ${JSON.stringify(MESSAGE)});
      const source = spans.find(el => el.textContent === ${JSON.stringify(SOURCE)});
      const m = message.getBoundingClientRect(), s = source.getBoundingClientRect();
      return { width: m.width, top: m.top, sourceTop: s.top, overflow: pane.scrollWidth > pane.clientWidth, message: message.textContent };
    }))()`;
      const main = join(folder, "layout.cjs");
      writeFileSync(
        main,
        `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(folder, "home"))});
app.whenReady().then(async()=>{try{
const win=new BrowserWindow({show:false,width:1000,height:800,webPreferences:{backgroundThrottling:false}});
await win.loadURL('data:text/html,'+encodeURIComponent(${JSON.stringify(html)}));
require('node:fs').writeFileSync(${JSON.stringify(join(folder, "geometry.json"))},JSON.stringify(await win.webContents.executeJavaScript(${JSON.stringify(measure)})));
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
      const [narrow, wide] = JSON.parse(readFileSync(join(folder, "geometry.json"), "utf8")) as {
        width: number;
        top: number;
        sourceTop: number;
        overflow: boolean;
        message: string;
      }[];
      expect(narrow?.top).toBeGreaterThan(narrow?.sourceTop ?? 0);
      expect(narrow?.width).toBeGreaterThan(280);
      expect(wide?.top).toBe(wide?.sourceTop);
      for (const layout of [narrow, wide]) {
        expect(layout?.overflow).toBe(false);
        expect(layout?.message).toBe(MESSAGE);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }),
);
