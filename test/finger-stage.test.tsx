// The stage under a finger, laid out in Electron with touch emulated, without
// Matter or a device: the real places, stage.css and toolbar.css. A finger
// finds nothing by hovering, so the corner's handle is in sight, and every
// press is a 40 px target; with a mouse, both are as they were.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { renderToStaticMarkup } from "react-dom/server";
import { DeviceBox } from "../ui/Frame.js";

/** One phone on a phone's stage, its toolbar three tools tall. */
const STAGE = renderToStaticMarkup(
  <main className="devices-main">
    <div className="devices-stage">
      <DeviceBox
        shape={1179 / 2556}
        name="Phone"
        sizing={undefined}
        toolbar={
          <div className="devices-toolbar">
            {["Home", "Back", "Take screenshot"].map((label) => (
              <button
                key={label}
                type="button"
                className="devices-tool-toggle"
                data-icon-only=""
                aria-label={label}
              />
            ))}
          </div>
        }
        caption={<div className="devices-name">Phone</div>}
      >
        <section className="devices-frame">
          <div className="devices-glass" />
        </section>
      </DeviceBox>
    </div>
  </main>,
);

/** The list's own presses, in a drawer beside the stage. */
const LIST = `<nav class="devices-list" style="position:fixed;left:0;top:0;width:248px"><section class="devices-section"><button type="button" class="devices-quiet-link">Connect a phone over Wi-Fi or USB</button><details class="devices-tablets"><summary>iPads</summary></details></section></nav><section class="devices-none-kind" style="position:fixed;left:0;top:200px;width:248px"><button type="button" class="devices-quiet-link" id="stage-connect">Connect a phone over Wi-Fi or USB</button></section>`;

interface Drawn {
  readonly coarse: boolean;
  readonly rail: number;
  readonly tools: { w: number; h: number; inside: boolean }[];
  readonly pillGap: number;
  readonly grip: { opacity: number; across: number; clear: number };
  /** The list's Connect a phone and the iPads' fold, how high. */
  readonly list: { connect: number; tablets: number; stageConnect: number };
}

/** The stage as drawn at 360 by 700, under a finger when `finger`. */
function draw(finger: boolean): Drawn {
  const folder = mkdtempSync(join(tmpdir(), "devices-finger-stage-"));
  try {
    const css = ["window.css", "stage.css", "toolbar.css", "list.css", "none.css"]
      .map((file) => readFileSync(new URL(`../ui/${file}`, import.meta.url), "utf8"))
      .join("\n");
    // Matter's page draws every box border-box (its tokens.css).
    const html = `<style>*{box-sizing:border-box}body{margin:0}html,body{height:100%}#host{position:fixed;inset:0;width:360px;height:700px;display:flex;flex-direction:column}${css}</style><div id="host">${STAGE}</div>${LIST}`;
    const measure = `(() => {
      const device = document.querySelector(".devices-device");
      const d = device.getBoundingClientRect(), g = device.querySelector(".devices-glass").getBoundingClientRect();
      const rail = device.querySelector(".devices-toolbar"), p = rail.getBoundingClientRect();
      const tools = [...rail.querySelectorAll(".devices-tool-toggle")].map((tool) => {
        const t = tool.getBoundingClientRect();
        return { w: t.width, h: t.height, inside: t.left >= p.left - 0.5 && t.right <= p.right + 0.5 };
      });
      // The handle as its rule draws it at the device's corner, the pointer away.
      const handle = device.appendChild(Object.assign(document.createElement("div"), { className: "devices-resize" }));
      const h = handle.getBoundingClientRect();
      const r = parseFloat(getComputedStyle(device.querySelector(".devices-glass")).borderBottomRightRadius);
      const far = Math.hypot((h.left + h.right) / 2 - (g.right - r), (h.top + h.bottom) / 2 - (g.bottom - r));
      return { coarse: matchMedia("(pointer: coarse)").matches, rail: p.width, tools, pillGap: p.left - d.right,
        grip: { opacity: parseFloat(getComputedStyle(handle).opacity), across: h.width, clear: far - h.width / 2 - r },
        list: { connect: document.querySelector(".devices-list .devices-quiet-link").getBoundingClientRect().height,
          tablets: document.querySelector(".devices-tablets summary").getBoundingClientRect().height,
          stageConnect: document.getElementById("stage-connect").getBoundingClientRect().height } };
    })()`;
    const main = join(folder, "finger.cjs");
    writeFileSync(
      main,
      `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(folder, "home"))});
// A mouse whatever this computer has: on a tablet the page would find a finger.
if(!${finger})app.commandLine.appendSwitch('blink-settings','primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2');
// A run that stalls ends, failed, rather than holding the suite.
setTimeout(()=>app.exit(2),60000).unref();
app.whenReady().then(async()=>{try{
const win=new BrowserWindow({show:false,width:400,height:760,webPreferences:{backgroundThrottling:false}});
await win.loadURL('data:text/html,'+encodeURIComponent(${JSON.stringify(html)}));
if(${finger}){win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});}
require('node:fs').writeFileSync(${JSON.stringify(join(folder, "drawn.json"))},JSON.stringify(await win.webContents.executeJavaScript(${JSON.stringify(measure)})));
}catch(error){console.error(error);process.exitCode=1;}finally{app.quit();}});`,
    );
    const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
    const electron = [process.execPath, "--no-sandbox", "--disable-gpu", main];
    const ran =
      process.platform === "linux"
        ? spawnSync("xvfb-run", ["-a", "-s", "-screen 0 800x900x24 -noreset", ...electron], {
            env,
            encoding: "utf8",
          })
        : spawnSync(process.execPath, electron.slice(1), { env, encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(0);
    return JSON.parse(readFileSync(join(folder, "drawn.json"), "utf8")) as Drawn;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

it.live(
  "under a finger, the handle is in sight, and every tool, the handle and the list's links are 40 px targets",
  () =>
    Effect.sync(() => {
      const drawn = draw(true);
      expect(drawn.coarse).toBe(true);
      expect(drawn.rail).toBe(52);
      for (const tool of drawn.tools) expect(tool).toEqual({ w: 40, h: 40, inside: true });
      expect(drawn.pillGap).toBeCloseTo(12, 0);
      expect(drawn.grip.opacity).toBe(1);
      expect(drawn.grip.across).toBe(40);
      expect(drawn.list.connect).toBeGreaterThanOrEqual(40);
      expect(drawn.list.tablets).toBeGreaterThanOrEqual(40);
      // The stage's own Connect a phone, with the drawer closed.
      expect(drawn.list.stageConnect).toBeGreaterThanOrEqual(40);
      // Its round takes no press meant for the screen.
      expect(drawn.grip.clear).toBeGreaterThanOrEqual(-0.5);
    }),
);

it.live("with a mouse, the rail, its tools and the handle are as they were", () =>
  Effect.sync(() => {
    const drawn = draw(false);
    expect(drawn.coarse).toBe(false);
    expect(drawn.rail).toBe(40);
    expect(drawn.pillGap).toBeCloseTo(12, 0);
    // Hidden until the pointer reaches for the device, 28 across, clear of the screen.
    expect(drawn.grip.opacity).toBe(0);
    expect(drawn.grip.across).toBe(28);
    expect(drawn.list.connect).toBeLessThan(40);
    expect(drawn.grip.clear).toBeGreaterThanOrEqual(0);
  }),
);
