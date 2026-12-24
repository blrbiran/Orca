import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { readCheckState } from "../../src/control/checks/state.js";
import { awaitingPersonConfirm } from "../../src/control/autoConfirm.js";
import type { OperatorPreferences, PartialSelection } from "../../src/control/agentSelection.js";
import { ControlError } from "../../src/control/errors.js";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import { seedPreferences } from "./fixtures/agents.js";
import { markGroupsDone } from "../../src/control/groupDone.js";
import { flagDecision, listFlagsInvolving, listFlaggedDecisions, readFlaggedDecision } from "../../src/control/flaggedDecisions.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import { MODEL_REVIEW_ADMIT_MS } from "../../src/control/systemDebugMark.js";
import { autoStartPass, ORCHESTRATION_ACTOR, recordConfirmed } from "../../src/control/orchestration.js";
import { readArchivedPlan, readBudgetProposal } from "../../src/control/queries.js";
import { readCanonicalRecord } from "../../src/control/snapshot.js";
import { TASK_WORK } from "../../src/control/defaultAmounts.js";
import { readSystemDebugMark } from "../../src/control/systemDebug.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { WebControlService } from "../../src/control/webService.js";
import { readRepositorySettingsBody, writeRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import type { FakeBehaviour } from "./fixtures/driverPort.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Checks spec 2026-10-22 §6 (plan Task 9, criterion 8): the model review as a read-only system run. The pump opens one
 * review group as orca-auto when its trigger holds on the range since the watermark; the group is confirmed with the
 * newest confirmed group's profiles, admitted last, run by a synthetic ccloop over a real repository, and settled by
 * code into exactly one end. A completed review routes valid findings (major ⇒ a fix group and a red flag; minor ⇒ a
 * minor flag), drops invalid ones with their reason, and moves the watermark; an errored one moves nothing. No paid run.
 */
const DAY = 86_400_000;
type Snapshot = { attemptsRemaining: number; timeRemainingMs: number; tokenBudgetRemaining: number | null };

async function world(options: { behaviour?: FakeBehaviour; budgetSnapshot?: Snapshot; reviewerExtra?: Record<string, string>; setup?: string[]; useDistinctAgents?: boolean; ceilingAt?: number; reviewProbe?: (selection: PartialSelection) => void } = {}) {
  let now = Date.parse("2026-10-22T00:00:00.000Z");
  let findings: unknown = null;
  const t = await driverHarness([options.setup === undefined ? { taskId: "a" } : { taskId: "a", contextExtra: { setupCommands: options.setup } }], {
    storeNow: () => now,
    ...(options.useDistinctAgents ? { planAgents: { agent: { agent: "codex", model: "confirmed-worker" }, reconcileAgent: { agent: "claude", model: "confirmed-reconcile" } } } : {}),
    files: (id) => id === "debug" ? { ".orca-review/findings.json": JSON.stringify(findings), ...(options.reviewerExtra ?? {}) } : { [id]: `${id}\n` },
    behaviour: (id) => id === "debug" ? options.behaviour ?? "succeed" : "succeed",
    // The review's run stopped by its live ceiling, `ceilingAt` tokens spent (ccloop's `exhausted`, resumable).
    ...(options.ceilingAt === undefined ? {} : { tokenPolicy: "optional-v1" as const, modelVersion: "followup-g" as const, workTokens: () => options.ceilingAt!, stopReason: () => "live token ceiling reached",
      liveCeilingStop: (id, envelope) => id !== "debug" || envelope.liveCeiling === undefined ? undefined
        : { revision: envelope.liveCeiling.revision, tokens: envelope.liveCeiling.tokens, cause: "group" as const, observedTokens: options.ceilingAt!, phase: "execute" as const, at: "mid-call" as const } }),
    ...(options.budgetSnapshot ? { budgetSnapshot: (id: string) => id === "debug" ? options.budgetSnapshot : undefined } : {}),
  });
  const { h, repo } = t;
  const newService = () => new WebControlService({ ...h.deps, port: { ...h.deps.port, resolveAgent: async (partial) => {
    options.reviewProbe?.(partial);
    return h.deps.port.resolveAgent(partial);
  } }, now: () => new Date(now), knownRepository: (repoId: string) => repoId === "repo", resolveRepository: () => repo });
  const service = newService();
  const body = (groupId: string) => JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!.body)) as Record<string, unknown>;
  /** A group merged into main with `files` changed (what the integration pass records). */
  const land = async (groupId: string, files: Record<string, string>): Promise<string> => {
    for (const [path, content] of Object.entries(files)) { await mkdir(dirname(join(repo, path)), { recursive: true }); await writeFile(join(repo, path), content); }
    git(repo, "add", "-A"); git(repo, "commit", "-q", "--allow-empty", "-m", `land ${groupId}`);
    const commit = git(repo, "rev-parse", "main");
    if (h.store.db.prepare("SELECT 1 FROM groups WHERE id=?").get(groupId) === undefined) h.importDeferred(groupId);
    const integration = { ...newGroupIntegration({ delivery: "local", trigger: "task", method: "merge", target: "main" })!, lastIntegrated: commit, integratedCommit: commit };
    h.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify({ ...body(groupId), status: "done", integration }), groupId);
    return commit;
  };
  const state = () => readCheckState(h.store, "repo", "model-review", "main");
  const reviews = () => h.store.db.prepare("SELECT id FROM groups WHERE substr(id,1,10)='sysreview-' ORDER BY rowid").all().map((row) => String(row.id));
  const findingGroups = () => h.store.db.prepare("SELECT id FROM groups WHERE substr(id,1,11)='sysfinding-' ORDER BY rowid").all().map((row) => String(row.id));
  const mark = (groupId: string) => readSystemDebugMark(body(groupId))!;
  /** The standard range: g1 and g2 both change shared.txt (overlap), g3 changes c.txt alone. */
  const landThree = async () => {
    await land("old", { "old.txt": "old\n" });
    expect((await service.checksPass()).initialised).toContain("repo");
    const W = git(repo, "rev-parse", "main");
    const g1 = await land("g1", { "shared.txt": "one\n", "a1.txt": "a1\n" });
    const g2 = await land("g2", { "shared.txt": "one\ntwo\n", "b1.txt": "b1\n" });
    const g3 = await land("g3", { "c.txt": "c\n" });
    return { W, g1, g2, g3 };
  };
  const driver = t.driver();
  /** Confirm (system debug pass), admit (auto start), claim and drive the review's task until its run settles or blocks. */
  const driveReview = async (reviewId: string): Promise<string> => {
    expect((await service.systemDebugPass()).confirmed).toContain(reviewId);
    expect((await service.autoStart()).started).toContain(reviewId);
    const delivered = await deliverScheduledStart(t.dispatch, reviewId);
    if (delivered.kind !== "claimed") throw new Error(`review claim refused: ${JSON.stringify(delivered)}`);
    await t.until(driver, () => ["settled", "blocked", "settled-recoverable"].includes(t.body(delivered.runId).state), 120);
    return delivered.runId;
  };
  return {
    t, h, repo, service, newService, body, land, state, reviews, findingGroups, mark, landThree, driveReview,
    reviewAgent: (id: string) => JSON.parse(String(h.store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id='debug'").get(id)!.body)).agent,
    setFindings: (doc: unknown) => { findings = doc; }, advance: (ms: number) => { now += ms; }, now: () => now,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const doc = (from: string, to: string, findings: unknown[]) => ({ schema: "orca-model-review-findings-v1", range: { from, to }, findings });
const finding = (id: string, severity: "major" | "minor", evidence: Array<[string, string, number]>) => ({
  id, category: "contract-drift", severity, title: `t ${id}`, explanation: `e ${id}`, suggestedFix: `f ${id}`,
  evidence: evidence.map(([groupId, path, line]) => ({ groupId, path, line, note: "n" })),
});
const goodFindings = (w: World, reviewId: string) => {
  const { from, to } = w.mark(reviewId).source as { from: string; to: string };
  return doc(from, to, [
    finding("drift-major", "major", [["g1", "shared.txt", 1], ["g2", "shared.txt", 2]]),
    finding("dup-minor", "minor", [["g1", "a1.txt", 1], ["g2", "b1.txt", 1]]),
    // g3 never changed shared.txt: dropped by code.
    finding("bad-ref", "major", [["g3", "shared.txt", 1], ["g1", "shared.txt", 1]]),
  ]);
};
/** Opens the review on the standard range; returns its id. */
const openOne = async (w: World): Promise<string> => {
  await w.landThree();
  const opened = await w.service.checksPass();
  expect(opened.opened).toHaveLength(1);
  expect(w.reviews()).toEqual(opened.opened);
  return opened.opened[0]!;
};
const settledOf = (w: World, reviewId: string) => w.mark(reviewId).settled;
/** What the overview asks a person about a settled review, once the driver round's done pass has run. */
const waitsOnAPerson = (w: World, reviewId: string) => {
  // mutation: drop the model-review branch of groupDone.ts systemCompletion -> a task-attention row, red
  // mutation: count the blocked run as going on (groupDone.ts, or controlOverview.ts `finished`) -> a row for run-failed, red
  w.h.store.transaction(() => { markGroupsDone(w.h.store); });
  return readControlOverview(w.h.store, "epoch", null, undefined, w.h.deps.defaults()).steps.filter(({ groupId }) => groupId === reviewId);
};

describe("the model review run (checks spec §6, criterion 8)", { timeout: loadScaledMs(240_000) }, () => {
  it("opens one read-only review as orca-auto, routes valid findings, drops the invalid one, and moves the watermark", async () => {
    const w = await world(); try {
      // The project's own default merges into main: a review must still never carry it (it never lands, §6.1).
      writeRepositorySettingsBody(w.h.store, "repo", { workspaceMode: "worktree", revision: 1, integration: { delivery: "local", trigger: "task", method: "merge", target: "main" } } as never);
      const { W } = await w.landThree();
      const H = git(w.repo, "rev-parse", "main");
      const opened = await w.service.checksPass();
      expect(opened.opened).toHaveLength(1);
      const reviewId = opened.opened[0]!;
      expect(reviewId).toMatch(/^sysreview-[a-f0-9]{16}$/);
      // A second pass while it is open opens nothing.
      expect((await w.service.checksPass()).opened).toEqual([]);
      const mark = w.mark(reviewId);
      expect(mark.source).toEqual({ kind: "model-review", repoId: "repo", target: "main", from: W, to: H, runSeq: 1 });
      expect(mark.stackOn).toBeNull();
      expect(mark.openedAt).toBe(w.now());
      // The open is orca-auto's command.
      const command = w.h.store.db.prepare("SELECT result FROM commands WHERE group_id=?").get(reviewId);
      expect(JSON.parse(String(command!.result))).toMatchObject({ actorId: ORCHESTRATION_ACTOR, verb: "system-debug-open" });
      // §6.2: the inputs are files under the runs root; the facts name the directory, whose index hash is on the mark.
      const inputDir = mark.review!.inputDir;
      expect(existsSync(join(inputDir, "index.json"))).toBe(true);
      expect(statSync(inputDir).mode & 0o777).toBe(0o700);
      expect(createHash("sha256").update(readFileSync(join(inputDir, "index.json"))).digest("hex")).toBe(mark.review!.inputSha256);
      const contract = JSON.parse(readArchivedPlan(w.h.store, reviewId).plan.tasks[0]!.originalContractCanonicalJson) as { objective: { goal: string }; context: { targetPaths: string[] } };
      expect(contract.objective.goal).toContain(inputDir);
      expect(contract.context.targetPaths).toEqual([".orca-review/findings.json", ".decisions/**"]);
      expect(JSON.parse(readFileSync(join(inputDir, "range.json"), "utf8")).groups.map((group: { groupId: string }) => group.groupId)).toEqual(["g1", "g2", "g3"]);
      // Stripped group: no goal-review and no handoff money; the work grant and the limit are the review budget.
      const proposal = readBudgetProposal(w.h.store, reviewId) as unknown as { allocations: Array<{ ownerKind: string; bucket: string; amount: { tokens: number; activeMs: number } }>; groupLimit: { tokens: number } };
      const allocation = (kind: string, bucket: string) => proposal.allocations.find((entry) => entry.ownerKind === kind && entry.bucket === bucket)!;
      expect(allocation("goal-review", "review").amount).toEqual({ tokens: 0, activeMs: 0, attempts: 0, sessions: 0 });
      expect(allocation("task", "handoff").amount).toEqual({ tokens: 0, activeMs: 0, attempts: 0, sessions: 0 });
      expect(allocation("task", "work").amount.tokens).toBe(TASK_WORK.tokens);
      expect(proposal.groupLimit.tokens).toBe(TASK_WORK.tokens);
      expect(w.body(reviewId).integration).toBeUndefined();

      // Confirmed with the newest confirmed group's profiles (the harness's "g").
      w.setFindings(goodFindings(w, reviewId));
      // A group lands while the review runs: nothing waits on the review.
      const late = await w.land("g4", { "late.txt": "late\n" });
      await w.driveReview(reviewId);
      expect(readBudgetProposal(w.h.store, reviewId).profiles?.worker.profileId).toBe(readBudgetProposal(w.h.store, "g").profiles?.worker.profileId);
      expect(listFlaggedDecisions(w.h.store, reviewId).filter((row) => row.source === "test-change")).toEqual([]);
      const settled = await w.service.systemDebugPass();
      expect(settled.settled).toContain(reviewId);
      expect(settledOf(w, reviewId)?.state).toBe("completed");

      // One major ⇒ a fix group (orca-auto) and a red flag on the review group, naming both involved groups.
      expect(w.findingGroups()).toHaveLength(1);
      const fixId = w.findingGroups()[0]!;
      expect(w.mark(fixId).source).toEqual({ kind: "model-review-finding", repoId: "repo", reviewGroupId: reviewId, findingId: "drift-major" });
      const fixContract = JSON.parse(readArchivedPlan(w.h.store, fixId).plan.tasks[0]!.originalContractCanonicalJson) as { verification: { requiredChecks: string[] }; objective: { goal: string } };
      expect(fixContract.verification.requiredChecks).toEqual(["true"]);
      expect(fixContract.objective.goal).toContain("shared.txt");
      // Final-review fix wave (I3): the involved groups have no setup, so the fix's contract names none (bytes kept).
      expect("setupCommands" in (fixContract as unknown as { context: Record<string, unknown> }).context).toBe(false);
      const major = readFlaggedDecision(w.h.store, `model-review:${reviewId}:drift-major`)!;
      expect(major).toMatchObject({ groupId: reviewId, source: "model-review", state: "flagged", severity: "major", involvedGroupIds: ["g1", "g2"], flaggedBy: ORCHESTRATION_ACTOR });
      const minor = readFlaggedDecision(w.h.store, `model-review:${reviewId}:dup-minor`)!;
      expect(minor).toMatchObject({ groupId: reviewId, severity: "minor", involvedGroupIds: ["g1", "g2"] });
      expect(readFlaggedDecision(w.h.store, `model-review:${reviewId}:bad-ref`)).toBeNull();
      expect(listFlagsInvolving(w.h.store, "g1").map((row) => row.decisionId).sort()).toEqual([`model-review:${reviewId}:drift-major`, `model-review:${reviewId}:dup-minor`]);
      expect(listFlagsInvolving(w.h.store, "g3")).toEqual([]);

      // The watermark moves to the head read at the start, not past the late landing; the record keeps the dropped one.
      const last = w.state()!.last!;
      expect(w.state()!.watermark).toBe(H);
      expect(w.state()!.watermark).not.toBe(late);
      expect(w.state()!.failureStreak).toBe(0);
      expect(last).toMatchObject({ state: "completed", reviewGroupId: reviewId, debugGroupIds: [fixId], from: W, to: H, groups: ["g1", "g2", "g3"] });
      const record = JSON.parse(readCanonicalRecord(w.h.store, last.recordHash!)) as { valid: Array<{ id: string }>; dropped: Array<{ findingId: string; reason: string }> };
      expect(record.valid.map((entry) => entry.id)).toEqual(["drift-major", "dup-minor"]);
      expect(record.dropped).toEqual([{ findingId: "bad-ref", reason: "ref-not-in-range:g3:shared.txt" }]);

      // The fix group is confirmed on the next pass (profiles from the involved groups, else the repository's newest).
      expect((await w.service.systemDebugPass()).confirmed).toContain(fixId);
      // The review itself is never folded or landed: its branch is its own, and nothing is settled again.
      expect(git(w.repo, "rev-parse", "main")).toBe(late);
      expect((await w.service.systemDebugPass()).settled).toEqual([]);
    } finally { await w.h.dispose(); }
  });

  it.each<{ preferences: OperatorPreferences; agent: string; model: string; label?: string }>([
    { preferences: { perAgent: {} }, agent: "claude", model: "confirmed-reconcile" },
    { preferences: { review: {}, perAgent: {} }, agent: "claude", model: "confirmed-reconcile", label: "empty review" },
    { preferences: { defaultAgent: "codex", review: { model: "owner-review-with-default" }, perAgent: {} }, agent: "codex", model: "owner-review-with-default" },
    { preferences: { defaultAgent: "codex", perAgent: { codex: { model: "owner-default" } } }, agent: "codex", model: "owner-default" },
    { preferences: { defaultAgent: "codex", review: { agent: "claude", model: "owner-review" }, perAgent: {} }, agent: "claude", model: "owner-review" },
  ])("binds the real confirmer's choice or the confirmed reconcile selection ($model)", async ({ preferences, agent, model }) => {
    const w = await world({ useDistinctAgents: true }); try {
      seedPreferences(w.h.store, "human", preferences, 1);
      const reviewId = await openOne(w);
      const planHash = readArchivedPlan(w.h.store, reviewId).planHash;
      // A newer confirmed source has different context policy, and the original operator edits preferences.
      w.h.importDeferred("new-source");
      w.advance(1);
      const payload = { ...(await w.h.confirmPayload()), planHash: readArchivedPlan(w.h.store, "new-source").planHash,
        contextPolicy: { handoffAtContextTokens: null } };
      const newer = w.h.rawCommand("confirm-new-source", 1, "confirm", { kind: "group", groupId: "new-source" }, payload);
      expect(await w.service.confirm({ ...newer, actorId: "new-confirming-person" } as never)).toMatchObject({ result: { kind: "confirmed" } });
      seedPreferences(w.h.store, "human", { defaultAgent: "claude", review: { model: "later-preference" }, perAgent: {} }, 2);
      expect((await w.newService().systemDebugPass()).confirmed).toContain(reviewId);
      expect(w.reviewAgent(reviewId)).toMatchObject({ agent, model });
      expect(readBudgetProposal(w.h.store, reviewId).contextPolicy).toEqual({ handoffAtContextTokens: 800_000 });
      expect(readArchivedPlan(w.h.store, reviewId).planHash).toBe(planHash);
    } finally { await w.h.dispose(); }
  });

  it("uses a confirmed worker when the inherited reconcile installation is no longer eligible", async () => {
    const w = await world({ useDistinctAgents: true, reviewProbe: (selection) => {
      if (selection.model === "confirmed-reconcile") throw new ControlError("agent-installation-missing", "claude");
    } }); try {
      seedPreferences(w.h.store, "human", { perAgent: {} }, 1);
      const reviewId = await openOne(w);
      await w.service.systemDebugPass();
      await w.service.systemDebugPass();
      expect(w.reviewAgent(reviewId)).toMatchObject({ agent: "codex", model: "confirmed-worker" });
    } finally { await w.h.dispose(); }
  });

  it("keeps the slot's named refusal for an explicit review model without a fallback or a new trigger", async () => {
    const w = await world({ useDistinctAgents: true, reviewProbe: (selection) => {
      if (selection.model === "rejected-review-model") throw new ControlError("agent-selection-invalid", "unsupported-model");
    } }); try {
      seedPreferences(w.h.store, "human", { defaultAgent: "codex", review: { agent: "claude", model: "rejected-review-model" }, perAgent: {} }, 1);
      writeRepositorySettingsBody(w.h.store, "repo", { workspaceMode: "worktree", revision: 1,
        checks: { modelReview: { trigger: { all: [{ any: [{ kind: "overlapping-files", minGroups: 2 }, { kind: "since-last", ms: 600_000 }] }] } } } });
      const reviewId = await openOne(w);
      const watermark = w.state()!.watermark;
      expect((await w.service.systemDebugPass()).settled).toContain(reviewId);
      const detail = "confirm-refused:task:debug:agent-selection-invalid:unsupported-model";
      expect(w.state()).toMatchObject({ watermark, failureStreak: 1, last: { state: "errored", detail } });
      expect(settledOf(w, reviewId)).toMatchObject({ detail });
      expect((await w.service.checksPass()).opened).toEqual([]);
      expect(w.h.store.db.prepare("SELECT id FROM runs WHERE group_id=?").all(reviewId)).toEqual([]);
      w.advance(600_000);
      const retried = await w.service.checksPass();
      expect(retried.opened).toHaveLength(1);
      expect(retried.opened[0]).not.toBe(reviewId);
    } finally { await w.h.dispose(); }
  });

  it("a review cannot acquire a publishing scheme even if one is already stored on its draft", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      const scheme = { delivery: "local" as const, trigger: "task" as const, method: "merge" as const, target: "main" };
      const revision = Number(w.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(reviewId)!.revision);
      const command = w.h.rawCommand("review-delivery", revision, "set-group-integration", { kind: "group", groupId: reviewId }, { integration: scheme });
      expect(await w.service.setGroupIntegration(command as never)).toMatchObject({ error: { code: "integration-invalid", message: "integration-invalid:model-review-read-only" } });
      w.h.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify({ ...w.body(reviewId), integration: newGroupIntegration(scheme) }), reviewId);
      expect((await w.service.systemDebugPass()).settled).toContain(reviewId);
      expect(settledOf(w, reviewId)).toMatchObject({ detail: "confirm-refused:integration-invalid:model-review-read-only" });
      expect(readBudgetProposal(w.h.store, reviewId).state).toBe("editable");
    } finally { await w.h.dispose(); }
  });

  it("refuses a start whose capability probe completes at the admission deadline", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).confirmed).toContain(reviewId);
      w.advance(MODEL_REVIEW_ADMIT_MS - 1);
      const { profileRouter, ...deps } = w.service.deps;
      let crossed = false;
      const starting = new WebControlService({ ...deps, profileRouter: { ...profileRouter, probe: async (...args) => {
        if (!crossed) { crossed = true; w.advance(1); }
        return profileRouter.probe(...args);
      } } });
      const revision = Number(w.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(reviewId)!.revision);
      const command = w.h.rawCommand("late-review-start", revision, "start", { kind: "group", groupId: reviewId }, {});
      expect(await starting.start(command as never)).toMatchObject({ error: { code: "group-state-invalid", message: "group-state-invalid:review-admission-expired" } });
      expect(w.h.store.db.prepare("SELECT id FROM scheduler_wakes WHERE group_id=? AND kind='start'").all(reviewId)).toEqual([]);
      expect((await w.service.systemDebugPass()).settled).toContain(reviewId);
      expect(settledOf(w, reviewId)).toMatchObject({ detail: "not-admitted" });
    } finally { await w.h.dispose(); }
  });

  it("keeps a transient peer failure pending and confirms the same review after recovery", async () => {
    let unavailable = true;
    const w = await world({ useDistinctAgents: true, reviewProbe: () => {
      if (unavailable) throw new ControlError("control-peer-timeout");
    } }); try {
      seedPreferences(w.h.store, "human", { perAgent: {} }, 1);
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).settled).toEqual([]);
      expect(w.state()).toMatchObject({ failureStreak: 0, last: { state: "running", reviewGroupId: reviewId, detail: "confirm-unavailable:task:debug:control-peer-timeout" } });
      expect(settledOf(w, reviewId)).toBeNull();
      unavailable = false;
      expect((await w.newService().systemDebugPass()).confirmed).toContain(reviewId);
      expect(w.reviewAgent(reviewId)).toMatchObject({ agent: "claude", model: "confirmed-reconcile" });
      expect(w.state()?.last?.detail).toBeNull();
      expect(w.reviews()).toEqual([reviewId]);
    } finally { await w.h.dispose(); }
  });

  it("makes a previously settled draft terminal and refuses confirmation through the command authority", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      const payload = { ...(await w.h.confirmPayload()), planHash: readArchivedPlan(w.h.store, reviewId).planHash };
      const command = (id: string) => w.h.rawCommand(id, Number(w.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(reviewId)!.revision), "confirm", { kind: "group", groupId: reviewId }, payload);
      expect(awaitingPersonConfirm(w.h.store, w.body(reviewId), w.h.deps.defaults())).toBeNull();
      expect(await w.service.confirm(command("human-confirm-review") as never)).toMatchObject({ error: { code: "group-state-invalid", message: "group-state-invalid:system-debug-owned" } });
      const { admission: _admission, ...legacyReview } = w.mark(reviewId).review!;
      const legacy = { ...w.body(reviewId), systemDebug: { ...w.mark(reviewId), review: legacyReview, settled: { state: "errored", at: w.now(), detail: "previous refusal" } } };
      w.h.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify(legacy), reviewId);
      expect(readGroupSummary(w.h.store, reviewId)).toMatchObject({ state: "done", storedState: "draft", systemDebug: { settled: { detail: "previous refusal" } } });
      w.h.importDeferred("correction-debug");
      const debug = { correctionId: "c1", ordinal: 1, inputHash: "1".repeat(64), missing: [], agentFallback: null, undoHow: null, closing: null };
      w.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.debug',json(?)) WHERE id='correction-debug'").run(JSON.stringify(debug));
      const overview = readControlOverview(w.h.store, "epoch", null, undefined, w.h.deps.defaults());
      expect(overview.steps.filter(({ groupId }) => groupId === reviewId)).toEqual([]);
      expect(overview.steps).toContainEqual(expect.objectContaining({ groupId: "correction-debug", kind: "confirm-review" }));
      expect(await w.service.confirm({ ...command("confirm-settled-review"), actorId: ORCHESTRATION_ACTOR } as never)).toMatchObject({ error: { code: "group-closed", message: "group-closed:system-debug-settled" } });
      expect(readBudgetProposal(w.h.store, reviewId).state).toBe("editable");
    } finally { await w.h.dispose(); }
  });

  // Final-review fix wave (I3): a finding's fix runs the involved groups' checks, which need their setup; it has no source
  // task to inherit it from, so the open names the involved groups' setup.
  it("a major finding's fix group carries the involved groups' setup", async () => {
    const w = await world({ setup: ["true", "test -f shared.txt"] }); try {
      const reviewId = await openOne(w);
      w.setFindings(goodFindings(w, reviewId));
      await w.driveReview(reviewId);
      await w.service.systemDebugPass();
      expect(w.findingGroups()).toHaveLength(1);
      const fixContract = JSON.parse(readArchivedPlan(w.h.store, w.findingGroups()[0]!).plan.tasks[0]!.originalContractCanonicalJson) as { context: { setupCommands?: string[] } };
      // Mutation I3-M3 (the finding's open omits the setup) -> absent, red.
      expect(fixContract.context.setupCommands).toEqual(["true", "test -f shared.txt"]);
    } finally { await w.t.h.dispose(); }
  });

  it("an attempt that writes outside the findings file ends errored: not-read-only, watermark kept, streak 1", async () => {
    const w = await world({ reviewerExtra: { "src.txt": "changed\n" } }); try {
      const reviewId = await openOne(w);
      const W = w.state()!.watermark;
      w.setFindings(goodFindings(w, reviewId));
      await w.driveReview(reviewId);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "not-read-only" });
      expect(w.state()).toMatchObject({ watermark: W, failureStreak: 1, last: { state: "errored", detail: "not-read-only" } });
      expect(w.findingGroups()).toEqual([]);
      expect(listFlaggedDecisions(w.h.store, reviewId).filter((row) => row.source === "model-review")).toEqual([]);
    } finally { await w.h.dispose(); }
  });

  it("the post-run path check reads the work branch: a commit beside the findings ends errored: not-read-only", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      w.setFindings(goodFindings(w, reviewId));
      const runId = await w.driveReview(reviewId);
      // Someone (or something) added a commit to the review's branch after its run.
      const branch = `refs/heads/orca/${reviewId}`;
      const tip = git(w.repo, "rev-parse", branch);
      expect(w.t.body(runId).drive.landedCommit).toBe(tip);
      git(w.repo, "worktree", "add", "-q", join(w.h.root, "wt"), branch.replace("refs/heads/", ""));
      await writeFile(join(w.h.root, "wt", "extra.txt"), "x\n");
      git(join(w.h.root, "wt"), "add", "extra.txt"); git(join(w.h.root, "wt"), "commit", "-qm", "extra");
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "not-read-only" });
      expect(w.findingGroups()).toEqual([]);
    } finally { await w.h.dispose(); }
  });

  it("a findings file that names another range is errored: findings-invalid", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      const { from } = w.mark(reviewId).source as { from: string };
      w.setFindings(doc(from, from, []));
      await w.driveReview(reviewId);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "findings-invalid" });
      expect(w.state()?.failureStreak).toBe(1);
    } finally { await w.h.dispose(); }
  });

  it("an exhausted run whose snapshot shows no tokens left is errored: budget; exhausted alone is run-failed", async () => {
    const zero = await world({ behaviour: "exhausted", budgetSnapshot: { attemptsRemaining: 2, timeRemainingMs: 1000, tokenBudgetRemaining: 0 } }); try {
      const reviewId = await openOne(zero);
      await zero.driveReview(reviewId);
      await zero.service.systemDebugPass();
      expect(settledOf(zero, reviewId)).toMatchObject({ state: "errored", detail: "budget: tokens" });
    } finally { await zero.h.dispose(); }
    const left = await world({ behaviour: "exhausted", budgetSnapshot: { attemptsRemaining: 2, timeRemainingMs: 1000, tokenBudgetRemaining: 5 } }); try {
      const reviewId = await openOne(left);
      await left.driveReview(reviewId);
      await left.service.systemDebugPass();
      expect(settledOf(left, reviewId)).toMatchObject({ state: "errored", detail: "run-failed:exhausted" });
      expect(waitsOnAPerson(left, reviewId)).toEqual([]);
    } finally { await left.h.dispose(); }
  });

  // #760, live run 2026-12-25: a real review spent its grant, its task was left `ready` for a person's top-up, and the review
  // never ended -- it held its target's one review in flight and asked a person for tokens.
  it("a review stopped at its live ceiling with its grant spent is errored: budget, and the next review can start", async () => {
    const w = await world({ behaviour: "exhausted", ceilingAt: 4_000_000 }); try {
      const reviewId = await openOne(w);
      const run = await w.driveReview(reviewId);
      expect(w.t.body(run)).toMatchObject({ state: "settled-recoverable", liveCeilingStop: { observedTokens: 4_000_000 } });
      await w.service.systemDebugPass();
      // mutation: drop the ceilingGrantExhausted line of modelReviewStep -> no end (null), red
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "budget: tokens" });
      expect(w.state()?.last?.state).toBe("errored");
      expect(waitsOnAPerson(w, reviewId)).toEqual([]);
    } finally { await w.h.dispose(); }
  });

  it("a terminal blocked_waiting_human is errored: blocked-waiting-human", async () => {
    const w = await world({ behaviour: "blocked-waiting-human" }); try {
      const reviewId = await openOne(w);
      await w.driveReview(reviewId);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "blocked-waiting-human" });
    } finally { await w.h.dispose(); }
  });

  it("a claim refused for the group's limit is errored: budget", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).confirmed).toContain(reviewId);
      expect((await w.service.autoStart()).started).toContain(reviewId);
      // The review's whole limit is spent (as a booked usage would leave it).
      const group = w.body(reviewId) as { used: { tokens: number }; limit: { tokens: number } };
      w.h.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify({ ...group, used: { ...group.used, tokens: group.limit.tokens } }), reviewId);
      expect(await deliverScheduledStart(w.t.dispatch, reviewId)).toMatchObject({ kind: "blocked", reason: "group-budget-unavailable" });
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "budget: limit" });
    } finally { await w.h.dispose(); }
  });

  it("a paused review waits: its unclaimable task is not a budget end and adds nothing to the streak", async () => {
    // decideFundedAllowance answers task-budget-unavailable for every group it skips (a pause, a recovery blocker,
    // unknown usage); before any run the task's grant is whole, so only the group's own limit is a budget end.
    const w = await world(); try {
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).confirmed).toContain(reviewId);
      expect((await w.service.autoStart()).started).toContain(reviewId);
      const revision = Number(w.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(reviewId)!.revision);
      expect("error" in await w.service.pauseDispatch(w.h.rawCommand("pause-review", revision, "pause-dispatch", { kind: "group", groupId: reviewId }, {}) as never)).toBe(false);
      expect((await w.service.systemDebugPass()).settled).toEqual([]);
      expect(settledOf(w, reviewId)).toBeNull();
      expect(w.state()).toMatchObject({ failureStreak: 0, last: { state: "running", reviewGroupId: reviewId } });
    } finally { await w.h.dispose(); }
  });

  it("a blocked run a person can still recover waits; it is not ended as run-failed", async () => {
    // "refuse": the start is refused before ccloop accepts it -- the run blocks before C, and recovery-retry resumes it.
    const w = await world({ behaviour: "refuse" }); try {
      const reviewId = await openOne(w);
      const runId = await w.driveReview(reviewId);
      expect(w.t.body(runId)).toMatchObject({ state: "blocked" });
      expect(w.t.body(runId).drive.blockedAt).not.toBe("C");
      expect((await w.service.systemDebugPass()).settled).toEqual([]);
      expect(settledOf(w, reviewId)).toBeNull();
      expect(w.state()).toMatchObject({ failureStreak: 0, last: { state: "running" } });
    } finally { await w.h.dispose(); }
  });

  it("a terminal failed run ends the review run-failed:<state> unless its task was re-armed", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      w.setFindings(goodFindings(w, reviewId));
      const runId = await w.driveReview(reviewId);
      const setRun = (state: string) => {
        const run = w.t.body(runId) as Record<string, unknown> & { drive: Record<string, unknown> };
        w.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...run, state, drive: { ...run.drive, outcome: null, failureCause: null, budgetSnapshot: null } }), runId);
      };
      const setTask = (status: string) => w.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.status',?) WHERE group_id=?").run(status, reviewId);
      // Re-armed (a retry-task, or a no-start that re-arms): the next claim continues the review.
      for (const state of ["settled-failed", "failed-before-provider"]) {
        setRun(state); setTask("ready");
        expect((await w.service.systemDebugPass()).settled).toEqual([]);
        expect(settledOf(w, reviewId)).toBeNull();
      }
      // Not re-armed: nothing will ever move it again.
      setTask("blocked");
      expect((await w.service.systemDebugPass()).settled).toContain(reviewId);
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "run-failed:failed-before-provider" });
      expect(w.state()).toMatchObject({ failureStreak: 1, last: { state: "errored", detail: "run-failed:failed-before-provider" } });
    } finally { await w.h.dispose(); }
  });

  it("a succeeded run whose base cannot be read ends errored: range-unavailable (not findings-invalid)", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      w.setFindings(goodFindings(w, reviewId));
      const runId = await w.driveReview(reviewId);
      const run = w.t.body(runId) as Record<string, unknown> & { drive: Record<string, unknown> };
      w.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...run, drive: { ...run.drive, base: null } }), runId);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "range-unavailable" });
    } finally { await w.h.dispose(); }
  });

  it("a not-admitted review whose archive is refused stays live and is retried on a later pass", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).confirmed).toContain(reviewId);
      // Something in motion refuses the archive (archive-run-active).
      w.h.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('busy',?,'debug',1,1,?)").run(reviewId, JSON.stringify({ runId: "busy", taskId: "debug", state: "starting" }));
      w.advance(MODEL_REVIEW_ADMIT_MS);
      expect((await w.service.systemDebugPass()).settled).toEqual([]);
      expect(settledOf(w, reviewId)).toBeNull();
      expect(w.body(reviewId).archived).toBeUndefined();
      w.h.store.db.prepare("DELETE FROM runs WHERE id='busy'").run();
      w.advance(1);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "not-admitted" });
      expect(w.body(reviewId).archived).toMatchObject({ actor: ORCHESTRATION_ACTOR });
    } finally { await w.h.dispose(); }
  });

  it("a review a person archives or stops is errored: archived / stopped", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      const archived = w.service.archiveGroup(w.h.rawCommand("archive-review", Number(w.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(reviewId)!.revision), "archive-group", { kind: "group", groupId: reviewId }, {}) as never);
      expect("error" in archived).toBe(false);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "archived" });
      expect(w.state()?.last).toMatchObject({ state: "errored", detail: "archived" });
    } finally { await w.h.dispose(); }
    const s = await world(); try {
      const reviewId = await openOne(s);
      expect((await s.service.systemDebugPass()).confirmed).toContain(reviewId);
      const stopped = await s.service.handoffStop(s.h.rawCommand("stop-review", Number(s.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(reviewId)!.revision), "handoff-stop", { kind: "group", groupId: reviewId }, {}) as never);
      expect("error" in stopped).toBe(false);
      await s.service.systemDebugPass();
      expect(settledOf(s, reviewId)).toMatchObject({ state: "errored", detail: "stopped" });
    } finally { await s.h.dispose(); }
  });

  it("a review not admitted within 24 h is errored: not-admitted and archived as orca-auto", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).confirmed).toContain(reviewId);
      w.advance(MODEL_REVIEW_ADMIT_MS - 1);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toBeNull();
      w.advance(1);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)).toMatchObject({ state: "errored", detail: "not-admitted" });
      expect(w.body(reviewId).archived).toMatchObject({ actor: ORCHESTRATION_ACTOR });
    } finally { await w.h.dispose(); }
  });

  it("with no confirmed group in the project the review is not opened: errored no-profiles", async () => {
    const w = await world(); try {
      const archived = w.service.archiveGroup(w.h.command("archive-group", {}) as never);
      expect("error" in archived).toBe(false);
      await w.landThree();
      expect((await w.service.checksPass()).opened).toEqual([]);
      expect(w.reviews()).toEqual([]);
      expect(w.state()).toMatchObject({ failureStreak: 1, last: { state: "errored", detail: "no-profiles" } });
    } finally { await w.h.dispose(); }
  });

  it("a findings path the range's own denylist forbids is not opened: errored findings-path-denied (Rule 16)", async () => {
    const w = await world(); try {
      // g3's contract denies .orca-review/**.
      const path = join(w.h.root, "contract-a.json");
      const contract = JSON.parse(readFileSync(path, "utf8"));
      await w.land("old", { "old.txt": "old\n" }); await w.service.checksPass();
      await w.land("g1", { "shared.txt": "one\n" }); await w.land("g2", { "shared.txt": "two\n" });
      await writeFile(path, JSON.stringify({ ...contract, safetyPolicy: { ...contract.safetyPolicy, denylistPaths: [".orca-review/**"] } }));
      await w.land("g3", { "c.txt": "c\n" });
      expect((await w.service.checksPass()).opened).toEqual([]);
      expect(w.state()?.last).toMatchObject({ state: "errored", detail: "findings-path-denied" });
    } finally { await w.h.dispose(); }
  });

  it("a major finding whose involved groups hold no checks is flagged red with no fix group: no-checks", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      // g1 and g2's plans cannot be read any more: their required checks are unknown (empty).
      for (const groupId of ["g1", "g2"]) w.h.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify({ ...w.body(groupId), planHash: "0".repeat(64) }), groupId);
      w.setFindings(goodFindings(w, reviewId));
      await w.driveReview(reviewId);
      await w.service.systemDebugPass();
      expect(settledOf(w, reviewId)?.state).toBe("completed");
      expect(w.findingGroups()).toEqual([]);
      expect(readFlaggedDecision(w.h.store, `model-review:${reviewId}:drift-major`)).toMatchObject({ severity: "major", state: "flagged" });
      const record = JSON.parse(readCanonicalRecord(w.h.store, w.state()!.last!.recordHash!)) as { routed: Array<{ findingId: string; detail: string | null }> };
      expect(record.routed).toContainEqual({ findingId: "drift-major", severity: "major", debugGroupId: null, detail: "no-checks: fix not opened" });
    } finally { await w.h.dispose(); }
  });

  it("after an errored review the next trigger on the same range opens a new group; the errored one is kept as it was", async () => {
    const w = await world(); try {
      const first = await openOne(w);
      w.service.archiveGroup(w.h.rawCommand("archive-review", Number(w.h.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(first)!.revision), "archive-group", { kind: "group", groupId: first }, {}) as never);
      await w.service.systemDebugPass();
      const before = JSON.stringify(w.body(first));
      // The interval (7 days) keeps the same range from being retried at once.
      expect((await w.service.checksPass()).opened).toEqual([]);
      w.advance(7 * DAY);
      const again = await w.service.checksPass();
      expect(again.opened).toHaveLength(1);
      expect(again.opened[0]).not.toBe(first);
      expect(w.mark(again.opened[0]!).source).toMatchObject({ from: w.mark(first).source.kind === "model-review" ? (w.mark(first).source as { from: string }).from : "", runSeq: 2 });
      expect(JSON.stringify(w.body(first))).toBe(before);
    } finally { await w.h.dispose(); }
  });

  it("a range longer than maxGroupsPerReview is cut oldest first; the watermark moves to the last included group", async () => {
    const w = await world(); try {
      writeRepositorySettingsBody(w.h.store, "repo", { ...(readRepositorySettingsBody(w.h.store, "repo") ?? { workspaceMode: "worktree", revision: 1 }), checks: { modelReview: { maxGroupsPerReview: 2 } } } as never);
      const { g2 } = await w.landThree();
      const opened = await w.service.checksPass();
      const reviewId = opened.opened[0]!;
      expect(w.mark(reviewId).source).toMatchObject({ to: g2 });
      expect(w.mark(reviewId).review!.groups).toEqual(["g1", "g2"]);
      const { from, to } = w.mark(reviewId).source as { from: string; to: string };
      w.setFindings(doc(from, to, []));
      await w.driveReview(reviewId);
      await w.service.systemDebugPass();
      expect(w.state()).toMatchObject({ watermark: g2, last: { state: "completed", groups: ["g1", "g2"] } });
    } finally { await w.h.dispose(); }
  });

  it("is admitted after person-confirmed groups (lowest admission priority)", async () => {
    const w = await world(); try {
      const reviewId = await openOne(w);
      expect((await w.service.systemDebugPass()).confirmed).toContain(reviewId);
      // One slot: the person's group goes before the review, whatever the confirm order.
      w.h.importDeferred("p");
      w.h.store.db.prepare("UPDATE groups SET body=? WHERE id='p'").run(JSON.stringify({ ...w.body("p"), status: "ready" }));
      // Confirmed after the review: by confirm time alone the review would go first.
      w.advance(60_000);
      w.h.store.transaction(() => recordConfirmed(w.h.store, "p", "run", 1));
      const order: string[] = [];
      w.h.store.db.prepare("INSERT INTO orchestration_settings(singleton,revision,body) VALUES (1,1,?) ON CONFLICT(singleton) DO UPDATE SET body=excluded.body").run(JSON.stringify({ maxRunningGroups: 64 }));
      await autoStartPass({ store: w.h.store, now: () => w.now(), start: async (command) => { order.push(command.target.groupId); return {}; } });
      expect(order.indexOf("p")).toBeGreaterThanOrEqual(0);
      expect(order.indexOf("p")).toBeLessThan(order.indexOf(reviewId));
      expect(order.at(-1)).toBe(reviewId);
    } finally { await w.h.dispose(); }
  });
});
