// The stage: every emulator and simulator that's on and the phone the person
// picked, side by side, each with its controls and its name, or the welcome
// when none is.
import { DeviceClientProvider } from "@expo/hub-client";
import type { QuarkClient } from "@matter/sdk/window";
import { useCall } from "@matter/sdk/window";
import { Button, ProblemNotice, useWindowInSight } from "@matter/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Device, DevicesState, Screen as ScreenOf, Sizes } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { DeviceBox, EmptyFrame } from "./Frame.js";
import { Guide, HelpView } from "./Guide.js";
import { useView, type View } from "./here.js";
import { AgentMark, Icon } from "./icons.js";
import { Live } from "./Live.js";
import type { LogsControl } from "./logs.js";
import { useSize } from "./Resize.js";
import { frameShape } from "./shape.js";
import { firstToStart, quietSides, type Sections, WAITING } from "./stage.js";
import { ToolButton } from "./Toolbar.js";

export type Problem = Parameters<typeof ProblemNotice>[0]["problem"];

/** The main area when nothing is picked: an empty frame, and the first
 * device to start. Connect a phone is the list's, beside it, said once. */
export function Welcome({
  devices,
  sections,
  starting,
  choose,
}: {
  devices: DevicesState["devices"];
  sections: Sections;
  starting: Starting;
  choose: (id: string) => void;
}) {
  const first = firstToStart(devices, quietSides(sections, devices).android);
  return (
    <div className="devices-stage" data-empty>
      <EmptyFrame title="Pick a device">
        <div className="devices-empty-actions">
          {first && !(first.kind === "emulator" && sections.emulators.state === "unavailable") && (
            <Button
              variant="primary"
              busy={starting.busy}
              onClick={() => {
                // Its frame takes the welcome's place, and shows the start.
                choose(first.id);
                starting.start(first.id);
              }}
            >
              Start {first.name}
            </Button>
          )}
        </div>
      </EmptyFrame>
    </div>
  );
}

/** The window's one Start: which device it began on, so its wait and its failure stay there. */
export interface Starting {
  start: (id: string) => void;
  busy: boolean;
  startedId: string | undefined;
  problem: Problem | undefined;
}

/** Every device the stage shows, side by side. */
export function StageRow({
  hidden,
  shown,
  logs,
  starting,
  sizes,
  ...rest
}: Omit<StageProps, "device" | "logs" | "starting" | "download" | "kept"> & {
  /** Another page covers the stage: its devices stay, with what runs on them. */
  hidden: boolean;
  shown: readonly Device[];
  logs: { openId: string | undefined } & Omit<LogsControl, "open">;
  starting: Starting;
  /** The size the person gave each device here, by its handle. Held in
   * another window there are none: a device fits its holder. */
  sizes: Sizes | undefined;
}) {
  return (
    <div className="devices-stage" hidden={hidden}>
      {shown.map((device) => (
        <Stage
          key={device.id}
          {...rest}
          device={device}
          kept={sizes && { size: sizes[device.id] }}
          download={
            device.id ===
            shown.find(
              (each) => each.kind === "emulator" && each.startable && each.state === "starting",
            )?.id
          }
          starting={{
            start: starting.start,
            // One Start at a time, so its failure stays with its own device.
            busy: starting.busy,
            pending: starting.busy && starting.startedId === device.id,
            problem: starting.startedId === device.id ? starting.problem : undefined,
          }}
          logs={{ open: logs.openId === device.id, toggle: logs.toggle, onApp: logs.onApp }}
        />
      ))}
    </div>
  );
}

/** Whether `element` shows: in a window the person can see (Matter says so),
 * and in view on the stage. Without a way to tell the second, it is. */
function useVisible(element: Element | null): boolean {
  const [inView, setInView] = useState(true);
  const windowInSight = useWindowInSight();
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last) setInView(last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return inView && windowInSight;
}

