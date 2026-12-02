import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import type { Role } from "./auth.js";
import type { ControlAction } from "./controlApi.js";
import type { PreexistingFailureAnswerV1, PreexistingFailureV1 } from "./controlTypes.js";

const ANSWERS: readonly PreexistingFailureAnswerV1[] = ["allow-fix", "relative", "edit-requirement"];

/**
 * Pre-existing failures spec L2 (#341): one Problems row per check that was already red before a task changed anything --
 * who reported it and what each chose, or that Orca found it red at the group's base -- with the person's three answers
 * (an owner's act, as a waiver), recorded for the requirement review. "Edit the requirement" is recorded like the others
 * and, once the panel accepted it, opens the group's requirement; Orca cannot change an accepted requirement yet (Task 2
 * review I-3). A group with no requirement review (`answerable` false: plan file, flow child, debug, multi-directory,
 * dir) shows its rows for information only (I-1). Tester #504: a finished group's row (`onlyRerunUsesIt`) is recorded
 * rather than answered now -- only a review rerun would read the answer -- and its answers stay available. The group
 * keeps running whatever the answer. Paid acceptance (session f2558b8e, 2026-12-03): review-rerun takes only a review that
 * did not pass, and an archived group is not rerun, so a finished row offers its answers only then; otherwise it is shown
 * for information (the same rule as `orca group brief`).
 */
export function PreexistingFailureProblem(props: {
  groupId: string; rows: readonly PreexistingFailureV1[] | undefined; roles?: readonly Role[]; archived: boolean; revision: number; reviewState?: string;
  onCommand: (action: ControlAction) => void | Promise<number | null>; onEditRequirement?: (groupId: string) => void;
}): JSX.Element | null {
  const { t } = useTranslation();
  if (props.rows === undefined || props.rows.length === 0) return null;
  const owner = props.roles?.includes("owner") === true;
  const rerunReads = props.reviewState === "not-passed" && !props.archived;
  const answer = (command: string, chosen: PreexistingFailureAnswerV1): void => {
    const sent = props.onCommand({ verb: "answer-preexisting-failure", groupId: props.groupId, expectedRevision: props.revision, payload: { command, answer: chosen } });
    // Task 2 review minor 1: only after the panel accepted the answer (it resolves to the new revision; null when refused).
    if (chosen === "edit-requirement") void Promise.resolve(sent).then((revision) => { if (typeof revision === "number") props.onEditRequirement?.(props.groupId); }, () => undefined);
  };
  return (
    <>
      {props.rows.map((row) => (
        <div key={row.command} data-problem-preexisting-failure={row.command}>
          <p data-tone="warn">{t("control.preexistingFailure.title", { command: row.command })}</p>
          <ul>
            {row.reportedBy.map((by) => (
              <li key={by.runId}>{t("control.preexistingFailure.reported", { task: by.taskId, command: row.command, chose: by.chose === "" ? t("control.preexistingFailure.choseNothing") : by.chose })}
                {by.said !== undefined && <div className="whitespace-pre-wrap wrap-anywhere">{t("control.preexistingFailure.explanation", { task: by.taskId, run: by.runId, said: by.said })}</div>}
              </li>
            ))}
            {row.baseCheck !== undefined && <li>{t("control.preexistingFailure.baseCheck", { command: row.command, task: row.baseCheck.taskId })}</li>}
            {row.notConfirmedAtBase !== undefined && <li data-preexisting-not-confirmed="">{t("control.preexistingFailure.notConfirmed", { command: row.command })}</li>}
          </ul>
          <p>{t(row.answerable ? "control.preexistingFailure.keepsRunning" : row.onlyRerunUsesIt === true ? (rerunReads ? "control.preexistingFailure.onlyRerun" : "control.preexistingFailure.finished") : "control.preexistingFailure.notAnswerable")}</p>
          {row.answer !== null && <p>{t("control.preexistingFailure.answered", { answer: t(`control.preexistingFailure.answer.${row.answer}`), by: row.answered?.by ?? "" })}</p>}
          {!props.archived && owner && (row.answerable || (row.onlyRerunUsesIt === true && rerunReads)) && (
            <div role="group" aria-label={t("control.preexistingFailure.title", { command: row.command })}>
              {ANSWERS.map((chosen) => (
                <button key={chosen} type="button" aria-pressed={row.answer === chosen} title={t(`control.preexistingFailure.answerExplain.${chosen}`)}
                  onClick={() => answer(row.command, chosen)}>
                  {t(`control.preexistingFailure.answer.${chosen}`)}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </>
  );
}
