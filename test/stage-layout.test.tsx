// The stage's row rule laid out in Electron, without Matter or a device: the
// real places and stage.css, at the sizes a window gives Devices.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { renderToStaticMarkup } from "react-dom/server";
import { LEAST, MOST } from "../src/size.js";
import { DeviceBox } from "../ui/Frame.js";

const IPHONE = 1179 / 2556;
const IPAD = 1668 / 2388;
const LYING = 2556 / 1179;

/** A stage of devices at these screen shapes, each fitting its window, with
 * its toolbar's pill as tall as a column of eight tools and its name under it. */
const stage = (shapes: readonly number[]) =>
  renderToStaticMarkup(
    <main className="devices-main">
      <div className="devices-stage">
        {shapes.map((shape, at) => (
          <DeviceBox
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list
            key={at}
            shape={shape}
            name={`Device ${at}`}
            sizing={undefined}
            toolbar={<div className="devices-toolbar" style={{ height: 120 }} />}
            caption={
              <div className="devices-name">
                <span className="devices-name-title">{`Device ${at}`}</span>
                <span className="devices-name-detail">iOS 27.2</span>
              </div>
            }
          >
            <section className="devices-frame">
              <div className="devices-glass" />
            </section>
          </DeviceBox>
        ))}
      </div>
    </main>,
  );

const SCENES = {
  phone: stage([IPHONE]),
  two: stage([IPHONE, IPHONE]),
  three: stage([IPHONE, IPHONE, IPHONE]),
  tablet: stage([IPHONE, IPAD]),
  lying: stage([LYING]),
  sized: stage([IPHONE]),
};
/** A sized phone in the Mac's stage: the last size that drew there, the first
 * that went to nothing, past the window, and the largest. */
const UNSTRETCHED = [732, 733, 900, 1200];
const SIZES = [
  [1400, 900],
  [990, 570],
  [700, 420],
  [480, 800],
  [360, 520],
  // Short panes: a 980 by 680 window stacked (measured there), and smaller still.
  [396, 268],
  [300, 200],
] as const;
/** Under this, a stage is shorter than one device at its least with its name. */
const SHORT = 340;

interface Drawn {
  readonly scene: string;
  readonly width: number;
  readonly height: number;
  readonly stage: { w: number; h: number; scrollW: number; scrollH: number };
  readonly devices: {
    long: number;
    w: number;
    h: number;
    glassW: number;
    glassH: number;
    /** Its pill's gap from its side, and how far its middle is from the device's. */
    pill: { gap: number; off: number };
    /** Its name's sides past the device's (≤ 0 inside), and its gap under it. */
    name: { left: number; right: number; gap: number };
    /** Its handle: how far its round is from the screen's round corner, and its area. */
    grip: { clear: number; area: number };
    inset: number[];
    frameRadius: number;
    glassRadius: number;
  }[];
}

