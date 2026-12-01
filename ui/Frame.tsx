// A device's place on the stage and the frame in it, shared by live screens,
// devices that wait, and the empty frames that say what to do.
import type { CSSProperties, ReactNode } from "react";
import { LEAST, MOST } from "../src/size.js";
import { ResizeHandle, type Sizing } from "./Resize.js";
import { PHONE } from "./shape.js";
import "./stage.css";

/** A device's place on the stage: as large as the stage allows at its screen's
 * own shape, whichever way it's turned. A device's place is one group, named
 * for it, with nothing drawn round it: its toolbar in a pill at its side and
 * its name under it, so its controls read as its own beside the next device's.
 * Every place shares one height (stage.css), but one the person sized
 * (`sizing`), which has the handle at its lower corner. */
export function DeviceBox({
  shape,
  name,
  caption,
  toolbar,
  agent = false,
  placeRef,
  device,
  sizing,
  children,
}: {
  /** Its screen's shape, width over height (shape.ts). */
  shape: number;
  /** The device's own id, on its place, so a press can be checked against it. */
  device?: string;
  /** The device's name, which names its place's group. */
  name?: string;
  /** What it says under it whichever way it's turned: its name, and who has it or its system. */
  caption?: ReactNode;
  toolbar?: ReactNode;
  /** An agent is using it: its edge takes Matter's accent. */
  agent?: boolean;
  placeRef?: (element: HTMLElement | null) => void;
  /** Its size and its handle: without one it fits its window, as a held device does. */
  sizing?: Sizing | undefined;
  children: ReactNode;
}) {
  const size = sizing?.size;
  return (
    <fieldset
      ref={placeRef}
      className="devices-place"
      aria-label={name}
      data-device={device}
      data-agent={agent || undefined}
      data-sized={size !== undefined || undefined}
      style={
        {
          "--devices-ratio": shape,
          "--devices-least": `${LEAST}px`,
          "--devices-most": `${MOST}px`,
          "--devices-size": size === undefined ? undefined : `${size}px`,
        } as CSSProperties
      }
    >
      <div className="devices-device">
        {children}
        {toolbar}
        {caption}
        {sizing && <ResizeHandle shape={shape} sizing={sizing} />}
      </div>
    </fieldset>
  );
}

/** An empty frame in a place of its own, saying what to do. */
export function EmptyFrame({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <DeviceBox shape={PHONE}>
      <div className="devices-frame" data-empty>
        <div className="devices-glass">
          <div className="devices-inside">
            <h1>{title}</h1>
            {children}
          </div>
        </div>
      </div>
    </DeviceBox>
  );
}
