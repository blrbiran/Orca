import { useContext, useState, type JSX } from "react";
import { confirmInline } from "./ui/classes.js";
import { useTranslation } from "react-i18next";
import { AccountContext, mayHumanOnly } from "./AuthGate.js";

interface ChargeRetryProps {
  charge: { tokens: number | null; usageLowerBound: number | null; floorAdditionalTokens?: number | null };
  onCharge: () => void;
  onChargeFloor?: () => void;
}

/** A fresh quote takes a fresh confirmation. Flows and older panels provide no incremental floor quote. */
export function ChargeRetry(props: ChargeRetryProps): JSX.Element {
  const { tokens, usageLowerBound, floorAdditionalTokens } = props.charge;
  return <ConfirmCharge key={`${tokens}:${usageLowerBound}:${floorAdditionalTokens}:${props.onChargeFloor !== undefined}`} {...props} />;
}

function ConfirmCharge({ charge, onCharge, onChargeFloor }: ChargeRetryProps): JSX.Element {
  const { t } = useTranslation();
  const mayCharge = mayHumanOnly(useContext(AccountContext));
  const [open, setOpen] = useState<"grant" | "floor" | null>(null);
  const tokens = charge.tokens?.toLocaleString("en-US") ?? "";
  const observed = charge.usageLowerBound?.toLocaleString("en-US");
  const additional = charge.floorAdditionalTokens?.toLocaleString("en-US");
  const floorOffered = observed !== undefined && charge.floorAdditionalTokens !== null && onChargeFloor !== undefined;
  const floorName = additional === undefined ? t("chargeRetry.floorLegacyOpen") : t("chargeRetry.floorOpen", { tokens: additional });
  return <>
    {observed !== undefined && <>{t("chargeRetry.lowerBound", { tokens: observed })}</>}
    {charge.tokens === null && !floorOffered ? <span role="note">{t("chargeRetry.noQuote")}</span>
      : !mayCharge ? <span role="note">{t("chargeRetry.owner")}</span>
      : open === null ? <>
        {charge.tokens !== null && <button type="button" onClick={() => setOpen("grant")}>{t("chargeRetry.open", { tokens })}</button>}
        {floorOffered && <> {" "}<button type="button" data-testid="charge-observed-floor" onClick={() => setOpen("floor")}>{floorName}</button></>}
      </>
      : open === "grant" ? <span role="group" className={`confirm-inline ${confirmInline}`} data-tone="warn" aria-label={t("chargeRetry.open", { tokens })}>{t("chargeRetry.confirmText", { tokens })}{" "}
        <button type="button" onClick={() => { setOpen(null); onCharge(); }}>{t("chargeRetry.confirm", { tokens })}</button>{" "}
        <button type="button" className="btn-quiet" onClick={() => setOpen(null)}>{t("chargeRetry.cancel")}</button></span>
      : <span role="group" className={`confirm-inline ${confirmInline}`} data-tone="warn" aria-label={floorName}>
        {additional === undefined ? t("chargeRetry.floorLegacyConfirmText") : t("chargeRetry.floorConfirmText", { tokens: additional })}{" "}
        <button type="button" onClick={() => { setOpen(null); onChargeFloor?.(); }}>{additional === undefined ? floorName : t("chargeRetry.floorConfirm", { tokens: additional })}</button>{" "}
        <button type="button" className="btn-quiet" onClick={() => setOpen(null)}>{t("chargeRetry.cancel")}</button></span>}
  </>;
}