interface StageProps {
  device: Device;
  /** The size the person gave it, which they change by its handle; absent, it has none. */
  kept: { size: number | undefined } | undefined;
  /** Its name is under it: in the window, not where a holder's row already says it. */
  named: boolean;
  download: boolean;
  state: DevicesState;
  sections: Sections;
  starting: {
    start: (id: string) => void;
    busy: boolean;
    pending: boolean;
    problem: Problem | undefined;
  };
  retry: () => void;
  /** Where the window finds its place, to bring it into view. */
  place: (id: string, element: HTMLElement | null) => void;
  logs: LogsControl;
  client: QuarkClient;
}

/** Where a device's place on the stage is, to bring it into view, and whether
 * it is in view: out of view, its screen holds no stream or device reads. */
function usePlace(id: string, place: StageProps["place"]) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const placeRef = useCallback(
    (found: HTMLElement | null) => {
      setElement(found);
      place(id, found);
    },
    [place, id],
  );
  return { placeRef, visible: useVisible(element) };
}

/** A ready device's screen, streamed from the device view while it is in
 * view and the view is reached. */
function Streamed({
  screen,
  view,
  visible,
  children,
}: {
  screen: ScreenOf;
  view: View | undefined;
  visible: boolean;
  children: ReactNode;
}) {
  const reached = view?.kind === "ready" ? view : undefined;
  return (
    <DeviceClientProvider
      platform={screen.platform}
      options={{
        baseUrl: reached
          ? `${reached.url}/vendor/${screen.platform === "android" ? "serve-emu" : "serve-sim"}`
          : "",
        device: screen.platform === "android" ? screen.serial : screen.udid,
        streamMode: "h264",
        token: reached?.token ?? "",
        // Out of reach, no stream is asked for.
        enabled: visible && reached !== undefined,
      }}
    >
      {children}
    </DeviceClientProvider>
  );
}

type Driver = DevicesState["drivers"][string];

/** Who drives device `id`: an agent's command, or the person who took it from one. */
const driverOf = (state: DevicesState, id: string) => state.drivers[id];

/** One device's place on the stage: its frame, its toolbar beside it and its name under it. */
function Stage({
  device,
  kept,
  named,
  download,
  state,
  sections,
  starting,
  retry,
  place,
  logs,
  client,
}: StageProps) {
  const { hub } = state;
  const stopping = useCall(devicesService.power);
  const { placeRef, visible } = usePlace(device.id, place);
  const view = useView(hub, visible && device.state === "ready");
  const sizing = useSize(device.id, kept?.size);
  const problem = starting.problem ?? stopping.problem ?? sizing.problem;
  const driver = driverOf(state, device.id);
  const placed = {
    agent: driver === "agents",
    sizing: kept && sizing,
    placeRef,
    name: device.name,
    caption: <Name device={device} driver={driver} named={named} />,
  };
  // Stop, beside a device Devices started.
  const stop =
    device.startable && device.state !== "off"
      ? {
          disabled: device.state === "stopping" || stopping.busy,
          run: () => void stopping.run({ id: device.id, on: false }),
        }
      : undefined;
  // A ready device keeps its toolbar whatever its device view does: what goes
  // through the backend works without it, and the frame says what the view waits on.
  if (device.state === "ready")
    return (
      <Streamed screen={device.screen} view={view} visible={visible}>
        <Live
          view={view}
          instead={
            view ? undefined : (
              <Unlit
                device={device}
                download={download}
                state={state}
                sections={sections}
                starting={starting}
                retry={retry}
                problem={problem}
                openExternal={(url) => void client.openExternal(url)}
              />
            )
          }
          {...placed}
          id={device.id}
          name={device.name}
          platform={device.screen.platform}
          phone={device.kind === "phone"}
          tablet={device.tablet}
          appearanceReady={device.screen.platform === "ios" || !device.screen.booting}
          held={driver === "person"}
          logs={logs}
          client={client}
          stop={stop}
          problem={problem && <ProblemNotice className="devices-note" problem={problem} />}
        />
      </Streamed>
    );
  return (
    <DeviceBox
      {...placed}
      device={device.id}
      shape={frameShape(device.id, device.tablet)}
      toolbar={
        stop && (
          <div
            className="devices-toolbar"
            role="toolbar"
            aria-label="Controls"
            aria-orientation="vertical"
          >
            <ToolButton icon="power" label="Stop" disabled={stop.disabled} onClick={stop.run} />
          </div>
        )
      }
    >
      <Unlit
        device={device}
        download={download}
        state={state}
        sections={sections}
        starting={starting}
        retry={retry}
        problem={problem}
        openExternal={(url) => void client.openExternal(url)}
      />
    </DeviceBox>
  );
}

