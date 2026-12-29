import { createContext, useContext, useLayoutEffect, useRef, useState, type JSX } from "react";
import { confirmInline } from "./ui/classes.js";
import { useTranslation } from "react-i18next";
import { AccountContext, AccountLifetimeContext, mayHumanOnly } from "./AuthGate.js";
import type { SingleCallRecoveryHintV1, SingleCallRecoveryQuoteV1 } from "./controlTypes.js";
import { fetchSingleCallRecovery, STALE_CONTROL_READ, type ControlAction } from "./controlApi.js";

interface ChargeRetryProps {
  charge: { tokens: number | null; usageLowerBound: number | null; floorAdditionalTokens?: number | null };
  onCharge: () => void;
  onChargeFloor?: () => void;
  closed?: boolean;
  settleOnly?: boolean;
  mayCharge?: boolean;
}

/** The lock belongs to the original command, never to a detail response or an open confirmation. */
export const RecoveryPendingContext = createContext<(groupId: string, runId: string) => boolean>(() => false);

export function SingleCallRecovery({ decision, groupId, revision, runId, retryLabel, mayCharge, onCommand, onRefresh }: {
  decision?: SingleCallRecoveryHintV1; groupId: string; revision: number; runId: string; retryLabel: string;
  mayCharge?: boolean; onCommand: (action: ControlAction) => void; onRefresh?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const pending = useContext(RecoveryPendingContext);
  const account = useContext(AccountContext);
  if (pending(groupId, runId)) return <span role="status">{t("chargeRetry.pending")}</span>;
  if (decision === undefined || decision.runId !== runId) return <span role="note">{t("chargeRetry.detailMissing")}</span>;
  if (decision.kind === "unavailable") return <span role="note">{t("chargeRetry.detailMissing")} · <code>{decision.refusal}</code>
    {onRefresh !== undefined && <> <button type="button" onClick={onRefresh}>{t("chargeRetry.refresh")}</button></>}
  </span>;
  if (decision.kind === "retry") return <button type="button" onClick={() => onCommand({ verb: "recovery-retry", groupId, expectedRevision: revision, payload: { scope: "run", runId } })}>{retryLabel}</button>;
  if (!(mayCharge ?? mayHumanOnly(account))) return <span role="note">{t("chargeRetry.settleOwner")}</span>;
  return <QuoteOptions key={JSON.stringify([groupId, runId, account?.user.id])} groupId={groupId} runId={runId} onCommand={onCommand} />;
}

function QuoteOptions({ groupId, runId, onCommand }: { groupId: string; runId: string; onCommand: (action: ControlAction) => void }): JSX.Element {
  const { t } = useTranslation();
  const activeLogin = useContext(AccountLifetimeContext);
  const account = useContext(AccountContext);
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<"closed" | "loading" | "unavailable" | SingleCallRecoveryQuoteV1>("closed");
  useLayoutEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const close = () => { request.current?.abort(); request.current = null; setState("closed"); };
  const open = async () => {
    request.current?.abort();
    const owner = new AbortController(); request.current = owner;
    const current = () => request.current === owner && !owner.signal.aborted && activeLogin?.() !== false;
    setState("loading");
    try {
      const quote = await fetchSingleCallRecovery(groupId, runId, owner.signal, current, account?.user.id);
      if (!current() || quote === STALE_CONTROL_READ) return;
      setState(quote ?? "unavailable");
    } catch { if (current()) setState("unavailable"); }
  };
  if (state === "closed") return <button type="button" onClick={() => { void open(); }}>{t("chargeRetry.openOptions")}</button>;
  const cancel = <button type="button" className="btn-quiet" onClick={close}>{t("chargeRetry.cancel")}</button>;
  if (state === "loading") return <><span role="status">{t("chargeRetry.loadingQuote")}</span> {cancel}</>;
  if (state === "unavailable" || state.decision.kind !== "accounting") return <><span role="note">{t("chargeRetry.detailMissing")}
    {state !== "unavailable" && state.decision.kind === "unavailable" && <> · <code>{state.decision.refusal}</code></>}</span>{" "}
    <button type="button" onClick={() => { void open(); }}>{t("chargeRetry.refresh")}</button> {cancel}</>;
  const { grant, floor, closed, observedTotal, refusal, floorInvalid } = state.decision;
  const submit = (acknowledge: "charge-remaining-grant" | "charge-observed-floor", quoteWitness: string) => {
    if (request.current === null || activeLogin?.() === false) return;
    close();
    onCommand({ verb: "recovery-retry", groupId, expectedRevision: state.commandRevision, payload: { scope: "run", runId, acknowledge, quoteWitness } });
  };
  return <span role="group" className={`confirm-inline ${confirmInline}`} data-tone="warn" aria-label={t("chargeRetry.openOptions")}>
    {observedTotal !== null && <>{t("chargeRetry.lowerBound", { tokens: observedTotal.toLocaleString("en-US") })}{" "}</>}
    {grant !== null && <button type="button" onClick={() => submit("charge-remaining-grant", grant.witness)}>
      {t(closed ? "chargeRetry.closedOpen" : "chargeRetry.settleConfirm", { tokens: grant.tokens.toLocaleString("en-US") })}
    </button>}{" "}
    {floor !== null && <button type="button" onClick={() => submit("charge-observed-floor", floor.witness)}>
      {t("chargeRetry.settleFloorConfirm", { tokens: floor.additional.toLocaleString("en-US") })}
    </button>}{" "}
    {grant === null && floor === null && <span role="note">{t("chargeRetry.noQuote")}</span>}
    {refusal !== null && <> · <code>{refusal}</code></>}
    {floorInvalid === true && <> {t("chargeRetry.floorInvalid")}</>} {cancel}
  </span>;
}

/** A fresh quote takes a fresh confirmation. Flows and older panels provide no incremental floor quote. */
export function ChargeRetry(props: ChargeRetryProps): JSX.Element {
  const { tokens, usageLowerBound, floorAdditionalTokens } = props.charge;
  return <ConfirmCharge key={`${tokens}:${usageLowerBound}:${floorAdditionalTokens}:${props.onChargeFloor !== undefined}`} {...props} />;
}

function ConfirmCharge({ charge, onCharge, onChargeFloor, closed, settleOnly, mayCharge }: ChargeRetryProps): JSX.Element {
  const { t } = useTranslation();
  const me = useContext(AccountContext);
  const owner = mayCharge ?? mayHumanOnly(me);
  const [open, setOpen] = useState<"grant" | "floor" | null>(null);
  const tokens = charge.tokens?.toLocaleString("en-US") ?? "";
  const observed = charge.usageLowerBound?.toLocaleString("en-US");
  const additional = charge.floorAdditionalTokens?.toLocaleString("en-US");
  const floorOffered = observed !== undefined && charge.floorAdditionalTokens !== null && onChargeFloor !== undefined;
  const grantName = t(closed ? "chargeRetry.closedOpen" : settleOnly ? "chargeRetry.settleOpen" : "chargeRetry.open", { tokens });
  const floorName = additional === undefined ? t("chargeRetry.floorLegacyOpen") : t(settleOnly ? "chargeRetry.settleFloorOpen" : "chargeRetry.floorOpen", { tokens: additional });
  return <>
    {observed !== undefined && <>{t("chargeRetry.lowerBound", { tokens: observed })}</>}
    {charge.tokens === null && !floorOffered ? <span role="note">{t("chargeRetry.noQuote")}</span>
      : !owner ? <span role="note">{t(settleOnly ? "chargeRetry.settleOwner" : "chargeRetry.owner")}</span>
      : open === null ? <>
        {charge.tokens !== null && <button type="button" onClick={() => setOpen("grant")}>{grantName}</button>}
        {floorOffered && <> {" "}<button type="button" data-testid="charge-observed-floor" onClick={() => setOpen("floor")}>{floorName}</button></>}
      </>
      : open === "grant" ? <span role="group" className={`confirm-inline ${confirmInline}`} data-tone="warn" aria-label={grantName}>{t(settleOnly ? "chargeRetry.settleConfirmText" : "chargeRetry.confirmText", { tokens })}{" "}
        <button type="button" onClick={() => { setOpen(null); onCharge(); }}>{t(settleOnly ? "chargeRetry.settleConfirm" : "chargeRetry.confirm", { tokens })}</button>{" "}
        <button type="button" className="btn-quiet" onClick={() => setOpen(null)}>{t("chargeRetry.cancel")}</button></span>
      : <span role="group" className={`confirm-inline ${confirmInline}`} data-tone="warn" aria-label={floorName}>
        {additional === undefined ? t("chargeRetry.floorLegacyConfirmText") : t(settleOnly ? "chargeRetry.settleFloorText" : "chargeRetry.floorConfirmText", { tokens: additional })}{" "}
        <button type="button" onClick={() => { setOpen(null); onChargeFloor?.(); }}>{additional === undefined ? floorName : t(settleOnly ? "chargeRetry.settleFloorConfirm" : "chargeRetry.floorConfirm", { tokens: additional })}</button>{" "}
        <button type="button" className="btn-quiet" onClick={() => setOpen(null)}>{t("chargeRetry.cancel")}</button></span>}
  </>;
}
