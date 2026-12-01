import { useCall } from "@matter/sdk/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { devicesService } from "../src/service.js";
import type { Starting } from "./DeviceStage.js";
import type { LogApp } from "./logs.js";

/** Opens the device view, and asks again whenever it's off: a restarted quark
 * starts with it off. */
export function useOpening(viewOff: boolean) {
  const opening = useCall(devicesService.open);
  const { run } = opening;
  useEffect(() => {
    if (viewOff) void run();
  }, [viewOff, run]);
  return opening;
}

/** The window's one Start. It lives here, so one begun on the welcome keeps its
 * wait and its failure on the device it began on. */
export function useStarting(): Starting {
  const starting = useCall(devicesService.power);
  const [startedId, setStartedId] = useState<string>();
  const start = (id: string) => {
    setStartedId(id);
    void starting.run({ id, on: true });
  };
  return { start, busy: starting.busy, startedId, problem: starting.problem };
}

/** One device's log at a time, in a panel under the stage, and the app on its screen. */
export function useLogsChoice() {
  const [openId, setOpenId] = useState<string>();
  const [app, setApp] = useState<LogApp | null>(null);
  // The button that opened the panel: closing it gives the focus back.
  const opener = useRef<HTMLElement | null>(null);
  const toggle = useCallback((id: string) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpenId((open) => (open === id ? undefined : id));
    setApp(null);
  }, []);
  const close = () => {
    setOpenId(undefined);
    opener.current?.focus();
  };
  return { openId, app, toggle, onApp: setApp, close };
}
