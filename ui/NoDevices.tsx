// The stage while nothing is listed: no empty device, as there is nothing to
// pick. What Devices can show on this computer, each kind with its one next
// step, or the reason Setup gives for one that can't run here.
import { useSidebar } from "@matter/ui";
import type { ReactNode } from "react";
import type { Device } from "../src/service.js";
import { Guide } from "./Guide.js";
import { SECTIONS, type Sections } from "./stage.js";
import "./none.css";

/** A kind that is ready with none listed: the step that lists one. Android
 * emulators ready always list Devices' own, so they have none. */
const NEXT: Partial<Record<Device["kind"], string>> = {
  phone: "Plug one in by USB with USB debugging on.",
  simulator: "Add one in Xcode: Window, then Devices and Simulators.",
};

/** Words on the stage in place of a device, a quiet column in its middle. */
export function StageNote({ children }: { children: ReactNode }) {
  return (
    <div className="devices-none">
      <div className="devices-none-body">{children}</div>
    </div>
  );
}

export function NoDevices({
  sections,
  choose,
  openExternal,
}: {
  sections: Sections;
  choose: (id: string) => void;
  openExternal: (url: string) => void;
}) {
  // The list's Connect link, said here only while the list isn't drawn beside it.
  const { collapsed } = useSidebar();
  return (
    <StageNote>
      {SECTIONS.map(({ kind, title, guide }) => {
        const section = sections[guide];
        const next = NEXT[kind];
        if (section.state === "ready" && !next) return null;
        return (
          <section key={kind} className="devices-none-kind" aria-label={title}>
            <h2>{title}</h2>
            {section.state === "ready" ? (
              <>
                <p>{next}</p>
                {kind === "phone" && collapsed && (
                  <button
                    type="button"
                    className="devices-quiet-link"
                    onClick={() => choose("connect")}
                  >
                    Connect a phone over Wi-Fi or USB
                  </button>
                )}
              </>
            ) : (
              <Guide section={section} openExternal={openExternal} />
            )}
          </section>
        );
      })}
    </StageNote>
  );
}
