// The sidebar: each section's devices, and what the person can do about its
// state; with several computers, each one's under its name.
import {
  type EverywhereReady,
  OnEach,
  useCall,
  useEverywhere,
  useNavigate,
} from "@matter/sdk/window";
import { HandRow, StatusDot, useSidebar, WindowDock } from "@matter/ui";
import { type ReactNode, useEffect, useState } from "react";
import { KIND_TITLES } from "../src/kind-titles.js";
import { type Device, type DevicesState, devicesService, type Section } from "../src/service.js";
import { AgentMark } from "./icons.js";
import { quietSides, SECTIONS, type Sections, WAITING } from "./stage.js";
import "./list.css";

import type { views } from "./views.js";

interface Choosing {
  selected: string | undefined;
  choose: (id: string) => void;
}

type ListProps = Choosing & {
  state: Pick<DevicesState, "devices" | "drivers">;
  sections: Sections;
  /** Another computer's list: its set-up line opens its Devices here, where
   * its pane says its steps. */
  setUp?: (() => void) | undefined;
  /** Whose devices these are, where the sidebar lists several computers': it
   * names the list (`OnEach` heads it). */
  computer?: string | undefined;
  /** What is said under its name: that it is looking, or why it couldn't. */
  said?: string | undefined;
  /** On a phone each row says its device's state, Connect a phone is the
   * bar's, and what there is to do with none listed is said here. */
  phone?: { none: ReactNode } | undefined;
};

/** The sidebar: the devices of every computer that runs Devices at the
 * window's source, in the page's order, drawn by `OnEach`: each under its
 * computer's name where the list names them (`named`), the window's own the
 * same block as the others'; its own alone, as always. Another computer's are
 * drawn on it (`On`): a pick there shows that device in its own Devices window. */
export function EveryDeviceList(own: ListProps) {
  const everywhere = useEverywhere(devicesService.state);
  return (
    <div className="devices-lists">
      <OnEach of={everywhere}>
        {(computer) =>
          computer.own ? (
            <DeviceList {...own} computer={computer.named ? computer.name : undefined} />
          ) : (
            <OtherDevices computer={computer} phone={own.phone} />
          )
        }
      </OnEach>
    </div>
  );
}

/** Another computer's devices, drawn on it (`OnEach`): one that runs none of
 * it says why. It asks that computer to find its devices, as its own window
 * does as it opens (Matter holds its run as on screen while this list reads
 * it, so it looks as long as there): until it has answered it says it is
 * looking, and why if it couldn't. */
function OtherDevices({
  computer,
  phone,
}: {
  computer: EverywhereReady<DevicesState>;
  phone: ListProps["phone"];
}) {
  const navigate = useNavigate<typeof views>();
  const discovering = useCall(devicesService.discover);
  const [asked, setAsked] = useState(false);
  const { run: discover } = discovering;
  useEffect(() => {
    void discover().then(() => setAsked(true));
  }, [discover]);
  const { value } = computer;
  const said =
    value.guidance.kind === "unsupported"
      ? value.guidance.line
      : discovering.problem
        ? discovering.problem.message
        : !asked
          ? "Looking for devices…"
          : undefined;
  if (value.guidance.kind === "unsupported")
    return (
      <nav className="devices-list" aria-label={`Devices on ${computer.name}`}>
        {said && <p className="devices-computer-said">{said}</p>}
      </nav>
    );
  return (
    <DeviceList
      computer={computer.name}
      said={said}
      state={value}
      sections={value.guidance}
      selected={undefined}
      choose={(id) => navigate("main", id === "connect" ? { connect: true } : { device: id })}
      setUp={() => navigate("main", {})}
      phone={phone}
    />
  );
}

export function DeviceList({
  state,
  sections,
  selected,
  choose,
  computer,
  said,
  setUp,
  phone,
}: ListProps) {
  // A pick says so: a sidebar lying over the stage as a drawer is put away.
  const { picked } = useSidebar();
  const pick = (id: string) => {
    choose(id);
    picked();
  };
  // A side this person doesn't use is one line, until they open it.
  const quiet = quietSides(sections, state.devices);
  const [opened, setOpened] = useState<{ android?: boolean; ios?: boolean }>({});
  const androidQuiet = quiet.android && !opened.android;
  const iosQuiet = quiet.ios && !opened.ios;
  const bar = phone && !setUp && sections.phones.state === "ready" && (
    <WindowDock
      label="Devices"
      lead={{
        label: "Connect a phone",
        icon: "add",
        quiet: true,
        onSelect: () => pick("connect"),
      }}
    />
  );
  // With none listed a phone's list is what to do about it.
  if (phone && !setUp && state.devices.length === 0)
    return (
      <>
        {bar}
        {phone.none}
      </>
    );
  return (
    <nav
      className="devices-list"
      aria-label={computer ? `Devices on ${computer}` : "Devices"}
      data-phone={phone ? "" : undefined}
    >
      {bar}
      {said && <p className="devices-computer-said">{said}</p>}
      {SECTIONS.map(({ kind, title, guide }) => {
        const devices = state.devices.filter((device) => device.kind === kind);
        // A section that can't work on this computer and holds nothing isn't
        // listed: Setup says why.
        const absent = sections[guide].state === "unavailable" && devices.length === 0;
        return absent || (kind === "simulator" ? iosQuiet : androidQuiet) ? null : (
          <ListSection
            key={kind}
            kind={kind}
            title={title}
            section={sections[guide]}
            devices={devices}
            drivers={state.drivers}
            selected={selected}
            choose={pick}
            setUp={setUp}
            phone={phone !== undefined}
          />
        );
      })}
      {androidQuiet && (
        <button
          type="button"
          className="devices-quiet-link devices-other-side"
          onClick={() => setOpened({ ...opened, android: true })}
        >
          Set up Android
        </button>
      )}
      {iosQuiet && (
        <button
          type="button"
          className="devices-quiet-link devices-other-side"
          onClick={() => setOpened({ ...opened, ios: true })}
        >
          Set up {KIND_TITLES.simulator}
        </button>
      )}
    </nav>
  );
}

