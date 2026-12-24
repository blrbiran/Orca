// Spec docs/superpowers/specs/2026-12-21-retire-estimate-history-forecast-design.md D4 (#718): the history reference also
// carries a mean (from five tasks), and one forecast prices the group where a person chooses or raises its limit -- the
// editable proposal view (a preview reference), limitCheck's `limit-below-forecast`, the group view and card, the import
// result and the group-cap raise.
import { describe, expect, it } from "vitest";
import { costReferenceOf } from "../../src/control/estimateHistory.js";
import { groupForecast, limitCheck, fundingPreview } from "../../src/control/fundedAllowance.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { importControlPlan, type ImportCommand } from "../../src/control/planImport.js";
import { readBudgetProposal } from "../../src/control/queries.js";
import type { ControlStore } from "../../src/control/store.js";
import { WebControlService } from "../../src/control/webService.js";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const M = 1_000_000;
type Fixture = Awaited<ReturnType<typeof webFixture>>;
const REPO = { plan: { repoId: "repo" } };
let runSeq = 0;
/** One finished task of another group of the repository, `tokens` work tokens over one run. */
function seedDone(store: ControlStore, groupId: string, tokens: number): void {
  store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,1,1,?)").run(groupId, JSON.stringify(REPO));
  store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES (?,'a',1,?)").run(groupId, JSON.stringify({ workItemId: "a", taskId: "a", kind: "task", status: "done" }));
  store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,'a',1,0,?)").run(`seed-run-${++runSeq}`, groupId, JSON.stringify({ unknown: { work: false }, cumulative: { work: { tokens } } }));
}
/** Five tasks: median 2M, mean (1 + 1 + 2 + 3 + 13) / 5 = 4M. */
const FIVE = [1 * M, 1 * M, 2 * M, 3 * M, 13 * M];
const seedFive = (store: ControlStore): void => FIVE.forEach((tokens, i) => seedDone(store, `h${i}`, tokens));

const TASKS = ["t1", "t2"].map((taskId) => ({ taskId, tokenBudget: null }));
const fixture = () => webFixture(profileSnapshot(), TASKS, { tokenPolicy: "optional-v1", modelVersion: "followup-g" });
/** The authored handoff and goal-review tokens, which the forecast adds to the tasks' own. */
function allocationTokens(h: Fixture): number {
  return readBudgetProposal(h.store, "g").allocations.filter((a) => (a.ownerKind === "task" && a.bucket === "handoff") || a.ownerKind === "goal-review")
    .reduce((sum, a) => sum + (a.amount.tokens ?? 0), 0);
}
function setLimit(h: Fixture, tokens: number | null): void {
  const proposal = readBudgetProposal(h.store, "g");
  const answer = new WebControlService(h.deps).editProposal(h.command("proposal-edit", { baseProposalVersion: proposal.proposalVersion, operations: [], proposedGroupLimit: { ...proposal.groupLimit, tokens } }));
  if ("error" in (answer as object)) throw new Error(JSON.stringify(answer));
}

describe("the reference's mean (D4)", { timeout: loadScaledMs(120_000) }, () => {
  it("confirm freezes the mean from five tasks, and none from fewer", async () => {
    const h = await fixture();
    try {
      seedFive(h.store);
      expect(await new WebControlService(h.deps).confirm(h.command("confirm", { ...await h.confirmPayload(), budgetMode: "soft" }))).toMatchObject({ result: { kind: "confirmed" } });
      // mutation: drop meanTokens from costReferenceFromHistory -> absent, red
      expect(JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)).costReference).toEqual({ tokens: 2 * M, activeMs: 0, n: 5, meanTokens: 4 * M });
    } finally { await h.dispose(); }
    const four = await fixture();
    try {
      FIVE.slice(0, 4).forEach((tokens, i) => seedDone(four.store, `h${i}`, tokens));
      expect(await new WebControlService(four.deps).confirm(four.command("confirm", { ...await four.confirmPayload(), budgetMode: "soft" }))).toMatchObject({ result: { kind: "confirmed" } });
      // mutation: HISTORY_MEAN_MIN_SAMPLE 3 -> a mean of 1.75M from four tasks, red
      expect(JSON.parse(String(four.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)).costReference).toEqual({ tokens: 1.5 * M, activeMs: 0, n: 4 });
    } finally { await four.dispose(); }
  });

  it("a malformed stored mean reads as absent, the rest of the reference stays", () => {
    // mutation: read meanTokens unchecked -> -1 / 1.5 kept, red
    expect(costReferenceOf({ costReference: { tokens: 2 * M, activeMs: 0, n: 5, meanTokens: -1 } })).toEqual({ tokens: 2 * M, activeMs: 0, n: 5 });
    expect(costReferenceOf({ costReference: { tokens: 2 * M, activeMs: 0, n: 5, meanTokens: 1.5 } })).toEqual({ tokens: 2 * M, activeMs: 0, n: 5 });
    expect(costReferenceOf({ costReference: { tokens: 2 * M, activeMs: 0, n: 5, meanTokens: 4 * M } })).toEqual({ tokens: 2 * M, activeMs: 0, n: 5, meanTokens: 4 * M });
  });
});

