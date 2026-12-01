// A ready device's live screen in its frame: what's said over it, and a file dropped on it.
import { DeviceScreen, displayScreen, useDeviceClient } from "@expo/hub-client";
import type { QuarkClient } from "@matter/sdk/window";
import { useCall } from "@matter/sdk/window";
import { Button, ListState, ProblemNotice } from "@matter/ui";
import { type DragEvent, type ReactNode, useEffect, useState } from "react";
import { COPY_PLACE, installable } from "../src/device-actions.js";
import type { Screen as DeviceScreenOf } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { DeviceBox } from "./Frame.js";
import { useElsewhere, type View } from "./here.js";
import { type LogsControl, logApp } from "./logs.js";
import type { Sizing } from "./Resize.js";
import { frameShape, reportShape, screenShape } from "./shape.js";
import { Toolbar } from "./Toolbar.js";
import { type Input, takeOverInput } from "./take-over.js";
import type { ToolsInput } from "./tools.js";
import { useFleeting } from "./use-fleeting.js";
import { useWheelHint } from "./use-wheel-hint.js";
import "./live.css";

type Platform = DeviceScreenOf["platform"];
type ScreenStatus = ReturnType<typeof useDeviceClient>["status"];

interface LiveProps {
  id: string;
  /** Its name, which names its group, and its screen. */
  name: string;
  platform: Platform;
  phone: boolean;
  tablet: boolean;
  appearanceReady: boolean;
  /** An agent's command runs on it: the person's first input takes it over. */
  agent: boolean;
  /** The person took it over from an agent: Resume gives it back. */
  held: boolean;
  placeRef: (element: HTMLElement | null) => void;
  /** Its size and its handle, where the person sizes it. */
  sizing: Sizing | undefined;
  logs: LogsControl;
  client: QuarkClient;
  /** Stop, for a device Devices started. */
  stop: ToolsInput["stop"];
  /** Its name and who has it or its system, under it. */
  caption: ReactNode;
  /** The device's own failure, from starting or stopping it. */
  problem: ReactNode;
  /** The way to the device view, which the screen and the tools through it
   * go by; none while it isn't ready. */
  view: View | undefined;
  /** Drawn in the screen's place while the device view isn't ready. */
  instead?: ReactNode;
}

/** The live screen in its frame, with the toolbar beside it. */
export function Live({
  agent,
  held,
  placeRef,
  sizing,
  caption,
  logs,
  stop,
  problem,
  tablet,
  view,
  instead,
  ...shown
}: LiveProps) {
  const device = useDeviceClient();
  const shape = useShape(shown.id, device.screen, tablet);
  useFrontApp(device.foregroundApp, logs);
  const takeOver = useTakeOver(shown.id, agent);
  const viewed = view?.kind === "ready";
  return (
    <DeviceBox
      shape={shape}
      agent={agent}
      placeRef={placeRef}
      sizing={sizing}
      device={shown.id}
      name={shown.name}
      caption={caption}
      toolbar={
        <Toolbar
          {...shown}
          live={device.status === "streaming"}
          held={held}
          logs={logs}
          stop={stop}
          fit={sizing?.size === undefined ? undefined : sizing.fit}
          input={takeOver}
          viewed={viewed}
        />
      }
    >
      {instead ?? <Screen {...shown} view={view} problem={problem} input={takeOver} />}
    </DeviceBox>
  );
}

/** The shape its screen reports; until it reports one, the shape it last
 * reported, else its kind's. */
function useShape(
  id: string,
  screen: ReturnType<typeof useDeviceClient>["screen"],
  tablet: boolean,
) {
  const now = screenShape(displayScreen(screen));
  useEffect(() => {
    if (now !== undefined) reportShape(id, now);
  }, [id, now]);
  return frameShape(id, tablet, now);
}

/** The person's first input on a device agents drive takes it over: their
 * commands there end, and their next are refused until it's given back. */
function useTakeOver(id: string, agent: boolean): Input {
  const taking = useCall(devicesService.takeOver);
  return takeOverInput(agent, () => {
    if (!taking.busy) void taking.run({ id });
  });
}

/** The Logs panel narrows to the app on screen. Out of view the client says
 * none, which isn't another app, so the last one stands. */
function useFrontApp(
  front: ReturnType<typeof useDeviceClient>["foregroundApp"],
  logs: LogsControl,
) {
  const frontId = front?.id;
  const frontLabel = front?.label;
  const { open: logsOpen, onApp } = logs;
  useEffect(() => {
    if (logsOpen && frontId) onApp(logApp({ id: frontId, label: frontLabel }));
  }, [logsOpen, frontId, frontLabel, onApp]);
}

/** A file dropped on the screen: an app is installed, any other file copied,
 * the first of a drop of several. */
