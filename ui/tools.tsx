// A live device's tools, each with what its button does and what opens beside
// it, for its toolbar to hold in its column or under its "…" menu.
import { useDeviceClient } from "@expo/hub-client";
import type { QuarkClient } from "@matter/sdk/window";
import { useCall, useRead } from "@matter/sdk/window";
import { Button, ModalBackdrop, ModalPanel, ProblemNotice, TextField, useInHand } from "@matter/ui";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import type { Appearance, Screen } from "../src/service.js";
import { devicesService } from "../src/service.js";
import type { Placed } from "./fold.js";
import { useElsewhere } from "./here.js";
import type { IconName } from "./icons.js";
import type { LogsControl } from "./logs.js";
import { takesReload } from "./stage.js";
import { type Taken, useScreenshot } from "./use-screenshot.js";

export interface Tool extends Placed {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  /** Its tooltip, when it says more than its name: why it can't be used now. */
  readonly hint?: string | undefined;
  readonly pressed?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  /** Its own action runs: it ignores presses and keeps its focus. */
  readonly busy?: boolean | undefined;
  readonly run: () => void;
  /** What opens beside it, a note or a field: beside "…" while it's under it. */
  readonly side?: ReactNode;
}

/** The column's groups, top to bottom, each ruled off from the next. */
const SYSTEM = 0;
const SCREEN = 1;
const APP = 2;
const POWER = 3;

/** Which tools a short column keeps, before those with a higher rank go under
 * "…": Resume, the one way to give a device back to agents; then Home and
 * Back, how the person moves about the device; then Logs and Screenshot, what
 * they reach for while trying an app; the rest are now and then. */
const RANK = {
  resume: 0,
  home: 1,
  back: 2,
  logs: 3,
  screenshot: 4,
  rotate: 5,
  power: 6,
  recents: 7,
  reload: 8,
  link: 9,
  appearance: 10,
  devMenu: 11,
  stop: 12,
} as const;

type Key = keyof typeof RANK;
const tool = (key: Key, group: number, rest: Omit<Tool, "key" | "rank" | "group">): Tool => ({
  key,
  rank: RANK[key],
  group,
  ...rest,
});

export interface ToolsInput {
  id: string;
  platform: Screen["platform"];
  phone: boolean;
  live: boolean;
  appearanceReady: boolean;
  logs: LogsControl;
  client: QuarkClient;
  /** Stop, for a device Devices started. */
  stop: { disabled: boolean; run: () => void } | undefined;
  /** The person took the device over from an agent. */
  held: boolean;
  /** The device view is reached, which the screen's own buttons go through. */
  viewed: boolean;
}

/** The tools that go through the backend, which work from anywhere: the ones a
 * phone has. */
export function useFarTools(id: string, appearanceReady: boolean) {
  return {
    appearance: useAppearanceTool(id, appearanceReady),
    link: useLinkTool(id),
    devMenu: useDevMenuTool(id),
  };
}

/** Every tool the device has now, in the column's order. */
export function useTools(input: ToolsInput): Tool[] {
  const { id, platform, phone, live, logs, stop, held } = input;
  const device = useDeviceClient();
  const android = platform === "android";
  const press = (button: "back" | "home" | "recents") => () => device.pressButton(button);
  const { appearance, link, devMenu } = useFarTools(id, input.appearanceReady);
  const screenshot = useScreenshotTool(id, input.client);
  const resume = useResumeTool(id);
  const reloads = takesReload(platform, device.foregroundApp);
  // Its buttons, turning and reloading go through the device view: while it
  // isn't reached from here, they aren't offered.
  const reached = input.viewed;
  const tools: (Tool | false | undefined)[] = [
    reached &&
      android &&
      tool("back", SYSTEM, { icon: "back", label: "Back", disabled: !live, run: press("back") }),
    reached &&
      tool("home", SYSTEM, { icon: "home", label: "Home", disabled: !live, run: press("home") }),
    reached &&
      android &&
      tool("recents", SYSTEM, {
        icon: "recents",
        label: "Recent apps",
        disabled: !live,
        run: press("recents"),
      }),
    reached &&
      tool("rotate", SCREEN, {
        icon: "rotate",
        label: "Rotate",
        disabled: !live,
        run: device.rotate,
      }),
    appearance,
    screenshot,
    link,
    tool("logs", APP, {
      icon: "logs",
      label: logs.open ? "Hide logs" : "Show logs",
      pressed: logs.open,
      run: () => logs.toggle(id),
    }),
    reached &&
      reloads &&
      tool("reload", APP, {
        icon: "reload",
        label: "Reload app",
        disabled: !live,
        run: device.reload,
      }),
    // Where the app on screen can't be known (the device view not reached),
    // Dev menu is offered: the backend sends a device its
    // menu key or shake whatever app is in front.
    (reached ? reloads : true) && devMenu,
    held && resume,
    stop && tool("stop", POWER, { icon: "power", label: "Stop device", ...stop }),
    // A phone's own power button, which wakes a sleeping screen while the picture waits.
    reached &&
      phone &&
      tool("power", POWER, {
        icon: "power",
        label: "Power",
        run: () => device.pressButton("power"),
      }),
  ];
  return tools.filter((each): each is Tool => Boolean(each));
}

/** Gives a device the person took over back to the agent. */
function useResumeTool(id: string): Tool {
  const resuming = useCall(devicesService.resume);
  return tool("resume", APP, {
    icon: "play",
    label: "Resume agent",
    busy: resuming.busy,
    run: () => void resuming.run({ id }),
  });
}

/** The app's React Native dev menu. */
function useDevMenuTool(id: string): Tool {
  const opening = useCall(devicesService.devMenu);
  return tool("devMenu", APP, {
    icon: "menu",
    label: "Open dev menu",
    busy: opening.busy,
    run: () => void opening.run({ id }),
    side: opening.problem && (
      <span className="devices-tool-note" role="alert">
        {opening.problem.message}
      </span>
    ),
  });
}

