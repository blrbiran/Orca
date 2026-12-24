import { useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import type { ControlAction } from "./controlApi.js";
import type { RequirementReviewV1 } from "./controlTypes.js";

const bytes = (text: string): number => new TextEncoder().encode(text).length;
type Exit = "review-accept" | "review-rerun" | "review-fix";
/** The server's bounds (webProtocol.ts reviewNotePayloadSchema, reviewFixPayloadSchema). */
const BOUND: Record<Exit, number> = { "review-accept": 2048, "review-rerun": 2048, "review-fix": 4096 };

/**
 * Tester follow-up G spec §3.3, §3.5: a requirement group's review -- where it stands, and for the latest round each
 * acceptance criterion's verdict with its evidence or what is missing. A review that did not pass offers its three exits
 * to a person and an orchestrating agent alike (the server checks again): accept as is, re-run with a note, fix by hand.
 * Nothing is offered on an archived group.
 */
export function RequirementReviewPanel(props: { groupId: string; review: RequirementReviewV1 | undefined; archived: boolean; revision: number; onCommand: (action: ControlAction) => void }): JSX.Element | null {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Exit | null>(null);
  const [text, setText] = useState("");
  const review = props.review;
  if (review === undefined) return null;
  const last = review.rounds.at(-1);
  // Spec 2026-12-24: rounds that ask only about test changes hold nothing themselves; the acceptance problem is what a person answers.
  const testChanges = review.scope === "test-changes", heading = t(testChanges ? "control.review.testChanges.heading" : "control.review.heading");
  const left = (last?.leftToPerson ?? []).map((id) => ({ id, by: last!.criteria.find((c) => c.id === id)?.fixableBy === "plan" ? "plan" as const : "person" as const }));
  const sendable = open !== null && text.trim() !== "" && bytes(text) <= BOUND[open];
  const send = (): void => {
    if (open === null || !sendable) return;
    const base = { groupId: props.groupId, expectedRevision: props.revision };
    props.onCommand(open === "review-fix" ? { verb: open, ...base, payload: { goal: text } } : { verb: open, ...base, payload: { note: text } });
    setOpen(null); setText("");
  };
  return (
    <section data-requirement-review={props.groupId} aria-label={heading}>
      <h4>{heading}</h4>
      {/* #337 §5.5: a noted review (a folder or multi-directory group's) is a warning -- it does not hold the group. */}
      <p data-tone={review.state === "not-passed" ? "danger" : review.state === "noted" ? "warn" : review.state === "passed" || review.state === "accepted" ? "ok" : "info"}>
        {testChanges && review.state === "noted" ? t("control.review.testChanges.noted") : t(`control.review.state.${review.state}`)}{review.problem !== undefined && <> <code>{review.problem}</code></>}{review.note !== undefined && <> <code>{review.note}</code></>}
      </p>
      {review.accepted !== undefined && <p>{t("control.review.acceptedBy", { by: review.accepted.by, note: review.accepted.note })}</p>}
      {last !== undefined && last.criteria.length > 0 && (
        <ul aria-label={t("control.review.criteria")}>
          {last.criteria.map((c) => (
            <li key={c.id} data-verdict={c.verdict}>
              <code>{c.id}</code> {t(`control.review.verdict.${c.verdict}`)}
              {c.missing !== null && <> — {c.missing}</>}
              {c.evidence.length > 0 && <> ({c.evidence.map((e) => (e.line === null ? e.path : `${e.path}:${e.line}`)).join(", ")})</>}
              {/* #544: what was checked at the first evidence, a prohibition's listing, and what Orca could not verify. */}
              {c.evidence[0]?.checked !== undefined && <> — {t("control.review.checked", { checked: c.evidence[0].checked })}</>}
              {c.inspected !== undefined && c.inspected.length > 0 && (
                <ul data-inspected={c.id} aria-label={t("control.review.inspected")}>
                  {c.inspected.map((e) => (
                    <li key={e.path}>{e.occurrences.length === 0 ? t("control.review.inspectedNone", { path: e.path })
                      : <><code>{e.path}</code><ul>{e.occurrences.map((o, i) => <li key={i}><code>{o.line === null ? o.text : `${o.line}: ${o.text}`}</code></li>)}</ul></>}</li>
                  ))}
                </ul>
              )}
              {c.inspectedCut === true && <> {t("control.review.inspectedCut")}</>}
              {c.unverified !== undefined && c.unverified.length > 0 && <p data-tone="warn" data-unverified={c.id}>{t("control.review.unverified", { reasons: c.unverified.join(", ") })}</p>}
            </li>
          ))}
        </ul>
      )}
      {last?.checkConflict !== undefined && (
        // Tester #340: the three facts a person decides on, one per line.
        <>
          <ul aria-label={t("control.review.conflict.heading")} data-check-conflict="">
            <li>{t("control.review.conflict.criterion", { id: last.checkConflict.criterionId })}</li>
            <li>{t("control.review.conflict.check", { command: last.checkConflict.requiredCheck })}</li>
            <li>{t("control.review.conflict.because", { because: last.checkConflict.because })}</li>
          </ul>
          <p data-tone="warn">{t("control.review.conflict.next")}</p>
        </>
      )}
      {left.length > 0 && (
        // Tester #343: criteria no change to files can meet -- Orca opened no fix for them; name what answers each.
        <div data-left-to-person="">
          <p data-tone="warn">{t("control.review.left.heading", { ids: left.map((c) => `${c.id} (${t(`control.review.left.by.${c.by}`)})`).join(", ") })}</p>
          {left.some((c) => c.by === "plan") && <p>{t("control.review.left.plan", { groupId: props.groupId, ids: left.filter((c) => c.by === "plan").map((c) => c.id).join(", ") })}</p>}
          {left.some((c) => c.by === "person") && <p>{t("control.review.left.person", { ids: left.filter((c) => c.by === "person").map((c) => c.id).join(", ") })}</p>}
        </div>
      )}
      {(last?.relativePass ?? []).length > 0 && (
        // Tester #377: a not-met criterion red only because the group's base was red too -- not counted as not met.
        <div data-relative-pass="">
          {last!.relativePass!.map((r) => <p key={r.criterionId} data-tone="warn">{t("control.review.relative", { id: r.criterionId, command: r.command, tip: r.tipExits.join(", "), base: r.baseExits.join(", ") })}</p>)}
        </div>
      )}
      {last !== undefined && last.summary !== "" && <p className="detail-note">{last.summary}</p>}
      {(review.state === "not-passed" || (review.state === "noted" && !testChanges)) && !props.archived && (open === null ? (
        <>
          {/* #337 §5.7: a noted review answers accept only; rerun and fix would reopen a group that may be done. */}
          {review.state === "not-passed" && <button type="button" onClick={() => setOpen("review-fix")}>{t("control.review.fix")}</button>}
          {review.state === "not-passed" && <button type="button" onClick={() => setOpen("review-rerun")}>{t("control.review.rerun")}</button>}
          <button type="button" onClick={() => setOpen("review-accept")}>{t("control.review.accept")}</button>
        </>
      ) : (
        <div role="group" aria-label={t(`control.review.${open === "review-fix" ? "fix" : open === "review-rerun" ? "rerun" : "accept"}`)}>
          <label>
            {t(open === "review-fix" ? "control.review.goal" : "control.review.note")}
            <textarea value={text} aria-invalid={open !== null && bytes(text) > BOUND[open]} onChange={(event) => setText(event.target.value)} />
          </label>
          <button type="button" disabled={!sendable} onClick={send}>{t("control.review.send")}</button>
          <button type="button" className="btn-quiet" onClick={() => { setOpen(null); setText(""); }}>{t("control.review.cancel")}</button>
        </div>
      ))}
    </section>
  );
}
