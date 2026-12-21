/**
 * The Web authority's group/proposal helpers: read the group body with its ledger mirror checked, save it with its
 * proposal, and reset the proposal's reserve row. Moved out of estimateSettlement.ts when the estimate step was retired
 * (spec 2026-12-21-retire-estimate-history-forecast-design.md D2); webService.ts re-exports them.
 */
import { z } from "zod";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { canonicalBytes } from "./canonicalJson.js";
import { ControlError } from "./errors.js";
import { hasTokenPolicy, saveTokenPolicy } from "./fundedAllowance.js";
import { mirrorWebAuthority, type Body } from "./proposalReopen.js";
import type { BudgetProposalRecord } from "./queries.js";
import { amountSchema, budgetAmountSchema } from "./schema.js";
import type { ControlStore } from "./store.js";
import type { BudgetAmount } from "./tokenPolicy.js";

const ledgerSchema = z.object({ groupLimit: budgetAmountSchema, used: amountSchema, committedRemaining: amountSchema, explicitUnallocatedReserve: budgetAmountSchema, budgetDeficit: amountSchema, usageUnknown: z.boolean() }).strict();
const groupSchema = z.object({ groupId: z.string(), status: z.enum(["clarifying", "draft", "ready", "running", "review", "done", "blocked"]), stopped: z.boolean(), used: amountSchema, reserved: amountSchema, limit: budgetAmountSchema, ledger: ledgerSchema }).passthrough();
export type Group = z.infer<typeof groupSchema>;
export const same = (a: unknown, b: unknown) => canonicalBytes(a).equals(canonicalBytes(b));
export function readWebGroup(store: ControlStore, groupId: string): Group {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (!row) throw new ControlError("group-not-found");
  try {
    const group = groupSchema.parse(JSON.parse(String(row.body)));
    if (group.groupId !== groupId || !same(group.used, group.ledger.used) || !same(group.reserved, group.ledger.committedRemaining) || !same(group.limit, group.ledger.groupLimit)) throw new Error("ledger-mismatch");
    return group;
  } catch { throw new ControlError("recovery-blocked"); }
}
export function saveWebAuthority(store: ControlStore, group: Group, proposal: BudgetProposalRecord): void {
  if (!proposal.allocations.some(a => a.ownerKind === "goal-review")) throw new ControlError("recovery-blocked");
  const optionalPolicy=hasTokenPolicy(store,group.groupId);
  mirrorWebAuthority(group as unknown as Body, proposal as unknown as Body);
  saveTokenPolicy(store,group.groupId,"",proposal.groupLimit.tokens,optionalPolicy?"optional-v1":"finite-legacy");
  if(optionalPolicy)for(const a of proposal.allocations)if(a.ownerKind==="task"&&a.bucket==="work")saveTokenPolicy(store,group.groupId,a.ownerId,a.amount.tokens);
  writeGroupBodyInTransaction(store, group.groupId, JSON.stringify(group));
  store.db.prepare("UPDATE budget_proposals SET proposal_version=?,body=? WHERE group_id=?").run(proposal.proposalVersion, canonicalBytes(proposal).toString("utf8"), group.groupId);
}
export function setReserve(proposal: BudgetProposalRecord, reserve: BudgetAmount): void {
  proposal.explicitUnallocatedReserve = reserve;
  const row = proposal.allocations.find(a => a.ownerKind === "reserve");
  if (!row) throw new ControlError("recovery-blocked");
  row.amount = reserve;
}
