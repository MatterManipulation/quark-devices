import type { PlaceProps, QuarkClient } from "@matter/sdk/window";
import { defineUi, useComputer, useLive, useNavigate, useWindowName } from "@matter/sdk/window";
import { Button, ProblemNotice, SidebarLayout, useInHand, useSidebar } from "@matter/ui";
import { useEffect, useRef } from "react";
import type { Device, DevicesState } from "../src/service.js";
import { devicesService } from "../src/service.js";
import { ConnectPhone } from "./ConnectPhone.js";
import { DeviceGluonView } from "./DeviceGluon.js";
import { EveryDeviceList } from "./DeviceList.js";
import { type Problem, StageRow, type Starting, Welcome } from "./DeviceStage.js";
import { useElsewhere } from "./here.js";
import { LogsPanel } from "./logs.js";
import { NoDevices, StageNote } from "./NoDevices.js";
import { PhoneDevice } from "./PhoneDevice.js";
import { SetupPage } from "./SetupPage.js";
import { StartCard } from "./StartCard.js";
import type { Sections } from "./stage.js";
import { useLogsChoice, useOpening, useStarting } from "./use-device-view.js";
import { usePick } from "./use-pick.js";
import { views } from "./views.js";
import "./window.css";

function View({ client, params }: PlaceProps<typeof views, "main">) {
  const navigate = useNavigate<typeof views>();
  const state = useLive(devicesService.state);
  // The window's computer's installation of Devices, for the page's life.
  const on = useComputer()?.on;
  const { guidance } = state;
  // A computer that runs none of it says so once, with nothing to pick or set up.
  if (guidance.kind === "unsupported")
    return (
      <main className="devices-main">
        <StageNote>
          <h1>{guidance.title}</h1>
          <p>{guidance.line}</p>
        </StageNote>
      </main>
    );
  return (
    <Workbench
      // What is picked here (a device's logs, a Start under way) is this
      // computer's: a window moved to another computer of the same source
      // keeps its code, and starts its own afresh.
      key={on}
      state={state}
      sections={guidance}
      client={client}
      route={{
        device: params.device,
        connecting: params.connect === true,
        choose: (id) =>
          navigate("main", id === "connect" ? { ...params, connect: true } : { device: id }),
      }}
    />
  );
}

