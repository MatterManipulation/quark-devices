// A device in a phone's list: its own screen in its own proportions, with its
// name and how it stands under it. The picture is a page's too (pictures.ts).
import { useCall } from "@matter/sdk/window";
import { Working } from "@matter/ui";
import { type CSSProperties, useEffect, useState } from "react";
import { type Device, type DevicesState, devicesService } from "../src/service.js";
import { AgentMark, Icon } from "./icons.js";
import {
  dropPicture,
  inTurn,
  isFresh,
  keepPicture,
  keepSmall,
  setAside,
  usePicture,
  usePictureKey,
} from "./pictures.js";
import { frameShape, reportShape } from "./shape.js";
import { drawSmall } from "./small.js";
import { WAITING } from "./stage.js";
import { useVisible } from "./use-visible.js";
import "./tile.css";

/** The link that shows a file of the window's computer. */
export type FileUrl = (path: string) => string;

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
function useScreen(id: string, on: boolean, visible: boolean, fileUrl: FileUrl | undefined) {
  const { run } = useCall(devicesService.takeScreenshot);
  const key = usePictureKey(id);
  const picture = usePicture(key);
  useEffect(() => {
    if (!on) setAside(key);
  }, [on, key]);
  const wanted = on && visible && fileUrl !== undefined;
  useEffect(() => {
    if (!wanted) return;
    let left = false;
    inTurn(async () => {
      if (left || isFresh(key)) return;
      const shot = await run({ id });
      if (shot.ok) keepPicture(key, shot.value.path);
      else if ("problem" in shot) dropPicture(key);
    });
    return () => {
      left = true;
    };
  }, [wanted, key, id, run]);
  // The page's last as well as its own.
  const path = wanted && picture?.at && picture.small?.of !== picture.path && picture.path;
  const url = path && fileUrl?.(path);
  useEffect(() => {
    if (!path || !url) return;
    void drawSmall(url).then(
      (small) => {
        reportShape(key, small.shape);
        keepSmall(key, path, small);
      },
      () => dropPicture(key),
    );
  }, [key, path, url]);
  return { key, url: on ? picture?.small?.url : undefined };
}

export function DeviceTile({
  device,
  driver,
  current,
  system,
  fileUrl,
  choose,
}: {
  device: Device;
  driver: DevicesState["drivers"][string] | undefined;
  current: boolean;
  /** Its system is said here, where no heading says it. */
  system: boolean;
  /** None for another computer's, whose files this window can't show. */
  fileUrl: FileUrl | undefined;
  choose: (id: string) => void;
}) {
  const [place, setPlace] = useState<Element | null>(null);
  const stands = standing(device);
  const screen = useScreen(device.id, stands === "on", useVisible(place, false), fileUrl);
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
