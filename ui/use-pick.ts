// What the main area shows: the person's pick and what else is on the stage,
// or Connect a phone over it, and bringing a device's place into view.
import { useCallback, useEffect, useRef, useState } from "react";
import type { DevicesState } from "../src/service.js";
import { onStage } from "./stage.js";

/** Brings a device's place on the stage into view: the person's pick once it's
 * there, and, until they pick, a device agents come to drive, once each time,
 * leaving the person's own scrolling be. */
function useReveal(agents: readonly string[], chosen: string | undefined) {
  const places = useRef(new Map<string, HTMLElement>());
  const place = useCallback((id: string, element: HTMLElement | null) => {
    if (element) places.current.set(id, element);
    else places.current.delete(id);
  }, []);
  const [reveal, setReveal] = useState<{ id: string }>();
  useEffect(() => {
    const id = chosen ?? reveal?.id;
    if (id && id !== "connect")
      places.current.get(id)?.scrollIntoView({ block: "nearest", inline: "start" });
  }, [chosen, reveal]);
  const driven = useRef<ReadonlySet<string>>(new Set());
  const key = agents.join("\n");
  useEffect(() => {
    const now = new Set(key ? key.split("\n") : []);
    const arrived = [...now].find((id) => !driven.current.has(id));
    driven.current = now;
    if (arrived && chosen === undefined) setReveal({ id: arrived });
  }, [key, chosen]);
  return { place, reveal: (id: string) => setReveal({ id }) };
}

/** What the main area shows: the person's pick and what else is on the stage,
 * or Connect a phone over it. The pick stays under Connect, and its device's
 * frame with it, so an install or a Stop begun there runs on. */
export function usePick(
  state: Pick<DevicesState, "devices" | "drivers">,
  route: {
    device: string | undefined;
    connecting: boolean;
    choose: (id: string) => void;
  },
) {
  const { device, connecting } = route;
  const selected = connecting ? "connect" : device;
  const { shown, gone } = onStage(state.devices, device, new Set(Object.keys(state.drivers)));
  const agents = Object.keys(state.drivers).filter((id) => state.drivers[id] === "agents");
  const { place, reveal } = useReveal(agents, selected);
  const choose = (id: string) => {
    route.choose(id);
    // Connect a phone covers the stage and changes nothing on it.
    if (id === "connect") return;
    reveal(id);
  };
  return { selected, connecting, shown, gone: gone && !connecting, place, choose };
}