/** Light or dark, read once the device has booted. An automatic read stays
 * quiet; a device that cannot answer explains it on the control. */
function useAppearanceTool(id: string, ready: boolean): Tool | undefined {
  const reading = useRead(devicesService.appearance, ready ? { id } : undefined);
  const setting = useCall(devicesService.setAppearance);
  if (reading.kind === "failed")
    return tool("appearance", SCREEN, {
      icon: "sun",
      label: "Appearance",
      hint: reading.problem.message,
      disabled: true,
      run: () => {},
    });
  if (reading.kind !== "ready") return undefined;
  const appearance = reading.value.appearance;
  const next: Appearance = appearance === "dark" ? "light" : "dark";
  return tool("appearance", SCREEN, {
    icon: appearance === "dark" ? "moon" : "sun",
    label: appearance === "dark" ? "Switch to light" : "Switch to dark",
    hint: setting.problem?.message,
    busy: setting.busy,
    run: () => {
      void setting.run({ id, appearance: next }).then((set) => {
        if (set.ok) reading.again();
      });
    },
  });
}

/** Takes a screenshot, copies it, and offers to save it too. */
function useScreenshotTool(id: string, client: QuarkClient): Tool {
  // Saving picks a place on the computer's disk: only where the person is at it.
  const savable = !useElsewhere();
  const taking = useCall(devicesService.takeScreenshot);
  const saving = useCall(devicesService.saveScreenshot);
  const { copying, taken, screenshot, save } = useScreenshot({
    take: async () => {
      const shot = await taking.run({ id });
      return shot.ok ? shot.value.path : undefined;
    },
    read: async (path, signal) => {
      const answer = await fetch(client.fileUrl(path), { signal });
      if (!answer.ok) throw new Error(`The picture's read answered ${answer.status}`);
      return answer.blob();
    },
    pick: () =>
      client.pickSaveFile({
        title: "PNG image",
        extensions: ["png"],
        suggestedName: "Screenshot.png",
      }),
    save: (from, to) => saving.run({ from, to }),
  });
  const problem = taking.problem ?? saving.problem;
  return tool("screenshot", SCREEN, {
    icon: "camera",
    label: "Take screenshot",
    busy: taking.busy || copying,
    run: () => void screenshot(),
    side: (taken || problem) && (
      <>
        {taken && (
          <SaveOffer
            taken={taken}
            saving={saving.busy}
            save={savable ? () => void save(taken.path) : undefined}
            again={() => void screenshot()}
            open={() => void client.openPath(taken.path)}
          />
        )}
        {problem && (
          <span className="devices-tool-note" role="alert">
            {problem.message}
          </span>
        )}
      </>
    ),
  });
}

/** Beside a screenshot just taken: whether it was copied, and Save; or
 * which step failed, and the way on: taking it again when its picture
 * didn't come, opening it when the clipboard didn't take it. */
function SaveOffer({
  taken,
  saving,
  save,
  again,
  open,
}: {
  taken: Taken;
  saving: boolean;
  /** Where the person is at the computer. */
  save: (() => void) | undefined;
  again: () => void;
  open: () => void;
}) {
  if (taken.failed === "read")
    return (
      <span className="devices-tool-note" role="status">
        Couldn't get the picture.
        <button type="button" className="devices-quiet-link" onClick={again}>
          Take again
        </button>
      </span>
    );
  return (
    <span className="devices-tool-note" role="status">
      {taken.copied ? "Copied" : "Couldn't copy it to the clipboard."}
      {taken.failed === "copy" && (
        <button type="button" className="devices-quiet-link" onClick={open}>
          Open
        </button>
      )}
      {save && (
        <button
          type="button"
          className="devices-quiet-link"
          aria-busy={saving || undefined}
          aria-disabled={saving || undefined}
          onClick={() => {
            if (!saving) save();
          }}
        >
          {saving ? "Saving…" : "Save…"}
        </button>
      )}
    </span>
  );
}

/** Open a link: the field it opens beside the toolbar. Closing it puts the
 * caret back where it was when it opened: its button, or "…" it was under. */
function useLinkTool(id: string): Tool {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return tool("link", SCREEN, {
    icon: "link",
    label: open ? "Close link field" : "Open a link",
    pressed: open,
    run: () => {
      if (open) return close();
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    },
    side: open && <OpenLink id={id} close={close} />,
  });
}

function OpenLink({ id, close }: { id: string; close: () => void }) {
  const opening = useCall(devicesService.openLink);
  const [url, setUrl] = useState("");
  const inHand = useInHand();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void opening.run({ id, url }).then((opened) => {
      if (opened.ok) close();
    });
  };
  const field = (
    <TextField
      aria-label="Link to open on the device"
      placeholder="https:// or myapp://"
      autoFocus
      value={url}
      onChange={(event) => setUrl(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    />
  );
  const problem = opening.problem && <ProblemNotice problem={opening.problem} />;
  const off = opening.busy || !url.trim();
  if (inHand)
    return (
      <ModalBackdrop onClose={close}>
        <ModalPanel as="form" width="narrow" aria-label="Open a link" onSubmit={submit}>
          <h2>Open a link</h2>
          {field}
          {problem}
          <footer>
            <Button type="submit" variant="primary" disabled={off}>
              Open
            </Button>
          </footer>
        </ModalPanel>
      </ModalBackdrop>
    );
  return (
    <form className="devices-popover" onSubmit={submit}>
      {field}
      <Button type="submit" size="sm" variant="primary" disabled={off}>
        Open
      </Button>
      {problem}
    </form>
  );
}
