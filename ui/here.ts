// Whether the person is at the computer Devices runs on (`useComputer`), for
// what only that computer's own Matter can do (take a dropped file's path, save
// to its disk), and the way from here to its device view.
import { useComputer, useLoopbackPort } from "@matter/sdk/window";
import { AWAY } from "../src/away.js";
import type { DevicesState } from "../src/service.js";

/** Where the person isn't at Devices' computer, its name: "Tower". Nothing
 * where they are, or where nothing says. */
export function useElsewhere(): string | undefined {
  const computer = useComputer();
  return computer && !computer.here ? computer.name : undefined;
}

/** The device view, which answers on its computer's loopback, as reached
 * from here. */
export type View =
  /** Reached at `url`: its own at that computer, and elsewhere Matter's port here. */
  | { readonly kind: "ready"; readonly url: string; readonly token: string }
  /** Elsewhere, on its way. */
  | { readonly kind: "opening" }
  /** Elsewhere, where it can't be reached (a phone), or ended: why, and the
   * press that tries again. */
  | { readonly kind: "away"; readonly why?: { readonly said: string; readonly again: () => void } };

/** The way to the device view, once it is ready; elsewhere carried only
 * while its screen is `visible`. */
export function useView(hub: DevicesState["hub"], visible: boolean): View | undefined {
  const elsewhere = useElsewhere() !== undefined;
  const ready = hub.kind === "ready" ? hub : undefined;
  const carried = useLoopbackPort(
    ready && elsewhere && visible ? Number(new URL(ready.url).port) : undefined,
  );
  if (!ready) return undefined;
  const { token } = ready;
  if (!elsewhere) return { kind: "ready", url: ready.url, token };
  switch (carried.kind) {
    case "open":
      return { kind: "ready", url: `${carried.url}${AWAY}`, token };
    case "unavailable":
      return { kind: "away" };
    case "failed":
      return { kind: "away", why: { said: carried.problem.message, again: carried.again } };
    default:
      return { kind: "opening" };
  }
}
