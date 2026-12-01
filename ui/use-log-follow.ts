// The Logs panel's read of its device's log: a state Matter keeps open while a
// window reads it, shared with any other reader of the same device and app,
// and let go once none does.
import { useRead } from "@matter/sdk/window";
import { devicesService } from "../src/service.js";

/** Reads device `id`'s log, of app `app` or of the whole device (`null`),
 * while `able`: how far it has gone, or why it failed. */
export function useLogFollow(id: string, app: string | null, able: boolean) {
  const read = useRead(devicesService.logFollow, able ? { id, app } : undefined);
  return {
    live: read.kind === "ready" ? read.value : undefined,
    problem: read.kind === "failed" ? read.problem : undefined,
    again: read.again,
  };
}
