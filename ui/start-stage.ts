// Where an agent's Start of a device stands, as the card under its call says
// it: from Devices' own state, the same the window draws. Pure, so it's tested.
import type { BackendAction, Device, Guidance } from "../src/service.js";

export type StartStage =
  /** The emulator's first download waits for the person's yes to Google's
   * license, which Matter asks in the same call. */
  | { readonly kind: "license" }
  /** Getting what the emulator needs: the window's own line, how much of it
   * is done, as the window's bar counts it, and its Cancel. */
  | {
      readonly kind: "getting";
      readonly line: string;
      readonly done?: string;
      readonly cancel?: BackendAction;
    }
  | { readonly kind: "starting"; readonly name: string }
  | { readonly kind: "ready"; readonly name: string };

/** The stage of `device`'s Start; none while the list doesn't have it starting
 * or ready, as before the call's first change shows. */
export function startStage(device: Device | undefined, guidance: Guidance): StartStage | undefined {
  if (!device) return undefined;
  if (device.state === "ready") return { kind: "ready", name: device.name };
  if (device.state !== "starting") return undefined;
  // An emulator's Start gets what it needs first, which the emulators' section says.
  const section = guidance.kind === "sections" ? guidance.emulators : undefined;
  if (device.kind === "emulator" && section?.state === "needs") return { kind: "license" };
  if (device.kind === "emulator" && section?.state === "working") {
    const { progress } = section;
    // Its Cancel is the backend's own; a link the window opens stops nothing.
    const cancel = section.cancel?.id === "open-app-store" ? undefined : section.cancel?.id;
    return {
      kind: "getting",
      line: section.line,
      ...(progress?.total
        ? { done: `${Math.floor((100 * progress.done) / progress.total)}%` }
        : {}),
      ...(cancel ? { cancel } : {}),
    };
  }
  return { kind: "starting", name: device.name };
}
