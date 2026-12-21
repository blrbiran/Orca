import type { JSX } from "react";
import { useTranslation } from "react-i18next";
import type { GroupViewV1 } from "./controlTypes.js";
import { shortTokens } from "./TokenInput.js";

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D4: what a task of this repository usually costs (the group's
 * frozen reference, or before confirm the preview) and what this group is expected to need (src/control/costForecast.ts),
 * so a limit is chosen against a realistic number; and, display only, a token limit below that need. The CLI's
 * `forecast:` line says the same (commands/domains/verbs.ts forecastLines). Nothing for a group outside the expectation model.
 */
export function GroupForecast({ view, testId }: { view: GroupViewV1; testId: string }): JSX.Element | null {
  const { t } = useTranslation();
  if (view.expectationModel !== true || view.forecast === undefined) return null;
  const r = view.costReference, f = view.forecast, limit = view.ledger.groupLimit.tokens;
  const reference = r === undefined ? t("budget.forecast.noHistory")
    : r.n === null ? t("budget.forecast.referenceFrozen", { median: shortTokens(r.tokens) })
    : r.meanTokens === undefined ? t("budget.forecast.reference", { median: shortTokens(r.tokens), n: r.n })
    : t("budget.forecast.referenceMean", { median: shortTokens(r.tokens), n: r.n, mean: shortTokens(r.meanTokens) });
  return (
    <div role="note" data-testid={testId}>
      <p className="my-[6px]">{reference}</p>
      <p className="my-[6px] num">{f === null ? t("budget.forecast.needUnknown")
        : t("budget.forecast.need", { tokens: shortTokens(f.tokens), basis: t(`budget.forecast.basis.${f.basis}` as const) })}</p>
      {f !== null && limit !== null && limit < f.tokens && (
        <p className="my-[6px] num" data-tone="warn" data-testid={`${testId}-below`}>{t("budget.forecast.limitBelow", { limit: shortTokens(limit), tokens: shortTokens(f.tokens) })}</p>
      )}
    </div>
  );
}
