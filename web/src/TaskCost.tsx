import { useEffect, useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import type { GroupViewV1 } from "./controlTypes.js";
import i18n from "./i18n.js";
import { fetchRunResults } from "./resultApi.js";
import { shortTokens } from "./TokenInput.js";
import { COST_LONG_RUNNING_MS, COST_MIN_COMPARABLE_TASKS, costRunOfView, sumCheckRetries, taskCosts, type CostReason, type TaskCost } from "../../src/shared/taskCost.js";
import type { CheckRetry } from "./controlTypes.js";

/**
 * Tester #321 part C: what each task has cost over all its runs, against the group median over its finished peers (else the
 * repository's median frozen at confirm) -- the
 * same computation `orca group brief` and `orca task show` print (src/control/taskCost.ts). A notice only: nothing here
 * pauses, stops or changes a run, a budget or a retry.
 */
export function groupTaskCosts(view: GroupViewV1, now: number): TaskCost[] {
  // Spec 2026-12-21-task-cost-reference-design.md D3/D4: the group's frozen history reference is the comparison before
  // three of its own tasks have finished, as on the server.
  return taskCosts(view.runs.map(costRunOfView), now, view.costReference ?? null);
}

const minutes = (ms: number): number => Math.round(ms / 60_000);

function ownText(cost: TaskCost): string {
  // Unknown usage is not 0 (review ruling 2026-11-18): it is said to be unknown.
  const tokens = cost.tokens === null ? i18n.t("control.taskCost.tokensUnknown") : i18n.t("control.taskCost.tokens", { tokens: shortTokens(cost.tokens) });
  return i18n.t("control.taskCost.own", { count: cost.runs, minutes: minutes(cost.ms), tokens }) + (cost.underWay ? i18n.t("control.taskCost.soFar") : "");
}

const REASON_TEXT: Record<CostReason, (cost: TaskCost) => string> = {
  "tokens-multiple": (cost) => i18n.t("control.taskCost.reasonTokens", { times: cost.tokensMultiple!.toFixed(1) }),
  "time-multiple": (cost) => i18n.t("control.taskCost.reasonTime", { times: cost.timeMultiple!.toFixed(1) }),
  "long-running": () => i18n.t("control.taskCost.reasonLong", { minutes: minutes(COST_LONG_RUNNING_MS) }),
};

/**
 * A flagged task in one sentence: why, what it cost, and that nothing stopped. With no usable time baseline the
 * absolute time reason can still apply alongside a token comparison.
 */
export function flaggedText(cost: TaskCost): string {
  if (cost.reasons.length === 1 && cost.reasons[0] === "long-running") return i18n.t("control.taskCost.longRunning", { taskId: cost.taskId, minutes: minutes(COST_LONG_RUNNING_MS), own: ownText(cost) });
  return i18n.t("control.taskCost.flagged", { taskId: cost.taskId, own: ownText(cost),
    reasons: cost.reasons.map((reason) => REASON_TEXT[reason](cost)).join(i18n.t("control.taskCost.reasonJoin")) });
}

/** The task's cost and what it is compared with, for the task detail. */
export function costLineText(cost: TaskCost): string {
  const against = cost.basis === null || cost.medianTokens === null
    ? i18n.t("control.taskCost.tooFew", { count: cost.comparable, needed: COST_MIN_COMPARABLE_TASKS })
    : cost.basis === "history"
      ? i18n.t("control.taskCost.historyMedian", { tokens: shortTokens(Math.round(cost.medianTokens)) })
      : i18n.t("control.taskCost.median", { n: cost.comparable, tokens: shortTokens(Math.round(cost.medianTokens)), minutes: minutes(cost.medianMs!) });
  return i18n.t("control.taskCost.line", { own: ownText(cost), against });
}

/**
 * Tester #539: the checks a task was retried after, summed over its runs' saved results as `orca task show` sums them
 * (taskCost.ts sumCheckRetries). Read once per change of the task's runs (their state or attempts), not
 * polled; a run whose results do not read, or answer for another run, adds nothing.
 */
export function useTaskRetries(view: GroupViewV1, taskId: string): CheckRetry[] {
  const runs = view.runs.filter((run) => run.taskId === taskId);
  const key = JSON.stringify([view.epoch, view.summary.groupId, taskId, runs.map((run) => [run.runId, run.generation, run.state, run.used.attempts])]);
  const [state, setState] = useState<{ key: string; retries: CheckRetry[] } | null>(null);
  useEffect(() => {
    const [, groupId, , owned] = JSON.parse(key) as [string, string, string, Array<[string]>];
    if (owned.length === 0) return;
    const controller = new AbortController();
    void Promise.all(owned.map(([runId]) => fetchRunResults(runId, controller.signal)
      .then((answer) => (answer?.runId === runId && answer.groupId === groupId && answer.taskId === taskId ? answer : null), () => null)))
      .then((answers) => { if (!controller.signal.aborted) setState({ key, retries: sumCheckRetries(answers.flatMap((answer) => (answer === null ? [] : [answer]))) }); });
    return () => controller.abort();
  }, [key, taskId]);
  return state?.key === key ? state.retries : [];
}

const retryText = (retry: CheckRetry): string => {
  const category = i18n.exists(`control.failureCause.label.${retry.rejectCategory}`) ? i18n.t(`control.failureCause.label.${retry.rejectCategory}` as never) as string : retry.rejectCategory;
  return retry.command === null ? i18n.t("control.taskCost.retry", { category, count: retry.count }) : i18n.t("control.taskCost.retryCommand", { category, command: retry.command, count: retry.count });
};

/** Tester #539: what the task was retried after, each check with its count; nothing when it was not retried. */
export function TaskRetries(props: { view: GroupViewV1; taskId: string }): JSX.Element | null {
  useTranslation();
  const retries = useTaskRetries(props.view, props.taskId);
  if (retries.length === 0) return null;
  return <p data-testid={`task-cost-retries-${props.taskId}`}>{i18n.t("control.taskCost.retries", { list: retries.map(retryText).join(i18n.t("control.taskCost.retryJoin")) })}</p>;
}

/** The Problems rows: one per flagged task. Listed, not counted on the tab (review ruling 2026-11-18, as GroupAllowances). */
export function CostOutlierRows(props: { costs: readonly TaskCost[]; view: GroupViewV1 }): JSX.Element {
  useTranslation();
  return <>{props.costs.map((cost) => (
    <div key={cost.taskId} data-cost-task-id={cost.taskId}>
      <p data-tone="warn">{flaggedText(cost)}</p>
      <TaskRetries view={props.view} taskId={cost.taskId} />
    </div>
  ))}</>;
}

/** The task detail's cost line, the flagged sentence when the task is flagged, and what it was retried after (#539). */
export function TaskCostLine(props: { cost: TaskCost | undefined; view: GroupViewV1 }): JSX.Element | null {
  useTranslation();
  const { cost } = props;
  if (cost === undefined) return null;
  return <>
    <p className="num" data-testid={`task-cost-${cost.taskId}`}>{costLineText(cost)}</p>
    {cost.reasons.length > 0 && <p data-tone="warn" data-testid={`task-cost-flagged-${cost.taskId}`}>{flaggedText(cost)}</p>}
    <TaskRetries view={props.view} taskId={cost.taskId} />
  </>;
}
