/**
 * Control run decisions plan Task 11: one run's decisions, as GET /api/control/groups/:groupId/decisions read them.
 *
 * An entry a landing could not write to the ledger is kept here, with why; it waits for nobody. 纠正 opens the correction only for a decision in the checked-out working
 * tree of a known project, the only place the corrections flow can find it; anywhere else the button stays, disabled,
 * with a note saying why. A settled run that reported nothing says so in so many words (§3.1); an unsettled run may
 * still report, so it says only that its decisions are not final.
 */
import { AllowRequestButtons } from "./AllowRequestButtons.js";
import { useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import type { ControlAction } from "./controlApi.js";
import type { DecisionFlagV1, GroupDecisionsViewV1 } from "./controlTypes.js";
import { MinorTag, MinorToggle, isMinor, visibleByImportance } from "./MinorToggle.js";

type DecisionRun = GroupDecisionsViewV1["tasks"][number]["runs"][number];
/** A group's decisions as the page last read them, or the code its read failed with (fix round 1, Rule 12). */
export type GroupDecisionsRead = GroupDecisionsViewV1 | { failed: string };
type PendingItem = DecisionRun["pending"][number];

export interface RunDecisionsProps {
  groupId: string;
  revision: number;
  run: DecisionRun;
  projectKey: string | null;
  onCommand: (action: ControlAction) => void;
  onCorrect?: (projectKey: string, decisionId: string) => void;
  archived: boolean;
}

const pair = (question: string | null, chose: string | null): string => `${question ?? "—"} → ${chose ?? "—"}`;

function PendingRow(props: { item: PendingItem }): JSX.Element {
  const { item } = props;
  const { t } = useTranslation();
  return (
    <li aria-label={item.pendingId}>
      <MinorTag entry={item} copy="control.decisions" />
      <span>{t(item.state === "approved" ? "control.decisions.approved" : item.state === "allowed" ? (item.allowed?.by === "orca" ? "control.decisions.kept" : "control.decisions.allowed") : "control.decisions.rejected")}</span>{" "}
      {pair(item.question, item.chose)}
      <p className="detail-note">{t("control.decisions.reason", { reason: item.reason })}</p>
    </li>
  );
}

/**
 * Kanban spec 2026-10-20 §9a: a landed decision Orca flagged. Red (danger) while it waits; ratified or corrected it is a
 * plain note. Disagreeing is the 纠正 button beside it (a correction; nothing is reverted).
 */
function FlagLine(props: { flag: DecisionFlagV1 }): JSX.Element {
  const { flag } = props;
  const { t } = useTranslation();
  if (flag.state !== "flagged") return <span className="badge">{t(flag.state === "ratified" ? "control.decisions.flagRatified" : "control.decisions.flagCorrected")}</span>;
  return (
    <>
      <span className="badge" data-tone="danger" data-testid="decision-flagged">{t("control.decisions.flagged")}</span>
      <p className="detail-note">{t("control.decisions.flaggedReason", { source: flag.source, reason: flag.reason })}</p>
    </>
  );
}

export function RunDecisions(props: RunDecisionsProps): JSX.Element {
  const { run, projectKey } = props;
  const { t } = useTranslation();
  // Reported-decisions spec 2026-10-20 §6: each list shows its major entries and holds the minor ones behind its own control.
  const [showMinor, setShowMinor] = useState({ pending: false, decisions: false, unlanded: false });
  const toggle = (list: keyof typeof showMinor) => (next: boolean) => setShowMinor((current) => ({ ...current, [list]: next }));
  const pending = visibleByImportance(run.pending, showMinor.pending);
  const decisions = visibleByImportance(run.decisions, showMinor.decisions);
  const unlanded = visibleByImportance(run.unlanded, showMinor.unlanded);
  const reportedLine = !run.settled ? "control.decisions.notSettled"
    : run.reported === "absent" ? "control.decisions.notReported"
    : run.reported === "malformed" ? "control.decisions.malformed"
    : run.reported === "unreadable" ? "control.decisions.unreadable"
    : null;
  return (
    <section aria-label={t("control.decisions.region", { runId: run.runId })}>
      <h5>{t("control.decisions.region", { runId: run.runId })}</h5>
      {reportedLine !== null && <p>{t(reportedLine)}</p>}
      {pending.length > 0 && (
        <ul>
          {pending.map((item) => (
            <PendingRow key={item.pendingId} item={item} />
          ))}
        </ul>
      )}
      <MinorToggle entries={run.pending} showMinor={showMinor.pending} onToggle={toggle("pending")} copy="control.decisions" list="pending" />
      {decisions.length > 0 && (
        <ul>
          {decisions.map((decision) => {
            const correctable = decision.where === "working-tree" && projectKey !== null;
            return (
              <li key={decision.id} aria-label={decision.id}>
                <MinorTag entry={decision} copy="control.decisions" /><code>{decision.id}</code> {pair(decision.question, decision.chose)}
                {decision.where === "group-branch" && <> · {t("control.decisions.notIntegrated")}</>}{" "}
                {decision.flag != null && <FlagLine flag={decision.flag} />}
                {decision.flag?.state === "flagged" && (
                  <AllowRequestButtons groupId={props.groupId} revision={props.revision} request={{ kind: "flagged-decision", decisionId: decision.id }} archived={props.archived} onCommand={props.onCommand} />
                )}
                {decision.flag?.state === "flagged" && (
                  <button type="button" disabled={props.archived}
                    onClick={() => props.onCommand({ verb: "ratify-flagged-decision", groupId: props.groupId, expectedRevision: props.revision, payload: { decisionId: decision.id } })}>
                    {t("control.decisions.ratify")}
                  </button>
                )}
                <button type="button" disabled={!correctable}
                  onClick={() => { if (correctable) props.onCorrect?.(projectKey, decision.id); }}>
                  {t("control.decisions.correct")}
                </button>
                {!correctable && <p className="detail-note">{t("control.decisions.correctUnavailable")}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <MinorToggle entries={run.decisions} showMinor={showMinor.decisions} onToggle={toggle("decisions")} copy="control.decisions" list="decisions" />
      {run.unlanded.length > 0 && (
        <>
          <h5>{t("control.decisions.unlanded")}</h5>
          {unlanded.length > 0 && (
            <ul aria-label={t("control.decisions.unlanded")}>
              {unlanded.map((entry) => <li key={entry.entryIndex}><MinorTag entry={entry} copy="control.decisions" />{pair(entry.question, entry.chose)}</li>)}
            </ul>
          )}
          <MinorToggle entries={run.unlanded} showMinor={showMinor.unlanded} onToggle={toggle("unlanded")} copy="control.decisions" list="unlanded" />
        </>
      )}
    </section>
  );
}
