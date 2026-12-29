import { describe, expect, it } from "vitest";
import { keepReviewReserve, releaseReviewReserve } from "../../src/control/budget.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { readBudgetProposal } from "../../src/control/queries.js";
import { assertKnownConservation, readWebGroup } from "../../src/control/webService.js";
import { readSingleCallRecovery } from "../../src/panel/controlViews.js";
import type { SingleCallAnswer } from "./fixtures/singleCallAnswers.js";
import { reviewWorld, verdicts, type ReviewWorld } from "./fixtures/reviewWorld.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Spec 2026-12-24-review-spends-its-reserve, Revision 1: the reserve keeps the tasks from using the review's tokens. A claimed
 * review releases it and is funded from the group's rest; a fix task keeps it again for the review that follows.
 */
type World = ReviewWorld;
interface Ledger { limit: { tokens: number; attempts: number }; used: { tokens: number }; reserved: { tokens: number }; reviewRemaining: { tokens: number; attempts: number }; status: string;
  ledger: { used: unknown; budgetDeficit: { tokens: number } } }
const body = (w: World): Ledger => JSON.parse(String(w.t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
const conserve = (w: World) => assertKnownConservation(w.t.h.store, readWebGroup(w.t.h.store, "g"), readBudgetProposal(w.t.h.store, "g"));
const setLimit = (w: World, change: object) => w.t.service.setLimit(w.t.h.command("set-limit", { limit: { ...body(w).limit, ...change } as never }));
const call = (w: World) => {
  const row = w.t.h.store.db.prepare("SELECT active,body FROM runs WHERE json_extract(body,'$.purpose')='requirement-review' ORDER BY rowid DESC LIMIT 1").get();
  return row === undefined ? null : { active: Number(row.active), ...JSON.parse(String(row.body)) as { runId: string; state: string; grant: { work: { tokens: number } } } };
};

/** One task done and its requirement not reviewed yet; the token limit then holds the reserve and nothing else. */
async function onlyTheReserveLeft(answer: () => SingleCallAnswer | "pending") {
  const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer });
  await w.runAll();
  const g = body(w);
  expect(g.reviewRemaining.tokens).toBe(200_000);
  expect(setLimit(w, { tokens: g.used.tokens + g.reserved.tokens })).not.toHaveProperty("error");
  return w;
}

