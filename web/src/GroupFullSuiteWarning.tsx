import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { suiteCountEvidenceViewSchema, type SuiteCountEvidenceView } from "../../src/control/suiteCountEvidenceProtocol.js";
import { csrfHeader } from "./api.js";
import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import { AccountContext, mayHumanOnly } from "./AuthGate.js";
import { checksCommandPath, checksReadPath, controlGet, controlGetAdvisory, fetchConfirmKnownRed, nextCommandId, refusalFromAnswer, sendControlCommand } from "./controlApi.js";
import type { ChecksReadV1, ConfirmKnownRedV1, GroupAcceptanceV1, GroupSummaryV1, KnownRedAtBaseV1 } from "./controlTypes.js";
import type { PanelRefusal } from "./api.js";
import { Refusal } from "./Refusal.js";

/**
 * Adopt is the settings page's: it sets the project's integration-check command (`set-check-settings`, human-only), under
 * the revision read just before. Shared by the Problems warning and the confirm view (tester follow-up K, item 2).
 */
function AdoptSuggestion(props: { repoId: string; suggestion: string | null; archived: boolean }): JSX.Element {
  const { t } = useTranslation();
  const may = mayHumanOnly(useContext(AccountContext));
  const [state, setState] = useState<"idle" | "sending" | "adopted">("idle");
  const [refusal, setRefusal] = useState<PanelRefusal | null>(null);
  const { suggestion } = props;
  const adopt = (): void => {
    if (suggestion === null) return;
    setState("sending"); setRefusal(null);
    void (async () => {
      const scope = { repoId: props.repoId };
      try {
        const read = await controlGet<ChecksReadV1>(checksReadPath(scope));
        const answer = await sendControlCommand(checksCommandPath(scope, "set-check-settings"), {
          commandId: nextCommandId(), expectedRevision: read.revision, payload: { kind: "integration-check", set: { command: suggestion }, clear: [] },
        });
        if (answer.kind === "uncertain") { setRefusal({ status: null, code: "command-outcome-unknown", message: t("panelErrors.noOutcome") }); setState("idle"); return; }
        if (answer.status >= 400) { setRefusal(refusalFromAnswer(answer)); setState("idle"); return; }
        setState("adopted");
      } catch {
        setRefusal({ status: null, code: "command-outcome-unknown", message: t("panelErrors.noOutcome") }); setState("idle");
      }
    })();
  };
  return <>
    {suggestion !== null && <p>{t("control.groupAcceptance.suiteSuggested", { command: suggestion })}</p>}
    {refusal !== null && <Refusal refusal={refusal} />}
    {state === "adopted" ? <p role="status">{t("control.groupAcceptance.adopted")}</p>
      : suggestion !== null && may && !props.archived && (
        <button type="button" disabled={state === "sending"} onClick={adopt}>{t("control.groupAcceptance.adopt", { command: suggestion })}</button>
      )}
  </>;
}

/**
 * Full suite spec 2026-11-12 §3, §5 (#279): the Problems warnings of a group's acceptance about the project's full suite --
 * none was set (with the suggestion Orca detected, which runs only once a person adopts it: 「人采纳才用」), or it was
 * flaky (red once, green on the retry). Neither blocks the group. Tester follow-up K, item 2: a record written before the
 * full suite existed (no `fullSuite`) warns as none set, with no suggestion of its own.
 */
export function GroupFullSuiteWarning(props: { repoId: string; acceptance: GroupAcceptanceV1 | undefined; archived: boolean }): JSX.Element | null {
  const { t } = useTranslation();
  const suite = props.acceptance?.fullSuite;
  const warning = props.acceptance?.warning;
  if (warning === undefined || (suite === undefined && warning !== "full-suite-not-set")) return null;
  if (suite !== undefined && suite.command !== null) {
    return <div data-problem-full-suite="flaky"><p data-tone="warn"><code>{warning}</code> {t("control.groupAcceptance.suiteFlaky", { command: suite.command })}</p></div>;
  }
  return (
    <div data-problem-full-suite="not-set">
      <p data-tone="warn"><code>{warning}</code> {t("control.groupAcceptance.suiteNotSet")}</p>
      <AdoptSuggestion repoId={props.repoId} suggestion={suite?.suggestion ?? null} archived={props.archived} />
    </div>
  );
}

type CountGroup = Pick<GroupSummaryV1, "groupId" | "repoId" | "projectionSeq" | "acceptance" | "deliveredAcceptance">;