/** A device's frame while it shows no screen: what it waits on, and its notes,
 * which sit in the frame so that none changes a device's size. */
function Unlit({
  device,
  download,
  state,
  sections,
  starting,
  retry,
  problem,
  openExternal,
}: Pick<StageProps, "device" | "download" | "state" | "sections" | "starting" | "retry"> & {
  problem: Problem | undefined;
  openExternal: (url: string) => void;
}) {
  return (
    <div className="devices-frame">
      <div className="devices-glass">
        <div className="devices-inside">
          <Waiting
            device={device}
            download={download}
            hub={state.hub}
            sections={sections}
            starting={starting}
            retry={retry}
            openExternal={openExternal}
          />
          {device.state === "no-permission" && state.usbHelp && (
            <HelpView help={state.usbHelp} openExternal={openExternal} />
          )}
          {problem && <ProblemNotice problem={problem} />}
        </div>
      </div>
    </div>
  );
}

/** Under a device: its name, then who has it or its system. Held in another
 * quark, the holder's row names it, so it keeps only the second line. */
function Name({
  device,
  driver,
  named,
}: {
  device: Device;
  driver: Driver | undefined;
  named: boolean;
}) {
  const detail =
    driver === "agents"
      ? "An agent is using it"
      : driver === "person"
        ? "You took over"
        : device.detail;
  return (
    <div className="devices-name">
      {named && (
        <span className="devices-name-title" title={device.name}>
          {device.name}
        </span>
      )}
      {detail && (
        <span
          className="devices-name-detail"
          data-agent={driver === "agents" || undefined}
          title={detail}
        >
          {driver === "agents" && <AgentMark label="" />}
          {detail}
        </span>
      )}
    </div>
  );
}

/** What a frame without a screen says: Start while it's off, or what it waits on. */
function Waiting({
  device,
  download,
  hub,
  sections,
  starting,
  retry,
  openExternal,
}: Pick<StageProps, "device" | "download" | "sections" | "starting" | "retry"> & {
  hub: DevicesState["hub"];
  openExternal: (url: string) => void;
}) {
  // Getting the emulator comes before it boots: say so, with its progress.
  const getting =
    device.kind === "emulator" &&
    device.startable &&
    device.state === "starting" &&
    sections.emulators.state === "working";
  // Its Start stays through a start begun here, so one that ends back at off
  // (a declined license) finds the focus where the press left it.
  if (device.state === "off" || (device.state === "starting" && starting.pending && !getting)) {
    return <StartButton id={device.id} starting={starting} />;
  }
  if (device.state === "ready")
    return hub.kind === "failed" ? (
      <>
        <p className="devices-waiting">{hub.message}</p>
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      </>
    ) : (
      <p className="devices-waiting">Getting the screen…</p>
    );
  if (getting && download)
    return <Guide section={sections.emulators} openExternal={openExternal} />;
  return <p className="devices-waiting">{WAITING[device.state]}</p>;
}

/** A device's Start. Through a start, its own or another device's, it ignores
 * presses and keeps its focus, which a disabled button loses to the page. */
function StartButton({ id, starting }: { id: string; starting: StageProps["starting"] }) {
  const button = useRef<HTMLButtonElement>(null);
  const { pending } = starting;
  // The welcome's Start leaves with the welcome: the focus it had comes here.
  useEffect(() => {
    if (pending && document.activeElement === document.body) button.current?.focus();
  }, [pending]);
  return (
    <button
      ref={button}
      type="button"
      className="devices-power"
      aria-busy={pending || undefined}
      aria-disabled={starting.busy || undefined}
      onClick={() => {
        if (!starting.busy) starting.start(id);
      }}
    >
      <Icon name="power" size={28} />
      <span>{pending ? "Starting…" : "Start"}</span>
    </button>
  );
}