describe("a review spends the reserve kept for it", { timeout: loadScaledMs(240_000) }, () => {
  it("is claimed when the reserve is all that is left, and nothing stays held for it after it passes", async () => {
    let answer: SingleCallAnswer | "pending" = "pending";
    const w = await onlyTheReserveLeft(() => answer);
    try {
      await w.t.until(w.driver, () => call(w)?.state === "accepted", 120);
      // mutation: fund the review without releasing the reserve -> no call is ever claimed (unfunded), red
      expect(call(w)!.grant.work.tokens).toBe(200_000);
      // mutation: leave the active calls out of assertKnownConservation -> recovery-blocked, red
      expect(() => conserve(w)).not.toThrow();
      expect(setLimit(w, { attempts: body(w).limit.attempts + 1 })).not.toHaveProperty("error");
      answer = { outcome: "complete", output: verdicts({ AC1: "met", AC2: "met" }), tokens: 40_000 } as SingleCallAnswer;
      await w.t.until(w.driver, () => w.review()?.state === "passed", 120);
      expect(body(w)).toMatchObject({ reviewRemaining: { tokens: 0, attempts: 0 }, reserved: { tokens: 0 } });
      expect(() => conserve(w)).not.toThrow();
    } finally { await w.t.h.dispose(); }
  });

  it("a stopped review whose usage is unknown is charged once", async () => {
    let answer: SingleCallAnswer | "pending" = "pending";
    const w = await onlyTheReserveLeft(() => answer), { t } = w;
    try {
      await t.until(w.driver, () => call(w)?.state === "accepted", 120);
      answer = { outcome: "aborted", tokens: null } as SingleCallAnswer;
      await t.service.handoffStop(t.h.command("handoff-stop", {}));
      await t.until(w.driver, () => call(w)!.active === 0);
      await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }));
      const runId = call(w)!.runId;
      const decision = readSingleCallRecovery(t.h.store, "g", runId).decision;
      if (decision?.kind !== "accounting" || decision.grant === null) throw new Error("closed call must have a grant quote");
      const charge = t.h.runCommand("recovery-retry", runId, { scope: "run", runId, acknowledge: "charge-remaining-grant", quoteWitness: decision.grant.witness });
      await withCommandContext(charge.commandId, { client: "web", principal: "user:owner" } as never, () => t.service.recoveryRetry(charge as never));
      // mutation: put the unused grant back into the reserve when a call ends -> a deficit of the grant, red
      expect(body(w)).toMatchObject({ reserved: { tokens: 0 }, ledger: { budgetDeficit: { tokens: 0 } } });
      expect(() => conserve(w)).not.toThrow();
    } finally { await t.h.dispose(); }
  });

  it("does not take a group whose tasks passed the limit further past it", async () => {
    const w = await onlyTheReserveLeft(() => "pending"), { t } = w;
    try {
      // What a run had in flight when it met the cap: 180,000 of the reserve is used already, 20,000 is really left.
      const g = body(w);
      g.used.tokens += 180_000; g.ledger.used = g.used; g.ledger.budgetDeficit.tokens = 180_000;
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(g));
      await t.until(w.driver, () => w.review() !== null && w.review()!.state !== "pending", 60);
      expect(w.review()).toMatchObject({ state: "not-passed", why: "unfunded" });
      expect(call(w)).toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("a limit set on a confirmed group that is still ready does not bring a released reserve back", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }] }), { t } = w;
    try {
      expect(body(w).status).toBe("ready");
      t.h.store.transaction(() => releaseReviewReserve(t.h.store, "g"));
      expect(setLimit(w, { attempts: body(w).limit.attempts + 5 })).not.toHaveProperty("error");
      // mutation: mirror by the group's status instead of the proposal's state -> 200,000 and recovery-blocked, red
      expect(body(w).reviewRemaining.tokens).toBe(0);
      expect(() => conserve(w)).not.toThrow();
    } finally { await t.h.dispose(); }
  });

  it("keeps nothing while the group's usage is unknown: what is left is not known either", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }] }), { t } = w;
    try {
      t.h.store.transaction(() => releaseReviewReserve(t.h.store, "g"));
      const g = body(w) as Ledger & { ledger: { usageUnknown: boolean } };
      g.ledger.usageUnknown = true;
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(g));
      t.h.store.transaction(() => keepReviewReserve(t.h.store, "g"));
      // mutation: drop the usageUnknown guard -> 200,000, red
      expect(body(w).reviewRemaining.tokens).toBe(0);
    } finally { await t.h.dispose(); }
  });

  it.each([["a rest that covers both", 5_000_000, 200_000], ["a small rest, of which it takes half", 100_000, 50_000]])("a fix task keeps the reserve again, out of %s", async (_name, spare, kept) => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => ({ outcome: "complete", output: verdicts({ AC1: "not-met", AC2: "met" }) }) }), { t } = w;
    try {
      await w.runAll();
      // What the fix itself reserves -- its handoff and the 1M work floor (autoFixTokenCeiling) -- beside the review's own 11,000
      // (fixtures/singleCallAnswers.ts); `spare` is what they leave.
      const handoff = readBudgetProposal(t.h.store, "g").allocations.find((a) => a.ownerKind === "task" && a.bucket === "handoff")!.amount.tokens!;
      const g = body(w);
      expect(setLimit(w, { tokens: g.used.tokens + g.reserved.tokens - g.reviewRemaining.tokens + handoff + 1_000_000 + 11_000 + spare })).not.toHaveProperty("error");
      await t.until(w.driver, () => t.h.store.db.prepare("SELECT 1 FROM work_items WHERE id='review-fix-1'").get() !== undefined, 200);
      // mutation: do not keep it again -> 0, red; keep the whole of a small rest -> 100,000, red
      expect(body(w).reviewRemaining.tokens).toBe(kept);
      expect(() => conserve(w)).not.toThrow();
    } finally { await t.h.dispose(); }
  });
});