function matchesCountView(group: CountGroup, epoch: string, view: SuiteCountEvidenceView): boolean {
  if (view.epoch !== epoch || view.groupId !== group.groupId || view.projectionSeq !== group.projectionSeq) return false;
  const matchesTip = (tip: SuiteCountEvidenceView["tip"]): boolean => {
    const record = group.acceptance;
    if (tip.state === "not-recorded") return record === undefined;
    if (record === undefined || record.tip !== tip.tip || record.at !== tip.at) return false;
    if (tip.state === "not-run") return record.result === "not-run" && record.why === tip.why;
    if (tip.state === "evidence-unknown") return record.fullSuite === undefined;
    if (tip.state === "suite-not-set") return record.fullSuite?.command === null;
    if (tip.state === "suite-not-run") return record.fullSuite?.command != null && record.fullSuite.exits.length === 0;
    return tip.state === "unverified" && record.fullSuite !== undefined && record.fullSuite.command === tip.command && record.fullSuite.exits.length > 0;
  };
  if (!matchesTip(view.tip)) return false;
  const delivered = view.delivered;
  if (delivered.state === "no-target" || delivered.state === "record-not-current") return true;
  const record = group.deliveredAcceptance;
  if (record === undefined || record.tip !== delivered.tip || record.commit !== delivered.commit || record.at !== delivered.at) return false;
  if (delivered.state === "same-tree") return record.result === "not-needed" && record.why === "same-tree"
    && (delivered.source.state === "not-recorded"
      ? group.acceptance?.tip !== delivered.tip
      : delivered.source.tip === delivered.tip && matchesTip(delivered.source));
  if (delivered.state === "not-needed") return record.result === "not-needed" && record.why !== "same-tree";
  if (record.result === "not-needed") return false;
  if (delivered.state === "evidence-unknown") return record.evidence?.suiteTests === undefined;
  if (delivered.state === "suite-not-run") return record.evidence?.suiteTests?.length === 0;
  return (record.evidence?.suiteTests?.length ?? 0) > 0;
}

/** Read-only advisory; its requests never change the acceptance gate. */
export function SuiteCountNotice({ group, epoch, scope }: { group: CountGroup; epoch: string; scope?: string }): JSX.Element | null {
  const { t } = useTranslation();
  const account = useContext(AccountContext);
  const [state, setState] = useState<{ key: string; text: string } | null>(null);
  const current = useRef({ group, epoch, account, scope });
  current.current = { group, epoch, account, scope };
  const cookie = csrfHeader()["x-orca-csrf"];
  const session = useRef({ cookie, generation: 0 });
  if (session.current.cookie !== cookie) session.current = { cookie, generation: session.current.generation + 1 };
  const key = JSON.stringify([group.groupId, group.repoId, group.projectionSeq, group.acceptance, group.deliveredAcceptance, epoch, scope, account?.user.id, session.current.generation]);
  const generation = useRef(0);
  useLayoutEffect(() => {
    const version = ++generation.current;
    const csrf = csrfHeader()["x-orca-csrf"];
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const valid = (): boolean => generation.current === version && current.current.account === account
      && csrf !== undefined && csrfHeader()["x-orca-csrf"] === csrf
      && JSON.stringify([current.current.group.groupId, current.current.group.repoId, current.current.group.projectionSeq,
        current.current.group.acceptance, current.current.group.deliveredAcceptance, current.current.epoch, current.current.scope,
        current.current.account?.user.id, session.current.generation]) === key;
    const load = async (): Promise<void> => {
      if (csrf === undefined) { setState({ key, text: t("control.groupAcceptance.suiteCountAdvisoryUnavailable", { reason: "session" }) }); return; }
      const answer = await controlGetAdvisory(`/api/control/groups/${encodeURIComponent(group.groupId)}/suite-count-evidence`, valid, controller.signal);
      if (!valid() || answer.kind === "stale") return;
      if (answer.kind === "network-error") setState({ key, text: t("control.groupAcceptance.suiteCountAdvisoryUnavailable", { reason: "network" }) });
      else if (answer.status !== 200) {
        const body = answer.body as { code?: unknown; error?: { code?: unknown } } | null;
        const code = typeof body?.error?.code === "string" ? body.error.code : typeof body?.code === "string" ? body.code : `http-${answer.status}`;
        setState({ key, text: t("control.groupAcceptance.suiteCountAdvisoryUnavailable", { reason: code === "route-not-found" && answer.status === 404 ? "unsupported panel" : code }) });
      } else {
        const parsed = suiteCountEvidenceViewSchema.safeParse(answer.body);
        if (!parsed.success || !matchesCountView(current.current.group, current.current.epoch, parsed.data)) {
          setState({ key, text: t("control.groupAcceptance.suiteCountAdvisoryUnavailable", { reason: "invalid or stale response" }) });
        } else {
          const { tip, delivered } = parsed.data;
          const messages = [
            tip.state === "unverified" ? t("control.groupAcceptance.suiteCountUnverified") : tip.state === "evidence-unknown" ? t("control.groupAcceptance.suiteCountUnknown") : tip.state === "suite-not-run" ? t("control.groupAcceptance.suiteCountNotRun") : "",
            delivered.state === "unverified" ? t("control.groupAcceptance.deliveredCountUnverified") : delivered.state === "evidence-unknown" ? t("control.groupAcceptance.deliveredCountUnknown") : delivered.state === "suite-not-run" ? t("control.groupAcceptance.deliveredCountNotRun") : delivered.state === "record-not-current" ? t("control.groupAcceptance.deliveredCountNotCurrent") : delivered.state === "same-tree" ? t(delivered.source.state === "not-recorded" ? "control.groupAcceptance.deliveredCountSameTreeUnknown" : "control.groupAcceptance.deliveredCountSameTree") : "",
          ].filter(Boolean);
          setState({ key, text: messages.join(" ") });
        }
      }
      timer = setTimeout(() => { void load(); }, 10_000);
    };
    void load();
    return () => { generation.current += 1; controller.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [key, account, t]);
  return state?.key === key && state.text !== "" ? <p data-tone="warn" data-testid="suite-count-advisory">{state.text}</p> : null;
}

/**
 * Tester follow-up K, item 2 (human ruling ①: no suite is run that a person did not set): at confirm, while the project has
 * no full-suite command but Orca detected one, the confirm view says what acceptance will run and offers the same Adopt.
 * Nothing shows while the read is pending, when it fails, or when there is nothing to suggest.
 */
export function ConfirmFullSuiteNote(props: { repoId: string }): JSX.Element | null {
  const { t } = useTranslation();
  const [suggestion, setSuggestion] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void controlGet<ChecksReadV1>(checksReadPath({ repoId: props.repoId }))
      .then((read) => { if (live) setSuggestion(typeof read?.suggestedCommand === "string" ? read.suggestedCommand : null); })
      .catch(() => { /* no note: confirm does not depend on it */ });
    return () => { live = false; };
  }, [props.repoId]);
  if (suggestion === null) return null;
  return (
    <div role="note" data-testid="confirm-full-suite">
      <p>{t("control.groupAcceptance.confirmSuiteNotSet")}</p>
      <AdoptSuggestion repoId={props.repoId} suggestion={suggestion} archived={false} />
    </div>
  );
}

