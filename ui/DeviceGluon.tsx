import type { GluonProps } from "@matter/sdk/window";
import { useLive } from "@matter/sdk/window";
import { ListState, ProblemNotice } from "@matter/ui";
import { devicesService } from "../src/service.js";
import { StageRow } from "./DeviceStage.js";
import { LogsPanel } from "./logs.js";
import { useLogsChoice, useOpening, useStarting } from "./use-device-view.js";
import type { views } from "./views.js";

/** The window's own screen and controls, restricted to this exact device. */
export function DeviceGluonView({ id, client }: GluonProps<typeof views>) {
  const state = useLive(devicesService.state);
  const device = state.devices.find((each) => each.id === id);
  const opening = useOpening(device?.state === "ready" && state.hub.kind === "off");
  const starting = useStarting();
  const logs = useLogsChoice();
  if (!device) return <ListState>This device isn't on this computer anymore.</ListState>;
  if (state.guidance.kind === "unsupported") return <ListState>{state.guidance.line}</ListState>;
  return (
    <main className="devices-main devices-held">
      <ProblemNotice
        problem={
          state.hub.kind === "failed" && device.state === "ready" ? undefined : opening.problem
        }
      />
      <StageRow
        hidden={false}
        shown={[device]}
        named={false}
        sizes={undefined}
        state={state}
        sections={state.guidance}
        starting={starting}
        retry={() => void opening.run()}
        place={() => {}}
        logs={logs}
        client={client}
      />
      {logs.openId === id && (
        <LogsPanel
          id={id}
          name={device.name}
          ready={device.state === "ready"}
          app={logs.app}
          close={logs.close}
        />
      )}
    </main>
  );
}