/** Each scene at each window size, and a phone the person sized at `sized`, as laid out. */
function draw(sized: readonly number[]): Drawn[] {
  const folder = mkdtempSync(join(tmpdir(), "devices-stage-layout-"));
  try {
    const css = ["window.css", "stage.css", "toolbar.css"]
      .map((file) => readFileSync(new URL(`../ui/${file}`, import.meta.url), "utf8"))
      .join("\n");
    // Matter's page draws every box border-box (its tokens.css).
    const html = `<style>*{box-sizing:border-box}body{margin:0}html,body{height:100%}#host{position:fixed;inset:0;display:flex;flex-direction:column}${css}</style><div id="host"></div>`;
    const measure = `(async () => {
      const scenes = ${JSON.stringify(SCENES)};
      const host = document.getElementById("host");
      const out = [];
      const one = (scene, width, height, size, unstretched) => {
        host.style.width = width + "px"; host.style.height = height + "px";
        host.innerHTML = scenes[scene];
        if (unstretched) host.querySelector(".devices-stage").style.alignItems = "flex-start";
        if (size) {
          const place = host.querySelector(".devices-place");
          place.dataset.sized = "true";
          place.style.setProperty("--devices-size", size + "px");
        }
        const stage = host.querySelector(".devices-stage");
        const devices = [...host.querySelectorAll(".devices-device")].map((device) => {
          const d = device.getBoundingClientRect(), g = device.querySelector(".devices-glass").getBoundingClientRect();
          const p = device.querySelector(".devices-toolbar").getBoundingClientRect(), n = device.querySelector(".devices-name").getBoundingClientRect();
          return { long: Math.max(d.width, d.height), w: d.width, h: d.height, glassW: g.width, glassH: g.height,
            inset: [g.left - d.left, g.top - d.top, d.right - g.right, d.bottom - g.bottom],
            frameRadius: parseFloat(getComputedStyle(device.querySelector(".devices-frame")).borderTopLeftRadius),
            glassRadius: parseFloat(getComputedStyle(device.querySelector(".devices-glass")).borderTopLeftRadius),
            pill: { gap: p.left - d.right, off: (p.top + p.bottom) / 2 - (d.top + d.bottom) / 2 },
            name: { left: d.left - n.left, right: n.right - d.right, gap: n.top - d.bottom },
            grip: (() => {
              // The handle as its rule draws it at the device's corner.
              const h = device.appendChild(Object.assign(document.createElement("div"), { className: "devices-resize" })).getBoundingClientRect();
              const r = parseFloat(getComputedStyle(device.querySelector(".devices-glass")).borderBottomRightRadius);
              const far = Math.hypot((h.left + h.right) / 2 - (g.right - r), (h.top + h.bottom) / 2 - (g.bottom - r));
              return { clear: far - h.width / 2 - r, area: Math.PI * (h.width / 2) ** 2 };
            })() };
        });
        return { scene, width, height, stage: { w: stage.clientWidth, h: stage.clientHeight, scrollW: stage.scrollWidth, scrollH: stage.scrollHeight }, devices };
      };
      for (const [width, height] of ${JSON.stringify(SIZES)})
        for (const scene of ["phone", "two", "three", "tablet", "lying"]) {
          out.push(one(scene, width, height));
          // Shorter than a device at its least, a row may stop stretching its
          // places, as Chromium did in a stacked pane: each still draws whole.
          if (height < ${SHORT}) out.push(one(scene, width, height, undefined, true));
        }
      for (const size of ${JSON.stringify(sized)})
        out.push({ ...one("sized", 990, 570, size), scene: "sized " + size });
      // The Mac's stage, 1126 by 829 inside its padding, whose row leaves a sized
      // place unstretched once its minimum reaches the row's 785 px: 733 on.
      for (const size of ${JSON.stringify(UNSTRETCHED)})
        out.push({ ...one("sized", 1126, 829, size, true), scene: "unstretched " + size });
      return out;
    })()`;
    const main = join(folder, "layout.cjs");
    writeFileSync(
      main,
      `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(folder, "home"))});
app.whenReady().then(async()=>{try{
const win=new BrowserWindow({show:false,width:1500,height:1000,webPreferences:{backgroundThrottling:false}});
await win.loadURL('data:text/html,'+encodeURIComponent(${JSON.stringify(html)}));
require('node:fs').writeFileSync(${JSON.stringify(join(folder, "geometry.json"))},JSON.stringify(await win.webContents.executeJavaScript(${JSON.stringify(measure)})));
}catch(error){console.error(error);process.exitCode=1;}finally{app.quit();}});`,
    );
    const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env;
    const electron = [process.execPath, "--no-sandbox", "--disable-gpu", main];
    const ran =
      process.platform === "linux"
        ? spawnSync("xvfb-run", ["-a", "-s", "-screen 0 1600x1200x24 -noreset", ...electron], {
            env,
            encoding: "utf8",
          })
        : spawnSync(process.execPath, electron.slice(1), { env, encoding: "utf8" });
    expect(ran.status, ran.stderr).toBe(0);
    return JSON.parse(readFileSync(join(folder, "geometry.json"), "utf8")) as Drawn[];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const SHAPES: Record<string, readonly number[]> = {
  phone: [IPHONE],
  two: [IPHONE, IPHONE],
  three: [IPHONE, IPHONE, IPHONE],
  tablet: [IPHONE, IPAD],
  lying: [LYING],
  sized: [IPHONE],
  unstretched: [IPHONE],
};
const near = (a: number, b: number) => Math.abs(a - b) <= 1;

it.live(
  "every device fits its window at its screen's shape, down to its least, and a person's size is its long side",
  () =>
    Effect.sync(() => {
      const drawn = draw([300, 600, 1000]);
      for (const { scene, width, height, stage, devices } of drawn) {
        const at = `${scene} at ${width}×${height}`;
        const shapes = SHAPES[scene.split(" ")[0] ?? ""] ?? [];
        expect(devices, at).toHaveLength(shapes.length);
        devices.forEach((device, index) => {
          // Four pixels of body on each side, with concentric corners.
          for (const inset of device.inset) expect(inset, at).toBeCloseTo(4, 1);
          expect(device.frameRadius - device.glassRadius, at).toBe(4);
          // The glass is the screen's shape at every size, so a press lands where it's made.
          expect(device.glassW / device.glassH, at).toBeCloseTo(shapes[index] ?? 0, 2);
          expect(device.long, at).toBeGreaterThanOrEqual(LEAST - 1);
          // Its pill a small gap from its side, centred on it; its name right
          // under it and never wider than it.
          expect(device.pill.gap, at).toBeCloseTo(12, 0);
          expect(Math.abs(device.pill.off), at).toBeLessThanOrEqual(1);
          expect(device.name.left, at).toBeLessThanOrEqual(0);
          expect(device.name.right, at).toBeLessThanOrEqual(0);
          expect(device.name.gap, at).toBeCloseTo(0, 0);
          // Its handle's round takes no press meant for the screen, and is no
          // smaller a target than the 24 px square it replaced.
          expect(device.grip.clear, at).toBeGreaterThanOrEqual(0);
          expect(device.grip.area, at).toBeGreaterThanOrEqual(24 * 24);
          if (!/^(sized|unstretched)/.test(scene))
            expect(device.long, at).toBeLessThanOrEqual(MOST + 1);
        });
        // Side by side, every screen in a row is the same height.
        const heights = devices.map((device) => device.glassH);
        expect(Math.max(...heights) - Math.min(...heights), at).toBeLessThanOrEqual(1);
        if (/^(sized|unstretched)/.test(scene)) continue;
        // The whole of one device, its pill and its name show in every window
        // here; a row of two or three scrolls sideways only at their least.
        const scrolls = stage.scrollW > stage.w + 1 || stage.scrollH > stage.h + 1;
        if (devices.length === 1 && height >= SHORT) expect(scrolls, at).toBe(false);
        if (scrolls) for (const device of devices) expect(near(device.long, LEAST), at).toBe(true);
      }
      // Three phones stand side by side, whole, from a quarter tile's 700 px up.
      for (const width of [1400, 990, 700]) {
        const three = drawn.find((each) => each.scene === "three" && each.width === width);
        expect(three?.stage.scrollW, `three at ${width}`).toBeLessThanOrEqual(
          (three?.stage.w ?? 0) + 1,
        );
      }
      // A quarter tile's main area draws a phone well above the old 450 px floor's need.
      const tile = drawn.find((each) => each.scene === "phone" && each.width === 700);
      expect(tile?.devices[0]?.long).toBeLessThan(450);
      // A sized place has a height of its own: a row that doesn't stretch it
      // (Chromium on a Mac, from 733 in its 829 px stage) still draws it whole.
      for (const size of UNSTRETCHED) {
        const drawnThere = drawn.find((each) => each.scene === `unstretched ${size}`);
        expect(near(drawnThere?.devices[0]?.long ?? 0, size), `unstretched ${size}`).toBe(true);
      }
      // The person's size is the device's long side, the stage scrolling past
      // its room: 570 less the stage's padding and the name under the device.
      for (const [size, scrolls] of [
        [300, false],
        [600, true],
        [1000, true],
      ] as const) {
        const sized = drawn.find((each) => each.scene === `sized ${size}`);
        expect(near(sized?.devices[0]?.long ?? 0, size), `sized ${size}`).toBe(true);
        expect((sized?.stage.scrollH ?? 0) > (sized?.stage.h ?? 0), `sized ${size}`).toBe(scrolls);
      }
    }),
);
