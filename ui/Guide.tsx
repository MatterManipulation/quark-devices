// A section's state and what the person can do about it, and the steps they follow.
import { useCall } from "@matter/sdk/window";
import { Button, CopyButton, ProblemNotice, SettingRow, StatusDot } from "@matter/ui";
import type { Action, Help, Section, Step } from "../src/service.js";
import { devicesService } from "../src/service.js";
import "./guide.css";

type Working = Extract<Section, { state: "working" }>;
type Problem = Parameters<typeof ProblemNotice>[0]["problem"];
type Needs = Extract<Section, { state: "needs" }>;

/** A section that isn't ready. In the list it shows its line and its buttons; on
 * Setup and Connect, every step. Its runs live here, so one begun while the
 * section needs it keeps going as the section turns to working; once the
 * section is ready it leaves, and what its runs said leaves with it. */
export function Guide({
  section,
  openExternal,
  compact = false,
}: {
  section: Exclude<Section, { state: "ready" }>;
  openExternal: (url: string) => void;
  compact?: boolean;
}) {
  const { act, acting, cancelling } = useActs(openExternal);
  if (section.state === "unavailable")
    return <p className="devices-callout-line">{section.line}</p>;
  if (section.state === "working")
    return (
      <WorkingView
        section={section}
        act={act}
        cancelling={cancelling.busy}
        problem={cancelling.problem}
      />
    );
  return (
    <div className="devices-callout">
      <p className="devices-callout-line">{section.line}</p>
      {compact || section.steps.every((step) => step.kind === "action" && !step.text) ? (
        <ActionButtons section={section} act={act} pending={acting.busy} />
      ) : (
        <Steps steps={section.steps} act={act} pending={acting.busy} openExternal={openExternal} />
      )}
      {acting.problem && <ProblemNotice problem={acting.problem} />}
    </div>
  );
}

/** What a section's buttons do: open the App Store, cancel a download, or
 * run one of Devices' own steps. A cancel runs apart, so it never waits on
 * the run it stops. */
function useActs(openExternal: (url: string) => void) {
  const acting = useCall(devicesService.act);
  const cancelling = useCall(devicesService.act);
  const act = (action: Action) =>
    action.id === "open-app-store"
      ? openExternal(action.url)
      : action.id === "cancel-download"
        ? void cancelling.run({ action: action.id })
        : void acting.run({ action: action.id });
  return { act, acting, cancelling };
}

/** A section as a row of Settings: its name and where it stands, what
 * Devices does for it at the row's end, and any steps the person follows
 * under it. */
export function SetupRow({
  title,
  section,
  openExternal,
}: {
  title: string;
  section: Section;
  openExternal: (url: string) => void;
}) {
  const { act, acting, cancelling } = useActs(openExternal);
  if (section.state === "ready")
    return (
      <SettingRow name={title} description={section.line}>
        <span className="devices-ready">
          <StatusDot tone="ok" /> Ready
        </span>
      </SettingRow>
    );
  if (section.state === "unavailable")
    return <SettingRow name={title} description={section.line} />;
  if (section.state === "working") {
    const { cancel } = section;
    return (
      <SettingRow
        name={title}
        description={section.line}
        note={
          <>
            <progress
              className="devices-setup-progress"
              aria-label={section.line}
              max={section.progress?.total || undefined}
              value={section.progress?.total ? section.progress.done : undefined}
            />
            {cancelling.problem && <ProblemNotice problem={cancelling.problem} />}
          </>
        }
      >
        {cancel && (
          <Button size="sm" busy={cancelling.busy} onClick={() => act(cancel)}>
            Cancel
          </Button>
        )}
      </SettingRow>
    );
  }
  // Only Devices' own steps: their buttons sit at the row's end. Steps the
  // person follows go under it, each with its button.
  const buttonsOnly = section.steps.every((step) => step.kind === "action" && !step.text);
  return (
    <SettingRow
      name={title}
      description={section.line}
      note={
        (!buttonsOnly || acting.problem) && (
          <>
            {!buttonsOnly && (
              <Steps
                steps={section.steps}
                act={act}
                pending={acting.busy}
                openExternal={openExternal}
              />
            )}
            {acting.problem && <ProblemNotice problem={acting.problem} />}
          </>
        )
      }
    >
      {buttonsOnly && <ActionButtons section={section} act={act} pending={acting.busy} />}
    </SettingRow>
  );
}

/** Something under way, with its progress and, where it can stop, Cancel. */
function WorkingView({
  section,
  act,
  cancelling,
  problem,
}: {
  section: Working;
  act: (action: Action) => void;
  cancelling: boolean;
  /** Why Cancel didn't stop it. */
  problem: Problem | undefined;
}) {
  const { cancel } = section;
  return (
    <div className="devices-callout" data-working>
      <p className="devices-callout-line">{section.line}</p>
      <progress
        aria-label={section.line}
        max={section.progress?.total || undefined}
        value={section.progress?.total ? section.progress.done : undefined}
      />
      {cancel && (
        <Button size="sm" busy={cancelling} onClick={() => act(cancel)}>
          Cancel
        </Button>
      )}
      {problem && <ProblemNotice problem={problem} />}
    </div>
  );
}

/** The list's short form: only the steps Devices does, each a button. */
function ActionButtons({
  section,
  act,
  pending,
}: {
  section: Needs;
  act: (action: Action) => void;
  pending: boolean;
}) {
  return section.steps.map(
    (step) =>
      step.kind === "action" && (
        <div key={step.label} className="devices-callout-action">
          {step.text && <p className="devices-callout-note">{step.text}</p>}
          <Button size="sm" variant="primary" busy={pending} onClick={() => act(step.action)}>
            {step.label}
          </Button>
        </div>
      ),
  );
}

/** Steps the person follows, in order, with what Devices can do for each. */
function Steps({
  steps,
  act,
  pending,
  openExternal,
}: {
  steps: readonly Step[];
  /** None where every step is the person's own: no action step shows a button then. */
  act?: (action: Action) => void;
  pending: boolean;
  openExternal: (url: string) => void;
}) {
  return (
    <ol className="devices-steps">
      {steps.map((step) => (
        <li key={step.text}>
          {step.text && <span>{step.text}</span>}
          {step.kind === "command" && <CopyCommand command={step.command} />}
          {step.kind === "link" && (
            <Button size="xs" variant="ghost" onClick={() => openExternal(step.url)}>
              {step.label}
            </Button>
          )}
          {step.kind === "action" && act && (
            <Button size="sm" busy={pending} onClick={() => act(step.action)}>
              {step.label}
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

function CopyCommand({ command }: { command: string }) {
  return (
    <span className="devices-copy">
      <code>{command}</code>
      <CopyButton text={command} label="Copy the command" />
    </span>
  );
}

/** Steps for something only the person can do, such as a USB driver or rule. */
export function HelpView({
  help,
  openExternal,
}: {
  help: Help;
  openExternal: (url: string) => void;
}) {
  return (
    <div className="devices-callout">
      <p className="devices-callout-line">{help.line}</p>
      <Steps steps={help.steps} pending={false} openExternal={openExternal} />
    </div>
  );
}
