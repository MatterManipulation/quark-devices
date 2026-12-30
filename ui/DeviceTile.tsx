// A device in a phone's list: its own screen in its own proportions, with its
// name and how it stands under it. The picture is a page's too (pictures.ts).
import { useCall, useComputer } from "@matter/sdk/window";
import { Working } from "@matter/ui";
import { type CSSProperties, useEffect, useState } from "react";
import { type Device, type DevicesState, devicesService } from "../src/service.js";
import { AgentMark, Icon } from "./icons.js";
import {
  dropPicture,
  inTurn,
  isFresh,
  keepSmall,
  setAside,
  usePicture,
  usePictureKey,
} from "./pictures.js";
import { frameShape } from "./shape.js";
import { drawSmall } from "./small.js";
import { WAITING } from "./stage.js";
import { useVisible } from "./use-visible.js";
import "./tile.css";

/** How a device stands, for its tile: one still booting has no screen of its own yet. */
function standing(device: Device): "on" | "off" | "moving" | "needs" {
  switch (device.state) {
    case "ready":
      return device.screen.platform === "android" && device.screen.booting ? "moving" : "on";
    case "off":
      return "off";
    case "starting":
    case "stopping":
      return "moving";
    default:
      return "needs";
  }
}

/** Device `id`'s screen, small, while it is on: taken as the tile comes into
 * sight and as the device turns on, and again only then. */
function useScreen(id: string, on: boolean, visible: boolean) {
  const { run } = useCall(devicesService.glance);
  const computer = useComputer();
  const key = usePictureKey(id);
  const picture = usePicture(key);
  useEffect(() => {
    if (!on) setAside(key);
  }, [on, key]);
  const from = computer?.on ?? "";
  // One away can't be asked: it is as it comes back.
  const wanted = on && visible && computer?.reached !== false;
  useEffect(() => {
    if (!wanted) return;
    let left = false;
    inTurn(from, async () => {
      if (left || isFresh(key)) return;
      const glance = await run({ id });
      const small = glance.ok
        ? await drawSmall(`data:image/png;base64,${glance.value.png}`).catch(() => undefined)
        : undefined;
      // Its page took one meanwhile, whole.
      if (isFresh(key)) return;
      if (small) keepSmall(key, small);
      else if (glance.ok || "problem" in glance) dropPicture(key);
    });
    return () => {
      left = true;
    };
  }, [wanted, from, key, id, run]);
  return { key, url: on ? picture?.small?.url : undefined };
}

export function DeviceTile({
  device,
  driver,
  current,
  system,
  choose,
}: {
  device: Device;
  driver: DevicesState["drivers"][string] | undefined;
  current: boolean;
  /** Its system is said here, where no heading says it. */
  system: boolean;
  choose: (id: string) => void;
}) {
  const [place, setPlace] = useState<Element | null>(null);
  const stands = standing(device);
  const screen = useScreen(device.id, stands === "on", useVisible(place, false));
  const said =
    stands === "moving"
      ? WAITING[device.state === "stopping" ? "stopping" : "starting"]
      : stands === "needs"
        ? "Needs you"
        : driver
          ? driver === "agents"
            ? "An agent is using it"
            : "You took over"
          : [stands === "on" ? "On" : "Off", system && device.detail].filter(Boolean).join(" · ");
  const shape = { "--devices-shape": frameShape(screen.key, device.tablet) } as CSSProperties;
  return (
    <button
      type="button"
      className="devices-tile"
      aria-current={current || undefined}
      data-stands={stands}
      onClick={() => choose(device.id)}
    >
      <span className="devices-tile-place" ref={setPlace} aria-hidden="true">
        <span className="devices-tile-screen" style={shape}>
          {screen.url && <img src={screen.url} alt="" />}
          {stands === "moving" && <Working />}
          {stands === "needs" && <Icon name="warn" size={28} />}
          {driver === "agents" && (
            <span className="devices-tile-agent">
              <AgentMark label="" />
            </span>
          )}
        </span>
      </span>
      <span className="devices-tile-name">{device.name}</span>
      <span className="devices-tile-said">{said}</span>
    </button>
  );
}
