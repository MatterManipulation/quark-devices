// A device's page on a phone, where its live screen can't be shown: its screen
// as a picture, taken as the page opens and again from the bar, and what the
// backend does from anywhere. Its log is the page beside.
import type { QuarkClient } from "@matter/sdk/window";
import { useCall } from "@matter/sdk/window";
import {
  Button,
  type IconName,
  type MenuAction,
  ProblemNotice,
  useWindowInSight,
  WindowActions,
  WindowDock,
  type WindowLead,
} from "@matter/ui";
import { useEffect, useRef, useState } from "react";
import type { Device, DevicesState } from "../src/service.js";
import { devicesService } from "../src/service.js";
import type { Starting } from "./DeviceStage.js";
import { Guide, HelpView } from "./Guide.js";
import { useElsewhere } from "./here.js";
import { AgentMark } from "./icons.js";
import { isFresh, keepSmall, usePicture, usePictureKey } from "./pictures.js";
import { drawSmall } from "./small.js";
import { type Sections, WAITING } from "./stage.js";
import { type Tool, useFarTools } from "./tools.js";
import { useGlance } from "./use-glance.js";
import "./phone.css";

/** The device's picture as this page last took it, or the list's small one
 * while that is newer. One taken as the page opens may be the list's own, still
 * fresh; the bar's is taken anew. */
function useTaken(id: string, on: boolean) {
  const { take: glance, busy, problem } = useGlance();
  const key = usePictureKey(id);
  const last = usePicture(key);
  const [whole, setWhole] = useState<{ url: string; at: number }>();
  const latest = whole && whole.at >= (last?.at ?? 0) ? whole.url : undefined;
  const take = (fresh?: true) =>
    void glance(id, fresh).then((taken) => {
      if (!taken.ok) return;
      const at = Date.now();
      setWhole({ url: taken.url, at });
      drawSmall(taken.url).then(
        (drawn) => keepSmall(key, drawn, at),
        () => setWhole(undefined),
      );
    });
  // One each time the person opens it (it stays drawn under the list and its
  // log), unless its own is the latest and young, and as it comes on.
  const inSight = useWindowInSight();
  const taken = useRef(false);
  useEffect(() => {
    if (!on || !inSight) taken.current = false;
    else if (!taken.current) {
      taken.current = true;
      if (!latest || !isFresh(key)) take();
    }
  });
  return { url: latest ?? last?.small.url, anew: () => take(true), busy, problem };
}

export function PhoneDevice({
  device,
  state,
  sections,
  starting,
  client,
}: {
  device: Device;
  state: DevicesState;
  sections: Sections;
  starting: Starting;
  client: QuarkClient;
}) {
  const { id } = device;
  const ready = device.state === "ready";
  const where = useElsewhere();
  const booted = ready && (device.screen.platform === "ios" || !device.screen.booting);
  const picture = useTaken(id, booted);
  const stopping = useCall(devicesService.power);
  const tools = useFarTools(id, booted);
  const mine = starting.startedId === id;
  const lead: WindowLead | undefined = ready
    ? {
        label: "Take a new picture",
        quiet: true,
        busy: picture.busy,
        disabled: !booted,
        onSelect: picture.anew,
      }
    : device.state === "off" && device.startable
      ? {
          label: "Start",
          busy: mine && starting.busy,
          disabled: !mine && starting.busy,
          onSelect: () => starting.start(id),
        }
      : undefined;
  const asRow = (tool: Tool | undefined, icon: IconName): MenuAction<{ icon: IconName }>[] =>
    ready && tool
      ? [
          {
            label: tool.label,
            icon,
            detail: tool.hint,
            disabled: tool.disabled,
            busy: tool.busy,
            onSelect: tool.run,
          },
        ]
      : [];
  return (
    <main className="devices-phone">
      <WindowActions
        more={[
          [
            ...asRow(tools.link, "link"),
            ...asRow(tools.appearance, "theme"),
            ...asRow(tools.devMenu, "sliders"),
          ],
          device.startable && device.state !== "off"
            ? [
                {
                  label: "Stop device",
                  icon: "stop",
                  danger: true,
                  disabled: device.state === "stopping" || stopping.busy,
                  onSelect: () => void stopping.run({ id, on: false }),
                },
              ]
            : [],
        ]}
      />
      {lead && <WindowDock label="Device" lead={lead} />}
      <Driven id={id} driver={state.drivers[id]} />
      <ProblemNotice
        className="devices-phone-said"
        problem={picture.problem ?? stopping.problem ?? (mine ? starting.problem : undefined)}
      />
      {ready ? (
        <>
          <p className="devices-phone-said">The live screen shows in Matter on {where}.</p>
          {tools.link.side}
          {tools.devMenu.side}
          {picture.url && (
            <img
              className="devices-phone-picture"
              src={picture.url}
              alt={`${device.name}'s screen`}
            />
          )}
        </>
      ) : (
        <Waiting device={device} state={state} sections={sections} client={client} />
      )}
    </main>
  );
}

/** Who uses the device, with the one act: taking it from an agent, or giving it back. */
function Driven({
  id,
  driver,
}: {
  id: string;
  driver: DevicesState["drivers"][string] | undefined;
}) {
  const taking = useCall(devicesService.takeOver);
  const giving = useCall(devicesService.resume);
  if (!driver) return null;
  const agents = driver === "agents";
  return (
    <section className="devices-phone-driver" aria-label="Who is using it">
      {agents && <AgentMark label="" />}
      <p>{agents ? "An agent is using it" : "You took over"}</p>
      <Button
        busy={taking.busy || giving.busy}
        onClick={() => void (agents ? taking : giving).run({ id })}
      >
        {agents ? "Take over" : "Give back"}
      </Button>
      <ProblemNotice problem={taking.problem ?? giving.problem} />
    </section>
  );
}

/** What a device with no screen now waits on, and what the person can do about it. */
function Waiting({
  device,
  state,
  sections,
  client,
}: {
  device: Device;
  state: DevicesState;
  sections: Sections;
  client: Pick<QuarkClient, "openExternal">;
}) {
  const openExternal = (url: string) => void client.openExternal(url);
  // Getting the emulator comes before it boots: say so, with its progress.
  if (
    device.kind === "emulator" &&
    device.startable &&
    device.state === "starting" &&
    sections.emulators.state === "working"
  )
    return (
      <div className="devices-phone-guide">
        <Guide section={sections.emulators} openExternal={openExternal} />
      </div>
    );
  return (
    <>
      <p className="devices-phone-said">
        {device.state === "off" || device.state === "ready" ? "Off" : WAITING[device.state]}
      </p>
      {device.state === "no-permission" && state.usbHelp && (
        <div className="devices-phone-guide">
          <HelpView help={state.usbHelp} openExternal={openExternal} />
        </div>
      )}
    </>
  );
}
