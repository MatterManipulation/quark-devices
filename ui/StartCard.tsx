// The card under an agent's Start of a device in its conversation, drawn in
// Devices' scope from the call's start: what the Start waits for, from the
// state the window draws, with the window's own Cancel or Stop for it; then
// that the device is ready.
import type { CardPropsOf } from "@matter/sdk/window";
import { useCall, useLive } from "@matter/sdk/window";
import { Button, ProblemNotice, StatusDot, Working } from "@matter/ui";
import { devicesService } from "../src/service.js";
import { type StartStage, startStage } from "./start-stage.js";
import type { views } from "./views.js";
import "./card.css";

export function StartCard({ input, result }: CardPropsOf<typeof views, "started">) {
  if (result) return <Ready name={result.ready} />;
  return <Starting id={input.id} />;
}

function Ready({ name }: { name: string }) {
  return (
    <div className="devices-card">
      <StatusDot tone="ok" size="sm" />
      <span className="devices-card-line">{name} is ready</span>
    </div>
  );
}

function Starting({ id }: { id: string }) {
  const state = useLive(devicesService.state);
  const stage = startStage(
    state.devices.find((each) => each.id === id),
    state.guidance,
  );
  if (!stage) return null;
  if (stage.kind === "ready") return <Ready name={stage.name} />;
  return <Waiting id={id} stage={stage} />;
}

/** Each stage's words, and what stops it: the window's own call for it. */
function Waiting({ id, stage }: { id: string; stage: Exclude<StartStage, { kind: "ready" }> }) {
  const power = useCall(devicesService.power);
  const act = useCall(devicesService.act);
  const cancel = stage.kind === "getting" ? stage.cancel : undefined;
  const stop =
    stage.kind === "starting"
      ? { label: "Stop", run: () => void power.run({ id, on: false }), busy: power.busy }
      : cancel
        ? { label: "Cancel", run: () => void act.run({ action: cancel }), busy: act.busy }
        : undefined;
  return (
    <div className="devices-card">
      {/* Nothing works while the person reads the license. */}
      {stage.kind !== "license" && <Working label="Starting" />}
      <span className="devices-card-line">
        {stage.kind === "license"
          ? "Waits for you to accept Google's license"
          : stage.kind === "getting"
            ? stage.line
            : `Starting ${stage.name}`}
        {stage.kind === "getting" && stage.done && (
          <span className="devices-card-more">{stage.done}</span>
        )}
      </span>
      {stop && (
        <Button size="sm" busy={stop.busy} onClick={stop.run}>
          {stop.label}
        </Button>
      )}
      <ProblemNotice className="devices-card-problem" problem={power.problem ?? act.problem} />
    </div>
  );
}
