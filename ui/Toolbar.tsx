// The toolbar beside a live screen: the device's tools in one column as tall as
// the device, and under "…" those that don't fit there.
import { ActionMenu, Button, type MenuAction, Tooltip, useActionMenu } from "@matter/ui";
import { Fragment, useLayoutEffect, useState } from "react";
import { BUTTON, fold } from "./fold.js";
import { Icon, type IconName } from "./icons.js";
import type { Input } from "./take-over.js";
import { type Tool, type ToolsInput, useTools } from "./tools.js";
import "./toolbar.css";

export function ToolButton({
  icon,
  label,
  hint,
  onClick,
  disabled,
  busy = false,
  pressed,
  expanded,
  buttonRef,
}: {
  icon: IconName;
  label: string;
  hint?: string | undefined;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean | undefined;
  /** Its own action runs: it ignores presses and keeps its focus, which a
   * disabled button loses to the page. */
  busy?: boolean | undefined;
  pressed?: boolean | undefined;
  /** It opens a menu: whether that's open. */
  expanded?: boolean | undefined;
  buttonRef?: ((button: HTMLButtonElement | null) => void) | undefined;
}) {
  const menu = expanded !== undefined;
  const button = (
    <Button
      ref={buttonRef}
      type="button"
      className="devices-tool-toggle"
      aria-label={label}
      title={disabled ? hint : undefined}
      variant="ghost"
      active={pressed || expanded}
      aria-pressed={menu ? undefined : pressed}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={expanded}
      disabled={disabled}
      busy={busy}
      onClick={onClick}
      icon={<Icon name={icon} />}
    />
  );
  // The toolbar is a column beside the screen: its names open beside it, on
  // the left, as they cover no neighbour there.
  return disabled ? (
    button
  ) : (
    <Tooltip label={hint ?? label} side="left">
      {button}
    </Tooltip>
  );
}

export function Toolbar({
  input,
  fit,
  ...rest
}: ToolsInput & {
  input: Input;
  /** Puts a device the person sized back to fitting the window, from "…". */
  fit: (() => void) | undefined;
}) {
  const tools = useTools(rest);
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const { room, button } = useRoom(column);
  const { kept, folded } = fold(tools, room, fit !== undefined, button);
  const menu = useActionMenu({ disabled: folded.length === 0 && !fit });
  return (
    <div
      {...input}
      {...menu.target}
      ref={setColumn}
      className="devices-toolbar"
      role="toolbar"
      // Its group names the device: the toolbar is that device's controls.
      aria-label="Controls"
      aria-orientation="vertical"
    >
      {kept.map((tool, at) => (
        <Fragment key={tool.key}>
          {at > 0 && kept[at - 1]?.group !== tool.group && <hr />}
          <Kept tool={tool} />
        </Fragment>
      ))}
      {(folded.length > 0 || fit) && (
        <>
          {kept.length > 0 && <hr />}
          <More tools={folded} fit={fit} menu={menu} />
        </>
      )}
    </div>
  );
}

/** How tall the column may be: the device's height beside it, which it never
 * runs past, over or under the device; and how tall its buttons are drawn
 * (40 under a finger), measured with it. */
function useRoom(column: HTMLElement | null): { room: number; button: number } {
  const [room, setRoom] = useState({ room: Number.POSITIVE_INFINITY, button: BUTTON });
  useLayoutEffect(() => {
    const device = column?.parentElement;
    if (!column || !device || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const drawn = column.querySelector(".devices-tool-toggle")?.getBoundingClientRect().height;
      setRoom({ room: device.clientHeight, button: drawn || BUTTON });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(device);
    return () => observer.disconnect();
  }, [column]);
  return room;
}

/** A tool in the column, and what opens beside it. */
function Kept({ tool }: { tool: Tool }) {
  const button = (
    <ToolButton
      icon={tool.icon}
      label={tool.label}
      hint={tool.hint}
      disabled={tool.disabled}
      busy={tool.busy}
      pressed={tool.pressed}
      onClick={tool.run}
    />
  );
  return tool.side ? (
    <span className="devices-tool-with-note">
      {button}
      {tool.side}
    </span>
  ) : (
    button
  );
}

/** "…": the tools the column has no room for, in Matter's menu, and what
 * opens beside them opens beside it; and Fit to window, for a device the
 * person sized. */
function More({
  tools,
  fit,
  menu,
}: {
  tools: readonly Tool[];
  fit: (() => void) | undefined;
  menu: ReturnType<typeof useActionMenu>;
}) {
  const groups: MenuAction[][] = [];
  for (const tool of tools) {
    if (tool.key === "stop") continue;
    const previous = tools[tools.indexOf(tool) - 1];
    if (!previous || previous.group !== tool.group) groups.push([]);
    groups.at(-1)?.push({
      label: tool.label,
      onSelect: tool.run,
      disabled: tool.disabled || tool.busy,
      detail: tool.hint,
    });
  }
  if (fit) groups.push([{ label: "Fit to window", onSelect: fit }]);
  const stop = tools.find((tool) => tool.key === "stop");
  if (stop)
    groups.push([
      { label: stop.label, onSelect: stop.run, danger: true, disabled: stop.disabled || stop.busy },
    ]);
  return (
    <span className="devices-tool-with-note">
      <ToolButton
        icon="more"
        label="More"
        expanded={menu.open}
        buttonRef={(button) => {
          menu.button.ref.current = button;
        }}
        onClick={menu.button.onClick}
      />
      <ActionMenu menu={menu} label="More" groups={groups} />
      {tools.map((tool) => tool.side && <Fragment key={tool.key}>{tool.side}</Fragment>)}
    </span>
  );
}
