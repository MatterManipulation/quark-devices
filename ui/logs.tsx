// A device's log, in a panel under the stage: of the app on screen or the whole
// device, read while the panel is open and in sight; Matter follows it meanwhile.
import { useLive } from "@matter/sdk/window";
import {
  Button,
  CopyButton,
  ProblemNotice,
  SearchField,
  Segmented,
  TextField,
  Tooltip,
  useWindowInSight,
  WindowActions,
  WindowDock,
} from "@matter/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { logLineText, logMatches } from "../src/log-lines.js";
import { devicesService } from "../src/service.js";
import { useElsewhere } from "./here.js";
import { Icon, type IconName } from "./icons.js";
import { LogGroup, logGroups } from "./LogRow.js";
import { useLogFollow } from "./use-log-follow.js";
import { useLogLines } from "./use-log-lines.js";
import "./logs.css";

/** The app on a device's screen, as the screen client says. */
export interface LogApp {
  id: string;
  /** Its name, where the screen client knows one: an id stays off the screen. */
  label?: string;
}

/** The app on screen for the log's choice: its name, where the screen client
 * gives one, or none, so the choice reads "App on screen" and never an id. */
export function logApp(front: { id: string; label?: string | undefined }): LogApp {
  return front.label ? { id: front.id, label: front.label } : { id: front.id };
}

/** A device's way to its log: whether the panel shows it, the button that opens
 * it, and where it says which app is on screen. */
export interface LogsControl {
  open: boolean;
  toggle: (id: string) => void;
  onApp: (app: LogApp | null) => void;
}

export function LogsPanel({
  id,
  name,
  ready,
  app,
  close,
  page = false,
}: {
  id: string;
  name: string;
  /** Whether the device can be read now. */
  ready: boolean;
  app: LogApp | null;
  close?: () => void;
  /** A phone's page of its own, whose head and bar hold its tools. */
  page?: boolean;
}) {
  // The app on screen is known only through the device view, at the
  // computer: elsewhere, or before the view is ready, the log is the whole
  // device's at once.
  const viewed = useLive(devicesService.state, (state) => state.hub.kind === "ready");
  const elsewhere = useElsewhere();
  const knowsApp = viewed && !elsewhere;
  const [picked, setWhole] = useState(false);
  const whole = picked || !knowsApp;
  const [errors, setErrors] = useState(false);
  const [search, setSearch] = useState("");
  const inSight = useWindowInSight();
  const scope = whole ? null : (app?.id ?? null);
  // The app on screen isn't known yet: nothing to narrow to, and the whole device isn't what was asked.
  const waitingForApp = !whole && !app;

  // Out of sight it reads nothing, and catches up once it is seen again.
  const following = useLogFollow(id, scope, ready && !waitingForApp && inSight);
  const pulled = useLogLines(JSON.stringify([id, scope]), following.live);
  const { lines, clear } = pulled;

  const shown = useMemo(
    () => lines.filter((line) => logMatches(line, { errors, search })),
    [lines, errors, search],
  );

  // It keeps to the newest line until the person scrolls up to read.
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const element = list.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [shown]);

  const copied = () => shown.map(logLineText).join("\n");
  const problem = following.problem ?? (pulled.problem ? { message: pulled.problem } : undefined);

  return (
    <section
      className="devices-logs"
      aria-label={`Log of ${name}`}
      data-page={page ? "" : undefined}
    >
      {page && (
        <>
          <WindowActions
            actions={[
              {
                label: "Errors only",
                icon: "warning",
                pressed: errors,
                onSelect: () => setErrors(!errors),
              },
            ]}
            more={[
              [
                {
                  label: "Copy the log",
                  icon: "copy",
                  disabled: shown.length === 0,
                  onSelect: () => void navigator.clipboard.writeText(copied()),
                },
                {
                  label: "Clear the log",
                  icon: "delete",
                  disabled: lines.length === 0,
                  onSelect: clear,
                },
              ],
            ]}
          />
          <WindowDock label="Log">
            <SearchField
              variant="quiet"
              label="Search the log"
              value={search}
              onValue={setSearch}
            />
          </WindowDock>
        </>
      )}
      {!page && (
        <header className="devices-logs-head">
          <h2>{name}</h2>
          {knowsApp && (
            <Segmented<"app" | "whole">
              label="Whose log"
              value={whole ? "whole" : "app"}
              options={[
                { value: "app", label: app?.label ?? "App on screen" },
                { value: "whole", label: "Whole device" },
              ]}
              onChange={(value) => setWhole(value === "whole")}
            />
          )}
          <TextField
            size="sm"
            className="devices-logs-search"
            aria-label="Search the log"
            placeholder="Search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Tooltip label="Errors only">
            <Button
              type="button"
              className="devices-logs-errors"
              variant="ghost"
              active={errors}
              aria-pressed={errors}
              onClick={() => setErrors(!errors)}
              icon={<Icon name="warn" size={16} />}
            />
          </Tooltip>
          <CopyButton text={copied} label="Copy the log" disabled={shown.length === 0} />
          <LogTool
            label="Clear the log"
            icon="trash"
            disabled={lines.length === 0}
            onClick={clear}
          />
          <Tooltip label="Close the log">
            <Button
              type="button"
              className="devices-logs-close"
              onClick={close}
              icon={<Icon name="close" size={16} />}
            />
          </Tooltip>
        </header>
      )}
      {problem && (
        <div className="devices-logs-problem">
          <ProblemNotice problem={problem} />
          <Button
            size="sm"
            onClick={() => {
              if (following.problem) following.again();
              else pulled.again();
            }}
          >
            Try again
          </Button>
        </div>
      )}
      <div
        ref={list}
        className="devices-logs-lines"
        role="log"
        onScroll={(event) => {
          const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
          atEnd.current = scrollHeight - scrollTop - clientHeight < 24;
        }}
      >
        {/* A new search makes new groups: the browser remembers a group's height by its
            element, and with fewer lines it would leave blank space. */}
        {Array.from(logGroups(shown), ([at, lines]) => (
          <LogGroup key={`${at} ${errors} ${search}`} lines={lines} />
        ))}
        {shown.length === 0 && !problem && (
          <p className="devices-logs-empty">
            {!ready
              ? "This device isn't running."
              : waitingForApp
                ? "Open an app on the device to see its log, or choose Whole device."
                : lines.length > 0
                  ? "No lines match."
                  : "Nothing logged yet."}
          </p>
        )}
      </div>
    </section>
  );
}

/** Copy or Clear in the log's head: an icon its tooltip names. Disabled, with
 * nothing to act on, Matter's tooltip stays quiet and the browser names it. */
function LogTool(props: { label: string; icon: IconName; disabled: boolean; onClick: () => void }) {
  const button = (
    <Button
      type="button"
      aria-label={props.label}
      title={props.disabled ? props.label : undefined}
      disabled={props.disabled}
      onClick={props.onClick}
      icon={<Icon name={props.icon} size={16} />}
    />
  );
  return props.disabled ? button : <Tooltip label={props.label}>{button}</Tooltip>;
}
