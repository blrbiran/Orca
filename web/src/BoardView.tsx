/**
 * Kanban spec 2026-10-20 §4: the board, in its own tab -- how the person watches Orca take confirmed groups to done.
 * Groups only (task state is the scheduler's); columns come from the server's summary (groupCategory.ts boardColumn).
 * A drag is weak: an allowed drop sends exactly one existing command (boardDrop), any other drop is refused on the page
 * and the card stays where the summary puts it. A second view draws the person's edges between groups (§3.3, §9a.5).
 */
import type { GroupCardVerb } from "./controlApi.js";
import { hashFor } from "./sections.js";
import { useId, useState } from "react";
import type { DragEvent, JSX } from "react";
import { useTranslation } from "react-i18next";
import type { ControlAction } from "./controlApi.js";
import { CardGoal } from "./CardGoal.js";
import type { FlowListV1, GroupSummaryV1, TerminalCountV1 } from "./controlTypes.js";
import { BOARD_COLUMNS, boardColumn, boardDrop, groupLed, needsAttention, terminalCountIn, type BoardColumn } from "./groupCategory.js";
import { GroupGraph } from "./GroupGraph.js";
import { currentLanguage, enumText, groupStateText } from "./i18n.js";
import { useClock } from "./clock.js";
import { formatTokens, shortTokens } from "./TokenInput.js";
import { inScope, type GroupScope } from "./projectScope.js";
import { boardCard as card, boardCardBadge as cardBadge, boardCardName as cardName, boardCardOpen as cardOpen, boardColumnBox as columnBox, groupCardLead } from "./ui/classes.js";
import { GroupActionsMenu } from "./GroupActionsMenu.js";
import type { ControlRefusal } from "./controlState.js";
import { minutesSince, updatedText } from "./relativeTime.js";
import { KNOWN_FAILURE_CAUSES, knownCause } from "./RunReason.js";
import { expectedText } from "./TaskDetail.js";
import { SuiteCountNotice } from "./GroupFullSuiteWarning.js";

export interface BoardPrefs { view: "board" | "graph"; showArchived: boolean }

export interface BoardViewProps {
  prefs?: BoardPrefs;
  onPrefs?: (prefs: BoardPrefs) => void;
  groups: GroupSummaryV1[];
  epoch?: string;
  scope: GroupScope;
  repoLabel?: (repoId: string) => string;
  onOpen: (group: GroupSummaryV1) => void;
  /** Tester #552: a needs-you draft's "Open to confirm" -- the group's preparation region, where the confirm button is. */
  onPrepare?: (group: GroupSummaryV1) => void;
  onCommand: (action: ControlAction) => void;
  /** Tester #94: a card menu's archive and unarchive, through the same channel as a Tasks card (App's sendGroupCardAction). */
  onGroupAction?: (groupId: string, verb: GroupCardVerb, repoId: string) => void;
  /** A refused card action, said on its card as on Tasks. */
  groupRefusals?: Record<string, ControlRefusal>;
  /** Flow engine spec §14.1: flow runs, each a card for its parent with a template badge (children are never cards). */
  flows?: FlowListV1["runs"];
  onOpenFlow?: (flowRunId: string) => void;
  /** Plan Task 10-B: what the board shows first, top left under its title (the flow start button). */
  toolbar?: JSX.Element;
  /** Tests pin the clock; the page reads it every 30 s (the cards' "updated N min ago"). */
  now?: number;
  /**
   * #646e spec §3 item 2, §7.6: the server's terminal counts. When given, the Archived column counts them (both kinds) plus
   * its flow cards, and the empty state counts them too; its cards are only the terminal groups loaded under Show archived.
   */
  terminalCounts?: readonly TerminalCountV1[];
}

const cardGoal = "my-1";