/** What the main area says above the row, so it shows wherever the row is scrolled. */
function Notices({
  opening,
  gone,
  stray,
  retry,
}: {
  /** The device view's failure, unless a ready device's frame says it itself. */
  opening: Problem | undefined;
  gone: boolean;
  /** A Start that failed after its device left the stage. */
  stray: { name: string; problem: Problem } | undefined;
  retry: () => void;
}) {
  return (
    <>
      {opening && (
        <div className="devices-problem">
          <ProblemNotice problem={opening} />
          <Button size="sm" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {stray && (
        <div className="devices-problem">
          <span>{stray.name}:</span>
          <ProblemNotice problem={stray.problem} />
        </div>
      )}
      {gone && (
        <p className="devices-gone" role="status">
          The device you picked isn't connected anymore. Pick another, or connect it again.
        </p>
      )}
    </>
  );
}

function Workbench({
  state,
  sections,
  client,
  route,
}: {
  route: Parameters<typeof usePick>[1];
  state: DevicesState;
  sections: Sections;
  client: QuarkClient;
}) {
  const opening = useOpening(state.hub.kind === "off");
  const starting = useStarting();
  const pick = usePick(state, route);
  const logs = useLogsChoice();
  const { connecting, shown } = pick;
  // A phone shows one device at a time, and its logs as the page beside.
  const inHand = useInHand();
  const away = useElsewhere() !== undefined;
  const phone = inHand && away;
  const device =
    connecting || pick.gone
      ? undefined
      : phone
        ? shownOnPhone(state.devices, pick)
        : shown.length === 1
          ? shown[0]
          : undefined;
  useWindowName(phone && connecting ? "Connect a phone" : device?.name);
  const list = (
    <EveryDeviceList
      state={state}
      sections={sections}
      selected={pick.selected}
      choose={pick.choose}
      {...(phone && {
        phone: {
          fileUrl: (path) => client.fileUrl(path),
          none: (
            <div className="devices-phone-guide">
              <NoDevices
                sections={sections}
                choose={pick.choose}
                openExternal={(url) => void client.openExternal(url)}
              />
            </div>
          ),
        },
      })}
    />
  );
  if (phone)
    return (
      <SidebarLayout
        sidebar={list}
        endPanelLabel="Logs"
        endPanelIcon="logs"
        endPanel={
          device && (
            <LogsPanel
              key={device.id}
              id={device.id}
              name={device.name}
              ready={device.state === "ready"}
              app={null}
              page
            />
          )
        }
      >
        <ListOnceGone gone={pick.gone} />
        {device ? (
          <PhoneDevice
            key={device.id}
            device={device}
            state={state}
            sections={sections}
            starting={starting}
            client={client}
          />
        ) : !connecting ? (
          <p className="devices-phone-said">
            {pick.gone ? "This device isn't connected anymore." : "Pick a device."}
          </p>
        ) : (
          <div className="devices-phone-guide">
            <MainArea
              state={state}
              sections={sections}
              client={client}
              opening={opening}
              starting={starting}
              pick={{ ...pick, shown: [] }}
              logs={logs}
            />
          </div>
        )}
      </SidebarLayout>
    );
  return (
    <SidebarLayout width={248} sidebar={list}>
      <MainArea
        state={state}
        sections={sections}
        client={client}
        opening={opening}
        starting={starting}
        pick={pick}
        logs={logs}
      />
    </SidebarLayout>
  );
}

/** On a phone, returns to the list as the device its page is of goes. */
function ListOnceGone({ gone }: { gone: boolean }) {
  const { showList } = useSidebar();
  const was = useRef(gone);
  useEffect(() => {
    if (gone && !was.current) showList();
    was.current = gone;
  }, [gone, showList]);
  return null;
}

/** The device a phone's page is of: the one picked, else the first that is on. */
const shownOnPhone = (devices: readonly Device[], pick: ReturnType<typeof usePick>) =>
  devices.find(({ id }) => id === pick.selected) ?? pick.shown[0];

/** A Start that failed after its device left the stage, said above the row. */
function strayStart(devices: readonly Device[], starting: Starting, shown: readonly Device[]) {
  const started = devices.find((device) => device.id === starting.startedId);
  return starting.problem && started && !shown.includes(started)
    ? { name: started.name, problem: starting.problem }
    : undefined;
}

interface MainAreaProps {
  state: DevicesState;
  sections: Sections;
  client: QuarkClient;
  opening: ReturnType<typeof useOpening>;
  starting: Starting;
  pick: ReturnType<typeof usePick>;
  logs: ReturnType<typeof useLogsChoice>;
}

/** Beside the list: what it says above the row, Connect a phone, the devices
 * on the stage, the welcome, or with nothing listed what to do, and the Logs panel. */
function MainArea({ state, sections, client, opening, starting, pick, logs }: MainAreaProps) {
  const { connecting, shown, choose } = pick;
  const sizes = useLive(devicesService.sizes);
  const openExternal = (url: string) => void client.openExternal(url);
  const retry = () => void opening.run();
  // A ready device's frame on the stage says a stopped device view itself, with Try again.
  const framesSayIt =
    state.hub.kind === "failed" && !connecting && shown.some((device) => device.state === "ready");
  return (
    <main className="devices-main">
      <Notices
        opening={framesSayIt ? undefined : opening.problem}
        gone={pick.gone}
        stray={strayStart(state.devices, starting, shown)}
        retry={retry}
      />
      {connecting && (
        <ConnectPhone
          phones={sections.phones}
          usbHelp={state.usbHelp}
          openExternal={openExternal}
        />
      )}
      {shown.length > 0 ? (
        <StageRow
          hidden={connecting}
          shown={shown}
          named
          sizes={sizes}
          state={state}
          sections={sections}
          starting={starting}
          retry={retry}
          place={pick.place}
          logs={logs}
          client={client}
        />
      ) : connecting ? null : state.devices.length === 0 ? (
        <NoDevices sections={sections} choose={choose} openExternal={openExternal} />
      ) : (
        <Welcome devices={state.devices} sections={sections} starting={starting} choose={choose} />
      )}
      <OpenLogs pick={pick} logs={logs} />
    </main>
  );
}

/** The Logs panel under the stage, for the device on it whose Logs is open. */
function OpenLogs({ pick, logs }: Pick<MainAreaProps, "pick" | "logs">) {
  const shown = pick.connecting ? undefined : pick.shown.find(({ id }) => id === logs.openId);
  if (!shown) return null;
  return (
    <LogsPanel
      key={shown.id}
      id={shown.id}
      name={shown.name}
      ready={shown.state === "ready"}
      app={logs.app}
      close={logs.close}
    />
  );
}

export default defineUi({
  views,
  components: { main: View, device: DeviceGluonView, started: StartCard },
  settingsPages: { setup: SetupPage },
});
