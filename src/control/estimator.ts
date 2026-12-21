/**
 * The budget arithmetic every Web authority write shares (amount sums, the residual a limit leaves, default provenance and
 * the default ledger of a plan). The estimate step these helpers once served was retired (spec
 * 2026-12-21-retire-estimate-history-forecast-design.md D1); the file keeps its name with the panel's "estimator" profile
 * (D2, §7 debt).
 */
import { budgetAmountSchema, type BudgetAmount } from "./tokenPolicy.js";
import { dimensions, zero } from "./commands.js";
import { ControlError } from "./errors.js";
import { amountSchema } from "./schema.js";
import type { Amount } from "./types.js";
import type { AgentResolution } from "./agentSelection.js";
import type { AmountProvenanceV1 } from "./webProtocol.js";

import { GOAL_REVIEW, TASK_HANDOFF, TASK_WORK } from "./defaultAmounts.js";
export { GOAL_REVIEW, TASK_HANDOFF, TASK_WORK };
export const safeNumber = (value: bigint): number => {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ControlError("numeric-overflow");
  return Number(value);
};
export function sumAmounts(values: readonly Amount[]): Amount {
  for (const value of values) amountSchema.parse(value);
  const result = zero();
  for (const d of dimensions) result[d] = safeNumber(values.reduce((sum, v) => sum + BigInt(v[d]), 0n));
  return result;
}
export function residual(limit: Amount, used: Amount, committed: Amount): Amount;
export function residual(limit: BudgetAmount, used: Amount, committed: Amount): BudgetAmount;
export function residual(limit: BudgetAmount, used: Amount, committed: Amount): BudgetAmount {
  budgetAmountSchema.parse(limit);[used, committed].forEach(value => amountSchema.parse(value));
  const result:BudgetAmount = zero();
  for (const d of dimensions) {
    if(d==="tokens"&&limit.tokens===null){result.tokens=null;continue;}
    const value = BigInt(limit[d]!) - BigInt(used[d]) - BigInt(committed[d]);
    if (value < 0n) throw new ControlError("group-budget-unavailable");
    result[d] = safeNumber(value);
  }
  return result;
}
export function provenance(kind: "complex-1m-default" | "system"): AmountProvenanceV1 {
  return Object.fromEntries(dimensions.map(d => [d, { provenance: kind, estimateId: null }])) as AmountProvenanceV1;
}
export interface DefaultLedger { base: Amount; reserve: Amount; limit: Amount }
export function complex1mDefaults(taskCount: number): DefaultLedger {
  if (!Number.isSafeInteger(taskCount) || taskCount < 0) throw new ControlError("numeric-overflow");
  const base = zero(), reserve = zero(), limit = zero();
  for (const d of dimensions) {
    const total = BigInt(taskCount) * (BigInt(TASK_WORK[d]) + BigInt(TASK_HANDOFF[d])) + BigInt(GOAL_REVIEW[d]);
    // #311: a new group can accept one estimated handoff per task without spending its ordinary 20% buffer.
    const extra = (total * 20n + 99n) / 100n + (d === "attempts" || d === "sessions" ? BigInt(taskCount) : 0n);
    base[d] = safeNumber(total); reserve[d] = safeNumber(extra); limit[d] = safeNumber(total + extra);
  }
  return { base, reserve, limit };
}
/**
 * OMP single call (spec 2026-10-14 §4): the output bound a single call is sized and sent with -- the preflight's cap, or the
 * agent's own catalog cap when that is larger (omp cannot lower its cap per call; ccloop refuses at spawn if it rose).
 */
export function singleCallOutputBound(preflightMaxOutputTokens: number, resolution: Pick<AgentResolution, "singleCallOutputCap"> | null): number {
  return Math.max(preflightMaxOutputTokens, resolution?.singleCallOutputCap ?? 0);
}
