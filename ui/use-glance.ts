// A glance at a device, whole: one too big for an answer comes in parts.
import { useCall } from "@matter/sdk/window";
import { useCallback } from "react";
import { devicesService } from "../src/service.js";

/** Takes a glance of a device as an image's address, which no page fetches
 * again; `fresh`, one taken anew. Its parts are all of one taking: gone before
 * they all came, it begins again, once. */
export function useGlance() {
  const { run, busy, problem } = useCall(devicesService.glance);
  const take = useCallback(
    async (id: string, fresh?: true) => {
      for (let again = false; ; again = true) {
        let got = await run({ id, ...(fresh && !again ? { fresh } : {}) });
        for (let image = "", part = 1; got.ok; part++) {
          const { taking, parts, mimeType } = got.value;
          image += got.value.image;
          if (part >= parts) return { ok: true as const, url: `data:${mimeType};base64,${image}` };
          got = await run({ id, rest: { taking, part } });
        }
        if (again || got.problem?.code !== "GLANCE_GONE") return got;
      }
    },
    [run],
  );
  return { take, busy, problem };
}
