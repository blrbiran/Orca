import { ControlError } from "./errors.js";
import { amountSchema } from "./schema.js";
import { budgetAmountSchema, type BudgetAmount } from "./tokenPolicy.js";
import type { Amount } from "./types.js";

/**
 * Budget arithmetic with no control-plane dependencies, so a module that needs only this (proposalReopen.ts, and through
 * it the schema migrations every ControlStore runs) does not enter the src/control import cycle. Before this module,
 * store.ts -> migrations.ts -> proposalReopen.ts -> budget.ts pulled even plain store tests into the 52-module cycle
 * (survey 2026-11-17 §1). commands.ts and budget.ts re-export these names; their callers are unchanged.
 */
export const dimensions = ["tokens","activeMs","attempts","sessions"] as const;
export function zero():Amount {return {tokens:0,activeMs:0,attempts:0,sessions:0};}

export function budgetBalance(limit:Amount,used:Amount,committed:Amount):{reserve:Amount;deficit:Amount};
export function budgetBalance(limit:BudgetAmount,used:Amount,committed:Amount):{reserve:BudgetAmount;deficit:Amount};
export function budgetBalance(limit:BudgetAmount,used:Amount,committed:Amount):{reserve:BudgetAmount;deficit:Amount} {
  budgetAmountSchema.parse(limit);[used,committed].forEach(value=>amountSchema.parse(value));
  const reserve:BudgetAmount=zero(),deficit=zero();
  for(const d of dimensions){
    if(d==="tokens"&&limit.tokens===null){reserve.tokens=null;continue;}
    const occupied=BigInt(used[d])+BigInt(committed[d]),ceiling=BigInt(limit[d]!);
    const available=ceiling>occupied?ceiling-occupied:0n,breach=occupied>ceiling?occupied-ceiling:0n;
    if(available>BigInt(Number.MAX_SAFE_INTEGER)||breach>BigInt(Number.MAX_SAFE_INTEGER))throw new ControlError("numeric-overflow");
    reserve[d]=Number(available);deficit[d]=Number(breach);
  }
  return {reserve,deficit};
}

/** `a - b` per dimension; a negative result is a regression of recorded usage or commitment and is refused. */
export function subtract(a:Amount,b:Amount):Amount {
  amountSchema.parse(a);amountSchema.parse(b);
  const result={...a};for(const k of dimensions) {
    const value=BigInt(a[k])-BigInt(b[k]);
    if(value<0n)throw new ControlError("usage-regression");
    result[k]=Number(value);
  }
  return result;
}

/**
 * A group's committed amount set to `reserved`, with every ledger mirror recomputed from it: the group's `reserved` and
 * ledger (used, committedRemaining, explicitUnallocatedReserve, budgetDeficit), the proposal's reserve row and its
 * explicitUnallocatedReserve. False, with nothing changed, when the proposal has no reserve row. The one rule behind
 * budget.ts's releaseCommitment / reserveCommitment and migration 28 -> 29's release of a retired estimate's grant
 * (spec 2026-12-21-retire-estimate-history-forecast-design.md D3), which runs on bare bodies before any ControlStore exists.
 */
export function setCommitted(
  group: { limit: BudgetAmount; used: Amount; reserved: Amount; ledger: object },
  proposal: { allocations: Array<{ ownerKind: string; amount: unknown }>; explicitUnallocatedReserve: unknown },
  reserved: Amount,
): boolean {
  const reserve = proposal.allocations.find(allocation => allocation.ownerKind === "reserve");
  if (!reserve) return false;
  const balance = budgetBalance(group.limit, group.used, reserved);
  group.reserved = reserved;
  group.ledger = { ...group.ledger, used: group.used, committedRemaining: reserved, explicitUnallocatedReserve: balance.reserve, budgetDeficit: balance.deficit };
  reserve.amount = balance.reserve;
  proposal.explicitUnallocatedReserve = balance.reserve;
  return true;
}
