// Devices' page in Settings: a row for each part, what it needs and the steps to get it.
import type { QuarkViewProps } from "@matter/sdk/window";
import { useLive } from "@matter/sdk/window";
import { SettingRow, SettingsCard } from "@matter/ui";
import { devicesService } from "../src/service.js";
import { SetupRow } from "./Guide.js";
import { SECTIONS, sharedTools } from "./stage.js";

export function SetupPage({ client }: QuarkViewProps) {
  const guidance = useLive(devicesService.state, (state) => state.guidance);
  // A computer that runs none of it has nothing to set up: it says so, once.
  if (guidance.kind === "unsupported")
    return (
      <SettingsCard>
        <SettingRow name={guidance.title} description={guidance.line} />
      </SettingsCard>
    );
  const openExternal = (url: string) => void client.openExternal(url);
  return (
    <SettingsCard>
      {SECTIONS.map(({ title, guide }) =>
        guide === "emulators" && sharedTools(guidance) ? null : (
          <SetupRow
            key={guide}
            title={title}
            section={guidance[guide]}
            openExternal={openExternal}
          />
        ),
      )}
    </SettingsCard>
  );
}