/**
 * Pre-existing failures spec 2026-11-18 L4 (#341): at confirm, each check Orca already knows was red at exactly this group's
 * base (an earlier group's acceptance, or a task's base run) -- nothing runs for it. With no base known yet, the read may
 * predict from the target's current HEAD (one `git rev-parse`, Task 4 review I-1), worded as such. Asked again when the view's
 * change sequence moves (review minor 5). Nothing shows while the read is pending, when it fails, or when nothing is known.
 */
export function ConfirmKnownRedNote(props: { groupId: string; changeSeq: number }): JSX.Element | null {
  const { t } = useTranslation();
  const [read, setRead] = useState<ConfirmKnownRedV1 | null>(null);
  useEffect(() => {
    let live = true;
    void fetchConfirmKnownRed(props.groupId)
      .then((answer) => { if (live) setRead(answer ?? null); })
      .catch(() => { /* no note: confirm does not depend on it */ });
    return () => { live = false; };
  }, [props.groupId, props.changeSeq]);
  const atBase = Array.isArray(read?.knownRedAtBase) ? read.knownRedAtBase : [];
  const atHead = read?.atHead !== undefined && Array.isArray(read.atHead.known) ? read.atHead : null;
  if (atBase.length === 0 && (atHead === null || atHead.known.length === 0)) return null;
  const line = (entry: KnownRedAtBaseV1, where: "Base" | "Head"): string => {
    const date = new Date(entry.at).toISOString().slice(0, 10);
    const values = { command: entry.command, group: entry.groupId, task: entry.taskId ?? "?", date, head: atHead?.head.slice(0, 7) ?? "" };
    return t(`control.groupAcceptance.knownRed${where}${entry.source === "acceptance" ? "Acceptance" : "BaseCheck"}`, values);
  };
  return (
    <div role="note" data-tone="warn" data-testid="confirm-known-red">
      {atBase.length > 0
        ? atBase.map((entry) => <p key={entry.command}>{line(entry, "Base")}</p>)
        : atHead!.known.map((entry) => <p key={entry.command}>{line(entry, "Head")}</p>)}
    </div>
  );
}