/** One section of the list: its devices, a section's tablets folded under its
 * phones, and its guidance. */
function ListSection({
  kind,
  title,
  section,
  devices,
  drivers,
  selected,
  choose,
  setUp,
  phone,
}: Choosing & {
  kind: Device["kind"];
  title: string;
  section: Section;
  devices: readonly Device[];
  drivers: DevicesState["drivers"];
  setUp: (() => void) | undefined;
  phone: boolean;
}) {
  const groups =
    kind === "simulator" ? [...new Set(devices.map((device) => device.detail))] : [undefined];
  // On a phone it is the bar's act.
  const connects = kind === "phone" && section.state === "ready" && !phone;
  const needsFor =
    kind === "emulator"
      ? devices.find((device) => device.startable && device.state !== "ready")?.id
      : undefined;
  // Its state in one quiet line: the steps live once, in the pane (another
  // computer's in its own Devices, which its line opens here).
  const said =
    section.state === "ready"
      ? undefined
      : section.state === "unavailable"
        ? section.line
        : section.state === "working"
          ? "Setting up"
          : "Needs setup";
  const help =
    said === undefined ? null : setUp && section.state !== "unavailable" ? (
      <button type="button" className="devices-quiet-link devices-section-said" onClick={setUp}>
        {said}
      </button>
    ) : (
      <p className="devices-section-said" role="status">
        {said}
      </p>
    );
  const row = (device: Device) => (
    <li key={device.id}>
      <DeviceRow
        device={device}
        current={selected === device.id}
        agent={drivers[device.id] === "agents"}
        system={kind !== "simulator"}
        phone={phone}
        choose={choose}
      />
      {device.id === needsFor && help}
    </li>
  );
  return (
    <section className="devices-section">
      <header className="devices-section-head">
        <h2 title={title}>{title}</h2>
      </header>
      {groups.map((runtime) => {
        const group =
          kind === "simulator" ? devices.filter((device) => device.detail === runtime) : devices;
        const phones = group.filter((device) => !device.tablet);
        const tablets = group.filter((device) => device.tablet);
        return (
          <div key={runtime ?? "devices"}>
            {runtime && <h3 className="devices-runtime">{runtime}</h3>}
            {phones.length > 0 && <ul>{phones.map(row)}</ul>}
            {tablets.length > 0 && (
              <Tablets
                open={tablets.some((device) => device.id === selected || device.state !== "off")}
              >
                {tablets.map(row)}
              </Tablets>
            )}
          </div>
        );
      })}
      {connects && (
        <button
          type="button"
          className="devices-quiet-link"
          aria-current={selected === "connect" || undefined}
          onClick={() => choose("connect")}
        >
          Connect a phone over Wi-Fi or USB
        </button>
      )}
      {kind !== "emulator" && help}
    </section>
  );
}

/** A section's iPads, folded under its phones: open while one is picked or on. */
function Tablets({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <details className="devices-tablets" open={open || undefined}>
      <summary>iPads</summary>
      <ul>{children}</ul>
    </details>
  );
}

/** One device in the list: a green dot before its name while it runs, its system under it. */
function DeviceRow({
  device,
  current,
  agent,
  system,
  phone,
  choose,
}: {
  device: Device;
  current: boolean;
  agent: boolean;
  system: boolean;
  /** Its state is in words there, which beside a stage the dot says. */
  phone: boolean;
  choose: (id: string) => void;
}) {
  const moving = device.state === "starting" || device.state === "stopping";
  const waiting = device.state !== "ready" && device.state !== "off" && !moving;
  const kept = system ? device.detail : undefined;
  const now = moving ? WAITING[device.state] : waiting ? "Needs you" : undefined;
  if (phone) {
    const is = agent ? "An agent is using it" : device.state === "ready" ? "On" : "Off";
    return (
      <HandRow
        name={device.name}
        line={
          <span className={waiting ? "devices-needs" : undefined}>
            {now ?? [is, kept].filter(Boolean).join(" · ")}
          </span>
        }
        value={agent && <AgentMark label="" />}
        aria-current={current || undefined}
        onClick={() => choose(device.id)}
      />
    );
  }
  const detail = now ?? kept;
  return (
    <button
      type="button"
      className="devices-row"
      aria-current={current || undefined}
      data-state={device.state}
      data-device={device.id}
      onClick={() => choose(device.id)}
    >
      <span className="devices-row-text">
        <span className="devices-row-dot" aria-hidden="true" />
        <span className="devices-row-name" title={device.name}>
          {device.name}
        </span>
        {detail && (
          <span className="devices-row-detail" title={detail}>
            {detail}
          </span>
        )}
        {/* The dot says it to the eye; this says it to a screen reader. */}
        {device.state === "ready" && !agent && <span className="devices-hidden">, running</span>}
      </span>
      {agent ? <AgentMark label="An agent is using it" /> : waiting && <StatusDot tone="warn" />}
    </button>
  );
}