type FlowRun = FlowListV1["runs"][number];
/** A flow run's column: waiting on the person, running, or finished (stopped runs end there too, with their state). */
export function flowColumn(run: FlowRun): BoardColumn {
  if (run.state === "paused" || run.needsYou > 0) return run.state === "done" || run.state === "stopped" ? "done" : "needs-you";
  return run.state === "done" || run.state === "stopped" ? "done" : "running";
}
/** The template's id from its ref (`builtin/<id>@<version>`). */
const templateOf = (ref: string): string => ref.replace(/^builtin\//, "").replace(/@\d+$/, "");

function FlowCard(props: { run: FlowRun; onOpen: () => void }): JSX.Element {
  const { t } = useTranslation();
  const { run } = props;
  return (
    <li className={card} data-testid={`board-flow-${run.flowRunId}`}>
      <button type="button" className={cardOpen} title={t("board.card.openFlow")} onClick={props.onOpen}>{run.flowRunId} · {t(`flow.state.${run.state}`, { defaultValue: run.state })}</button>
      <span className={`badge ${cardBadge}`} data-tone="info" data-testid="board-flow-badge">{t("board.card.flowTemplate", { template: templateOf(run.templateRef) })}</span>
      {run.scheduled != null && <span className={`badge ${cardBadge}`} data-tone="info" data-testid="board-flow-scheduled">{t("board.card.scheduled", { name: run.scheduled.name })}</span>}
      {run.dir !== null && <p className={cardGoal}>{run.dir}</p>}
      {run.needsYou > 0 && <p className="detail-note" data-testid="board-card-reason">{t("board.card.flowNeedsYou", { count: run.needsYou })}</p>}
      <p className="detail-note num">{t("board.card.flowPool", { drawn: shortTokens(run.poolDrawn), pool: shortTokens(run.poolTokens) })}</p>
    </li>
  );
}

/** Why a needs-you card needs the person, in the order the list's attention rule checks it. */
function needsYouReason(group: GroupSummaryV1): "refused" | "stopping" | "blocked" | "recovery" | null {
  if (!needsAttention(group)) return null;
  if (group.orchestration?.refusal?.persistent === true) return "refused";
  // Issue #218: a pause is not why a card needs you (the stop-state badge already says it); the real reason follows.
  if (group.stopState != null && group.stopState !== "handoff-complete" && group.stopState !== "paused") return "stopping";
  if ((group.counts?.blocked ?? 0) > 0 || group.state === "blocked") return "blocked";
  // Tester #552: a draft whose automatic confirm waits for the person -- its own line says why, not "recovery".
  if (group.awaitingConfirm !== undefined) return null;
  return "recovery";
}

function BoardCard(props: { group: GroupSummaryV1; epoch?: string; advisoryScope: string; repoText: string; now: number; onOpen: () => void; onPrepare?: () => void; onDragging?: (group: GroupSummaryV1 | null) => void;
  onAction?: BoardViewProps["onGroupAction"]; onCommand: (action: ControlAction) => void; refusal?: ControlRefusal }): JSX.Element {
  const { t } = useTranslation();
  const { group } = props;
  const base = useId();
  const o = group.orchestration;
  const waiting = o?.state === "waiting-prerequisite" ? t("board.card.waitingFor", { groups: o.waitingFor.join(", ") })
    : o?.state === "waiting-slot" ? t("board.card.waitingSlot")
    : o?.state === "held" ? t("board.card.held") : null;
  const reason = needsYouReason(group);
  const facts = group.card;
  const causeText = (cause: string): string => (KNOWN_FAILURE_CAUSES as readonly string[]).includes(cause) ? t(`control.failureCause.label.${knownCause(cause)}`) : cause;
  const hasTasks = group.completion !== undefined && group.completion.total > 0;
  const updatedAt = group.updatedAt ?? null;
  const onDragStart = (event: DragEvent<HTMLElement>): void => { event.dataTransfer.setData("text/plain", group.groupId); props.onDragging?.(group); };
  return (
    <li className={card} draggable onDragStart={onDragStart} onDragEnd={() => props.onDragging?.(null)} data-testid={`board-card-${group.groupId}`}>
      {/* Tester #94: the same menu as a Tasks card, so pause, resume and archive need no drag; pause and resume are the
          commands a drag sends (cardDispatchVerb), archive goes through the Tasks card's channel. */}
      <GroupActionsMenu group={group} onOpen={props.onOpen} onAction={props.onAction} refusal={props.refusal}
        onDispatch={(verb) => props.onCommand({ verb, groupId: group.groupId, expectedRevision: group.commandRevision, payload: {} })}>{(onContextMenu) => (
        // Tester #49: the card's title says where it leads -- a clarifying group opens its requirement (App's onOpen).
        // Tester #17: what the group is for leads, as on a Tasks card; the id and state are the small line and its name.
        <button type="button" className={cardOpen} title={t(group.state === "clarifying" ? "board.card.openRequirement" : "board.card.openGroup")} onClick={props.onOpen}
          onContextMenu={onContextMenu} aria-labelledby={`${base}-name`} aria-describedby={`${base}-goal`}>
          <span id={`${base}-goal`} className={groupCardLead}><CardGoal group={group} className={cardGoal} /></span>
          <span id={`${base}-name`} className={cardName}>
            {/* Ruling H8: the status light; decorative, the state is in this text. */}
            <span className="led" data-led={groupLed(group)} aria-hidden="true" />
            {/* Tester #370: an archived group reads archived (was <stored state>). */}
            {group.groupId} · {groupStateText(group)}{props.repoText}
          </span>
        </button>
      )}</GroupActionsMenu>
      {group.completion !== undefined && group.completion.total > 0 && (
        <progress value={group.completion.done} max={group.completion.total}
          aria-label={t("control.groupCard.progress", { done: group.completion.done, total: group.completion.total })} />
      )}
      {/* Tester #73/#90: how far the group is (done/total tasks) and when it last did anything, from what the summary carries. */}
      {(hasTasks || updatedAt !== null) && (
        <p className="flex flex-wrap gap-x-2 text-xs text-muted tabular-nums" data-testid="board-card-meta">
          {hasTasks && <span data-testid="board-card-tasks">{t("board.card.tasksDone", { done: group.completion!.done, total: group.completion!.total })}</span>}
          {updatedAt !== null && <time data-testid="board-card-updated" dateTime={new Date(updatedAt).toISOString()} title={new Date(updatedAt).toLocaleString(currentLanguage())}>{updatedText(t, minutesSince(props.now, updatedAt))}</time>}
        </p>
      )}
      {group.debug !== undefined && <span className={`badge ${cardBadge}`} data-tone="info">{t("board.card.debug", { correctionId: group.debug.correctionId })}</span>}
      {group.systemDebug !== undefined && <span className={`badge ${cardBadge}`} data-tone="info" data-testid="board-card-system-debug">{t("board.card.systemDebug", { groupId: "groupId" in group.systemDebug.source ? group.systemDebug.source.groupId : group.systemDebug.source.kind === "model-review" ? group.systemDebug.source.target : group.systemDebug.source.reviewGroupId, kind: t(`board.card.systemDebugKind.${group.systemDebug.source.kind}` as const) })}</span>}
      {(group.escalation ?? []).map((entry) => (
        <p key={entry.taskId} className="detail-note" data-testid="board-card-escalation">
          {entry.state === "debugging" ? t("board.card.escalating", { taskId: entry.taskId, debugGroupId: entry.debugGroupId })
            : entry.state === "rerunning" ? t("board.card.rerunning", { taskId: entry.taskId })
            // Issue #217: `reason` is the debug ladder's own result (debug-failed), not why the task failed; when the card
            // knows that task's original cause it says that, so "automatic debugging" and "provider limit" do not read as two faults.
            : facts?.firstFailure != null && facts.firstFailure.taskId === entry.taskId
              ? t("board.card.escalationExhaustedCause", { taskId: entry.taskId, cause: causeText(facts.firstFailure.cause) })
              : t("board.card.escalationExhausted", { taskId: entry.taskId, reason: entry.reason ?? "" })}
        </p>
      ))}
      {(group.criteriaReviews ?? []).filter((entry) => entry.state === "failed" || entry.state === "debugging").map((entry) => (
        <p key={entry.debugGroupId} className="detail-note" data-testid="board-card-criteria-review">
          {entry.state === "debugging" ? t("board.card.criteriaReviewDebugging", { taskId: entry.taskId })
            : t("board.card.criteriaReviewFailed", { taskId: entry.taskId, reason: entry.reason ?? "" })}
        </p>
      ))}
      {/* Tester follow-up E §5 (#241): the group's final tree failed its tasks' checks, so it is not done. */}
      {(group.requirementReview?.state === "reviewing" || group.requirementReview?.state === "not-passed") && (
        <p className="detail-note" data-tone={group.requirementReview.state === "not-passed" ? "danger" : "info"} data-testid="board-card-review">{t("control.review.board", { state: t(`control.review.state.${group.requirementReview.state}`) })}</p>
      )}
      {props.epoch !== undefined && <SuiteCountNotice group={group} epoch={props.epoch} scope={props.advisoryScope} />}
      {/* #370 review 2 (M-e1): a failed acceptance is named once -- by the group problem line below, which carries its answer. */}
      {group.acceptance?.result === "failed" && group.groupProblem?.why !== "group-acceptance-failed" && (
        <p className="detail-note" data-tone="danger" data-testid="board-card-acceptance">{t("control.groupAcceptance.boardFailed", { command: group.acceptance.commands.at(-1)?.command ?? "?" })}</p>
      )}
      {/* Tester #359 review (I3): the group's own problem, with the first command that answers it -- as firstFailure's below. */}
      {group.groupProblem != null && (
        <p className="detail-note" data-tone="danger" data-testid="board-card-group-problem">
          {t("board.card.groupProblem", { code: group.groupProblem.code })} <code className="select-all">{group.groupProblem.next[0]}</code>{" "}
          <button type="button" className="btn-quiet" onClick={() => { void navigator.clipboard?.writeText(group.groupProblem!.next[0]!); }}>{t("board.card.copyCommand")}</button>
        </p>
      )}
      {group.acceptance?.result === "failed" && (
        <div className="detail-note" data-testid="board-card-acceptance-diagnostics">
          {(group.acceptance.identityComparisons ?? []).map((comparison, index) => <div key={`${comparison.command}:${index}`}>
            {comparison.reason !== undefined && <p>{t(`control.groupAcceptance.diagnostics.reason.${comparison.reason}` as const, { command: comparison.command })}</p>}
            {comparison.tipAttempts.length > 1 && (() => {
              const red = comparison.tipAttempts.filter((attempt) => attempt.exit !== "0");
              const details = red.map((attempt) => attempt.reportedFailures == null
                ? t("control.groupAcceptance.diagnostics.retryUnparsed")
                : t("control.groupAcceptance.diagnostics.retryFailure", { failures: attempt.reportedFailures, blocks: attempt.blockCount ?? 0 })).join("; ");
              return <p>{t("control.groupAcceptance.diagnostics.retry", { command: comparison.command,
                exits: comparison.tipAttempts.map((attempt) => attempt.exit).join(", "), details })}</p>;
            })()}
          </div>)}
          {group.acceptance.evidence?.baselineCount?.state === "unavailable" && <p>{t("control.groupAcceptance.diagnostics.countUnavailable")}</p>}
          {group.acceptance.evidence?.baselineCount?.state === "counted" && group.acceptance.evidence.baselineCount.tests !== null
            && group.acceptance.evidence.tests !== null && <p>{t("control.groupAcceptance.diagnostics.counts", { tip: group.acceptance.evidence.tests, base: group.acceptance.evidence.baselineCount.tests })}</p>}
          {group.acceptance.evidence?.shortfall !== undefined && <p>{t("control.groupAcceptance.diagnostics.shortfall", {
            tip: group.acceptance.evidence.shortfall.tests, base: group.acceptance.evidence.shortfall.baselineTests,
          })}</p>}
        </div>
      )}
      {group.acceptance?.result === "failed" && (
        <div className="detail-note" data-testid="board-card-acceptance-diagnostics">
          {(group.acceptance.identityComparisons ?? []).map((comparison, index) => <div key={`${comparison.command}:${index}`}>
            {comparison.reason !== undefined && <p>{t(`control.groupAcceptance.diagnostics.reason.${comparison.reason}` as const, { command: comparison.command })}</p>}
            {comparison.tipAttempts.length > 1 && (() => {
              const red = comparison.tipAttempts.filter((attempt) => attempt.exit !== "0");
              const details = red.map((attempt) => attempt.reportedFailures == null
                ? t("control.groupAcceptance.diagnostics.retryUnparsed")
                : t("control.groupAcceptance.diagnostics.retryFailure", { failures: attempt.reportedFailures, blocks: attempt.blockCount ?? 0 })).join("; ");
              return <p>{t("control.groupAcceptance.diagnostics.retry", { command: comparison.command,
                exits: comparison.tipAttempts.map((attempt) => attempt.exit).join(", "), details })}</p>;
            })()}
          </div>)}
          {group.acceptance.evidence?.baselineCount?.state === "unavailable" && <p>{t("control.groupAcceptance.diagnostics.countUnavailable")}</p>}
          {group.acceptance.evidence?.baselineCount?.state === "counted" && group.acceptance.evidence.baselineCount.tests !== null
            && group.acceptance.evidence.tests !== null && <p>{t("control.groupAcceptance.diagnostics.counts", { tip: group.acceptance.evidence.tests, base: group.acceptance.evidence.baselineCount.tests })}</p>}
          {group.acceptance.evidence?.shortfall !== undefined && <p>{t("control.groupAcceptance.diagnostics.shortfall", {
            tip: group.acceptance.evidence.shortfall.tests, base: group.acceptance.evidence.shortfall.baselineTests,
          })}</p>}
        </div>
      )}
      {group.stopState !== null && <span className={`badge ${cardBadge}`}>{enumText("stopState", group.stopState)}</span>}
      {waiting !== null && <p className="detail-note">{waiting}</p>}
      {reason !== null && <p className="detail-note" data-testid="board-card-reason">{t(`board.card.reason.${reason}` as const)}</p>}
      {/* Tester #552: why Orca leaves this draft's confirm to the person, and the way to the confirm button. */}
      {group.awaitingConfirm !== undefined && needsAttention(group) && (
        <p className="detail-note" data-tone="warn" data-testid="board-card-confirm-waits">
          {t(`board.card.confirmWaits.${group.awaitingConfirm}` as const)}{" "}
          <button type="button" className="btn-quiet" onClick={props.onPrepare ?? props.onOpen}>{t("board.card.openToConfirm")}</button>
        </p>
      )}
      {facts !== undefined && (
        // Issue #84: the budget's figures short (K/M/B), the exact ones in the title. Tester #438: once anything is
        // reserved, used/limit alone reads as free budget, so the card names the reserve and what a claim actually sees.
        <p className="detail-note num" data-testid="board-card-budget" title={[facts.budget.usedTokens, facts.budget.limitTokens, facts.budget.reservedTokens, facts.budget.headroomTokens].flatMap((n) => (n === null ? [] : [formatTokens(n, currentLanguage())])).join(" / ")}>
          {facts.budget.limitTokens === null ? t("board.card.budgetUnlimited", { used: shortTokens(facts.budget.usedTokens) })
            : facts.budget.reservedTokens > 0 || (facts.budget.headroomTokens ?? 1) === 0
              ? t("board.card.budgetReserved", { used: shortTokens(facts.budget.usedTokens), limit: shortTokens(facts.budget.limitTokens), reserved: shortTokens(facts.budget.reservedTokens), headroom: shortTokens(facts.budget.headroomTokens ?? 0) })
              : t("board.card.budget", { used: shortTokens(facts.budget.usedTokens), limit: shortTokens(facts.budget.limitTokens) })}
          {facts.pendingDecisions > 0 ? ` · ${t("board.card.decisions", { count: facts.pendingDecisions })}` : ""}
          {facts.firstFailure !== null ? ` · ${t("board.card.failure", { taskId: facts.firstFailure.taskId, cause: causeText(facts.firstFailure.cause) })}` : ""}
        </p>
      )}
      {/* Budget defaults spec 2026-11-11 §7 item 4: an unlimited group's estimate as an expectation -- shown, never enforced. */}
      {facts?.expectation !== undefined && (
        <p className="detail-note num" data-testid="board-card-expectation">{expectedText({ tokens: facts.expectation.expectedTokens, usedTokens: facts.expectation.usedTokens })}</p>
      )}
      {facts?.firstFailure?.failingCommand !== undefined && (
        <p className="detail-note break-all">{t("board.card.failedCheck")} <code>{facts.firstFailure.failingCommand}</code></p>
      )}
      {/* Tester #229 (plan follow-up B, T1/T10): a run blocked after landing resumes in place; the failure names the command. */}
      {facts?.firstFailure?.next !== undefined && (
        <p className="detail-note" data-testid="board-card-failure-next">
          {t("board.card.failureNext")} <code className="select-all">{facts.firstFailure.next}</code>{" "}
          <button type="button" className="btn-quiet" onClick={() => { void navigator.clipboard?.writeText(facts.firstFailure!.next!); }}>{t("board.card.copyCommand")}</button>
        </p>
      )}
      {(facts?.firstFailure?.alternatives ?? []).map((command) => (
        <p key={command} className="detail-note" data-testid="board-card-failure-alternative">
          {t("board.card.failureAlternative")} <code className="select-all">{command}</code>{" "}
          <button type="button" className="btn-quiet" onClick={() => { void navigator.clipboard?.writeText(command); }}>{t("board.card.copyCommand")}</button>
        </p>
      ))}
      {/* Tester #295 residue (follow-up K): the one note the card carries -- continue at a pause restarts the task afresh. */}
      {facts?.firstFailure?.note !== undefined && facts.firstFailure.cause === "usage-paused" && (
        <p className="detail-note" data-tone="warn" data-testid="board-card-failure-note">{t("control.budgetState.restartsFresh")}</p>
      )}
      {/* Checks spec 2026-10-22 §7: a model review's findings this group is involved in -- major red, minor grey (P5). */}
      {(facts?.reviewFindings?.major ?? 0) > 0 && <span className={`badge ${cardBadge}`} data-tone="danger" data-testid="board-card-findings-major">{t("board.card.findingsMajor", { count: facts!.reviewFindings!.major })}</span>}
      {(facts?.reviewFindings?.minor ?? 0) > 0 && <span className={`badge ${cardBadge}`} data-testid="board-card-findings-minor">{t("board.card.findingsMinor", { count: facts!.reviewFindings!.minor })}</span>}
      {/* Session 3cfc2e73 D2: a run went over its grant in a group that was not blocked (no token limit). */}
      {group.overGrant === true && <span className={`badge ${cardBadge}`} data-tone="warn" data-testid="board-card-over-grant">{t("board.card.overGrant")}</span>}
      {/* Tester follow-up G spec §2.4/§2.5: amber, never a stop -- over an expectation; a pause or a cap waits on a person. */}
      {(facts?.budgetAlerts?.overExpectation ?? 0) > 0 && <span className={`badge ${cardBadge}`} data-tone="warn" data-testid="board-card-over-expectation">{t("board.card.overExpectation", { count: facts!.budgetAlerts!.overExpectation })}</span>}
      {(facts?.budgetAlerts?.waitingDecision ?? 0) > 0 && <span className={`badge ${cardBadge}`} data-tone="warn" data-testid="board-card-waiting-decision">{t("board.card.waitingDecision", { count: facts!.budgetAlerts!.waitingDecision })}</span>}
      {(facts?.budgetAlerts?.groupCapReached ?? 0) > 0 && <span className={`badge ${cardBadge}`} data-tone="warn" data-testid="board-card-group-cap">{t("board.card.groupCapReached", { count: facts!.budgetAlerts!.groupCapReached })}</span>}
    </li>
  );
}

export const BOARD_PREFS: BoardPrefs = { view: "board", showArchived: false };

export function BoardView(props: BoardViewProps): JSX.Element {
  const { t } = useTranslation();
  const ticking = useClock(30_000);
  const now = props.now ?? ticking;
  // Tester #91: App owns these, since the Board unmounts when hidden and Back should find it as it was; on its own it keeps them.
  const [ownPrefs, setOwnPrefs] = useState(BOARD_PREFS);
  const prefs = props.prefs ?? ownPrefs;
  const { view, showArchived } = prefs;
  const setPrefs = props.onPrefs ?? setOwnPrefs;
  const setView = (next: BoardPrefs["view"]): void => setPrefs({ ...prefs, view: next });
  const setShowArchived = (next: boolean): void => setPrefs({ ...prefs, showArchived: next });
  const [refusal, setRefusal] = useState<string | null>(null);
  // Tester #54: the card being dragged, so each column can say before the drop whether it takes it (boardDrop decides).
  const [dragging, setDragging] = useState<GroupSummaryV1 | null>(null);
  const scope = props.scope;
  if (scope.kind === "unresolved") return <p role="note">{t("project.listUnavailable")}</p>;
  const groups = props.groups.filter((group) => inScope(scope, group.repoId));
  // A run on a folder belongs to no project (null): it is shown in every scope; one tied to a project, in that project's.
  const flows = (props.flows ?? []).filter((run) => run.projectId === null || inScope(scope, run.projectId));
  const label = (repoId: string): string => (scope.kind === "all" ? ` · ${props.repoLabel?.(repoId) ?? repoId}` : "");
  const columns = BOARD_COLUMNS.filter((column) => column !== "archived" || showArchived);
  const counts = props.terminalCounts;
  const terminalCount = counts === undefined ? null : terminalCountIn(counts, scope, {});
  const empty = (terminalCount === null ? groups.length : groups.filter((group) => group.archived !== true).length + terminalCount) === 0;

  const drop = (to: BoardColumn) => (event: DragEvent<HTMLElement>): void => {
    event.preventDefault();
    setDragging(null);
    const group = groups.find((candidate) => candidate.groupId === event.dataTransfer.getData("text/plain"));
    if (group === undefined) return;
    const decided = boardDrop(group, to);
    if ("refused" in decided) {
      if (decided.refused !== "same") setRefusal(t("board.dropRefused", { groupId: group.groupId, column: t(`board.column.${to}` as const) }));
      return;
    }
    setRefusal(null);
    props.onCommand({ verb: decided.verb, groupId: group.groupId, expectedRevision: group.commandRevision, payload: {} });
  };

  return (
    <section aria-label={t("board.title")}>
      <h2>{t("board.title")}</h2>
      {props.toolbar !== undefined && <div className="mb-3">{props.toolbar}</div>}
      <div role="group" aria-label={t("board.viewChoice")}>
        <button type="button" aria-pressed={view === "board"} onClick={() => setView("board")}>{t("board.viewBoard")}</button>
        <button type="button" aria-pressed={view === "graph"} onClick={() => setView("graph")}>{t("board.viewGraph")}</button>
        {view === "board" && (
          <label><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.currentTarget.checked)} />{t("board.showArchived")}</label>
        )}
      </div>
      {refusal !== null && <p role="alert" data-testid="board-refusal">{refusal}</p>}
      {/* Tester #87: one line for an empty Board says what to do next; its columns stay quiet. */}
      {empty && flows.length === 0 && <p data-testid="board-empty">{t("board.empty")} <a href={hashFor("requirements")}>{t("control.startFromRequirement")}</a></p>}
      {view === "graph" ? <GroupGraph groups={groups} onCommand={props.onCommand}
        onOpen={(groupId) => { const group = groups.find((each) => each.groupId === groupId); if (group !== undefined) props.onOpen(group); }} /> : (
        <div className="flex items-start gap-3 overflow-x-auto">
          {columns.map((column) => {
            const cards = groups.filter((group) => boardColumn(group) === column);
            const flowCards = flows.filter((run) => flowColumn(run) === column);
            const decided = dragging === null ? null : boardDrop(dragging, column);
            const dropState = decided === null ? undefined : "verb" in decided ? "allowed" : decided.refused === "same" ? undefined : "refused";
            return (
              // The drop stays accepted everywhere so a refused drop still says why (board.dropRefused); the marking is the
              // before-the-drop half of the same answer.
              <section key={column} className={columnBox} aria-label={t(`board.column.${column}` as const)} data-column={column} data-drop={dropState}
                onDragOver={(event) => event.preventDefault()} onDrop={drop(column)}>
                <h3>{t(`board.column.${column}` as const)} <span className="nav-count">{(column === "archived" && terminalCount !== null ? terminalCount : cards.length) + flowCards.length}</span></h3>
                {decided !== null && "verb" in decided && <p className="mb-1.5 text-xs text-accent" data-testid={`board-drop-hint-${column}`}>{t(`board.dropHint.${decided.verb}` as const)}</p>}
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {cards.map((group) => <BoardCard key={group.groupId} group={group} epoch={props.epoch} advisoryScope={JSON.stringify(props.scope)} repoText={label(group.repoId)} now={now} onOpen={() => props.onOpen(group)} onPrepare={props.onPrepare === undefined ? undefined : () => props.onPrepare!(group)} onDragging={setDragging}
                    onAction={props.onGroupAction} onCommand={props.onCommand} {...(props.groupRefusals?.[group.groupId] === undefined ? {} : { refusal: props.groupRefusals[group.groupId] })} />)}
                  {flowCards.map((run) => <FlowCard key={run.flowRunId} run={run} onOpen={() => props.onOpenFlow?.(run.flowRunId)} />)}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