function useDrop(id: string, platform: Platform, client: QuarkClient) {
  const installing = useCall(devicesService.install);
  const copying = useCall(devicesService.copyFile);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useFleeting<string>(4000);
  // A file has a path only where the person is at the computer.
  const elsewhere = useElsewhere();
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    const path = !elsewhere && file && client.pathOf(file);
    if (!path) return;
    if (installable(platform, path))
      void installing
        .run({ id, path })
        .then((done) => done.ok && setNote(`Installed ${done.value.installed}`));
    else
      void copying
        .run({ id, path })
        .then((done) => done.ok && setNote(`Copied ${done.value.name} to ${done.value.place}`));
  };
  const hint = elsewhere
    ? `Drop files on it in Matter on ${elsewhere}`
    : platform === "android"
      ? `Drop an .apk to install it, or a file to copy it to ${COPY_PLACE.android}`
      : `Drop an .app to install it, or a file to copy it to ${COPY_PLACE.ios}`;
  return {
    drop,
    dragging,
    setDragging,
    note,
    problems: [installing.problem, copying.problem].filter((problem) => problem !== undefined),
    /** What shows over the screen while a drop hovers or runs. */
    over: installing.busy ? "Installing…" : copying.busy ? "Copying…" : dragging ? hint : undefined,
  };
}

/** The screen itself, which takes a dropped app to install or file to copy. */
function Screen({
  id,
  name,
  platform,
  phone,
  client,
  problem,
  input,
  view,
}: {
  id: string;
  name: string;
  platform: Platform;
  phone: boolean;
  client: QuarkClient;
  problem: ReactNode;
  input: Input;
  view: View | undefined;
}) {
  const device = useDeviceClient();
  const dropped = useDrop(id, platform, client);
  const wheel = useWheelHint(platform);
  return (
    <section
      // Where its screen doesn't show it takes no device input, so it takes
      // nothing over from an agent either.
      {...(view?.kind === "ready" ? input : {})}
      onWheel={wheel.onWheel}
      aria-label={`${name}'s screen`}
      className="devices-frame"
      data-dragging={dropped.dragging || undefined}
      onDragOver={(event) => {
        event.preventDefault();
        dropped.setDragging(true);
      }}
      onDragLeave={() => dropped.setDragging(false)}
      onDrop={dropped.drop}
    >
      <div className="devices-glass">
        {view?.kind === "opening" ? (
          <div className="devices-over">
            <ListState tone="loading">Getting the screen…</ListState>
          </div>
        ) : view?.kind === "away" ? (
          <Away why={view.why} />
        ) : (
          <>
            <DeviceScreen client={device} />
            <Over status={device.status} framed={device.framePresented} phone={phone} />
          </>
        )}
        {dropped.over && (
          <p className="devices-over" data-drop>
            {dropped.over}
          </p>
        )}
        {/* Over the screen's foot and its overlays, so neither a note changes the device's size nor a
            stream's trouble hides one; taps pass through. */}
        <div className="devices-notes">
          {problem}
          {dropped.problems.map((each) => (
            <ProblemNotice key={each.code} className="devices-note" problem={each} />
          ))}
          {dropped.note && (
            <p className="devices-note" role="status">
              {dropped.note}
            </p>
          )}
          {wheel.note && (
            <p className="devices-note" role="status">
              {wheel.note}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** In the screen's place where its device view isn't reached from here: where
 * it shows, and why not here, where something failed. */
function Away({ why }: Pick<Extract<View, { kind: "away" }>, "why">) {
  const elsewhere = useElsewhere();
  return (
    <div className="devices-over">
      <p>Its screen shows in Matter on {elsewhere}.</p>
      {why && (
        <>
          <p role="alert">{why.said}</p>
          <Button size="sm" onClick={why.again}>
            Try again
          </Button>
        </>
      )}
    </div>
  );
}

/** What covers the screen while its picture isn't coming: the client's own
 * status, in the person's words. */
function Over({
  status,
  framed,
  phone,
}: {
  status: ScreenStatus;
  /** The client has drawn a picture of this screen. */
  framed: boolean;
  phone: boolean;
}) {
  // The screen client's own words are a developer's: the person gets plain ones.
  if (status === "error")
    return (
      <p role="alert" className="devices-over">
        The screen isn't coming through. Stop the device and start it again, or reconnect it.
      </p>
    );
  // On, with no picture yet: until the first one comes, whatever the client is doing.
  if (!framed)
    return (
      <div className="devices-over">
        <p>Connecting…</p>
        {/* A phone whose screen is off sends no picture until it wakes. */}
        {phone && <p className="devices-over-hint">If its screen is off, press Power.</p>}
      </div>
    );
  return null;
}