describe("one forecast where a limit is chosen (D4, F4)", { timeout: loadScaledMs(120_000) }, () => {
  it("the editable view previews the reference confirm would freeze, prices the expectations and the forecast with it", async () => {
    const h = await fixture();
    try {
      seedFive(h.store);
      const view = readControlGroup(h.store, "epoch", "g");
      // mutation: the editable view without the preview (frozen only) -> costReference absent, red
      expect(view.costReference).toEqual({ tokens: 2 * M, activeMs: 0, n: 5, meanTokens: 4 * M });
      // B1's expectation is the median; the forecast is n x mean plus the allocations.
      expect(view.workItems.map((item) => item.expected?.tokens)).toEqual([2 * M, 2 * M]);
      // mutation: forecast from the median -> 4M + allocations, red
      expect(view.forecast).toEqual({ tokens: 2 * 4 * M + allocationTokens(h), basis: "history" });
      // Confirm freezes the same reference; the view reads it frozen, and history landing later changes nothing.
      expect(await new WebControlService(h.deps).confirm(h.command("confirm", { ...await h.confirmPayload(), budgetMode: "soft" }))).toMatchObject({ result: { kind: "confirmed" } });
      seedDone(h.store, "later", 90 * M);
      const confirmed = readControlGroup(h.store, "epoch", "g");
      expect(confirmed.costReference).toEqual(view.costReference);
      expect(confirmed.forecast).toEqual(view.forecast);
      // The polled card carries the same forecast from the frozen reference.
      // mutation: drop the card's forecast -> undefined, red
      expect(readGroupSummary(h.store, "g").card?.forecast).toEqual(view.forecast);
    } finally { await h.dispose(); }
  });

  // Review M2: a task whose later run's usage is unknown still has its known earlier run taken off its forecast -- the
  // group's `used` already counts that run -- in the stored adapter (groupCapWait's) and the view's and card's alike.
  it("a task with an unknown run keeps its known runs as a lower bound, in every adapter", async () => {
    const h = await fixture();
    try {
      seedFive(h.store);
      const service = new WebControlService(h.deps);
      expect(await service.confirm(h.command("confirm", { ...await h.confirmPayload(), budgetMode: "soft" }))).toMatchObject({ result: { kind: "confirmed" } });
      await service.start(h.command("start", {}));
      const claimed = await deliverScheduledStart({ store: h.store, profileRouter: h.deps.profileRouter, admissionGate: h.deps.admissionGate }, "g");
      if (claimed.kind !== "claimed") throw new Error(JSON.stringify(claimed));
      const known = JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(claimed.runId)!.body));
      const taskId = String(known.taskId);
      known.unknown = { ...known.unknown, work: false };
      known.cumulative = { ...known.cumulative, work: { ...known.cumulative.work, tokens: M } };
      h.store.db.prepare("UPDATE runs SET active=0, body=? WHERE id=?").run(JSON.stringify(known), claimed.runId);
      const unknown = { ...known, runId: "run-unknown", unknown: { ...known.unknown, work: true }, cumulative: { ...known.cumulative, work: { ...known.cumulative.work, tokens: 0 } } };
      h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('run-unknown','g',?,2,0,?)").run(taskId, JSON.stringify(unknown));
      // The task's lineage names both runs, the unknown one current (the view checks it).
      h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.currentRunId','run-unknown','$.lineageRunIds',json(?)) WHERE group_id='g' AND id=?").run(JSON.stringify([claimed.runId, "run-unknown"]), taskId);
      const body = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      // Used + (mean 4M - the known 1M) for the task with the unknown run + 4M for the other + the allocations.
      // mutation: an unknown use subtracts nothing (either adapter passing no known part) -> 1M more, red
      const need = { tokens: Number(body.used.tokens) + 3 * M + 4 * M + allocationTokens(h), basis: "history" };
      expect(groupForecast(h.store, "g", costReferenceOf(body))).toEqual(need);
      const view = readControlGroup(h.store, "epoch", "g");
      expect(view.forecast).toEqual(need);
      // The view's expected figure still says the task's use is not known.
      expect(view.workItems.find((item) => item.taskId === taskId)?.expected?.usedTokens).toBeNull();
      expect(readGroupSummary(h.store, "g").card?.forecast).toEqual(need);
      // Review M3: a finished group's card has no forecast (its costs are final; the card shows used/limit).
      // mutation: price a done group's card too -> a forecast, red
      h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.status','done') WHERE id='g'").run();
      const card = readGroupSummary(h.store, "g").card;
      expect(card).toBeDefined();
      expect(card).not.toHaveProperty("forecast");
    } finally { await h.dispose(); }
  });

  it("no history: no reference and no forecast until a person sets amounts", async () => {
    const h = await fixture();
    try {
      const view = readControlGroup(h.store, "epoch", "g");
      expect(view).not.toHaveProperty("costReference");
      // mutation: a default figure without a reference -> a forecast, red
      expect(view.forecast).toBeNull();
      const set = h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.tokenIntent',json(?)) WHERE group_id='g' AND id=?");
      for (const id of ["t1", "t2"]) set.run(JSON.stringify({ tokens: 3 * M, hard: false, provenance: "human", estimateId: null }), id);
      expect(readControlGroup(h.store, "epoch", "g").forecast).toEqual({ tokens: 6 * M + allocationTokens(h), basis: "intent-only" });
    } finally { await h.dispose(); }
  });

  it("limitCheck warns limit-below-forecast before confirm, with the preview; a limit at the forecast does not", async () => {
    const h = await fixture();
    try {
      seedFive(h.store);
      const need = 2 * 4 * M + allocationTokens(h);
      setLimit(h, need - 1);
      const check = limitCheck(h.store, "g", fundingPreview(h.store, "g", Date.now()))!;
      // mutation: limitCheck without the preview reference -> forecast null, no warning, red
      expect(check.forecast).toEqual({ tokens: need, basis: "history" });
      expect(check.warnings.map((w) => w.code)).toContain("limit-below-forecast");
      expect(check.warnings.find((w) => w.code === "limit-below-forecast")!.message).toBe(`limit ${(need - 1).toLocaleString("en-US")} < the ${need.toLocaleString("en-US")} this group is expected to need (this repository's finished tasks); tasks will park at the cap before the work is done`);
      // The preview also gives the expectations before confirm (lane-below-expected reads them).
      expect(check.largestExpected).toMatchObject({ tokens: 2 * M });
      // mutation: compare with <= -> a warning at equality, red
      setLimit(h, need);
      expect(limitCheck(h.store, "g", fundingPreview(h.store, "g", Date.now()))!.warnings.map((w) => w.code)).not.toContain("limit-below-forecast");
    } finally { await h.dispose(); }
  });

  it("the import result carries the repository's reference and the plan's forecast", async () => {
    const h = await fixture();
    try {
      // The fixture's own import found no history.
      // mutation: drop the import forecast -> absent, red
      expect(h.imported.result).toMatchObject({ kind: "imported", forecast: { reference: null, need: null } });
      seedFive(h.store);
      const command: ImportCommand = { schema: "orca-raw-command-v1", commandId: "import-g2", expectedRevision: 0, actorId: "human", verb: "import-plan", target: { kind: "group", groupId: "g2" }, payload: { groupId: "g2", repoId: "repo", planId: "plan" } };
      const imported = importControlPlan(h.deps as never, command);
      if (!("result" in imported) || imported.result.kind !== "imported") throw new Error(JSON.stringify(imported));
      const allocations = readBudgetProposal(h.store, "g2").allocations.filter((a) => (a.ownerKind === "task" && a.bucket === "handoff") || a.ownerKind === "goal-review").reduce((sum, a) => sum + (a.amount.tokens ?? 0), 0);
      // The other group g (two tasks, not done) is no history; the five seeded tasks are.
      expect(imported.result.forecast).toEqual({ reference: { tokens: 2 * M, activeMs: 0, n: 5, meanTokens: 4 * M }, need: { tokens: 2 * 4 * M + allocations, basis: "history" } });
    } finally { await h.dispose(); }
  });
});
