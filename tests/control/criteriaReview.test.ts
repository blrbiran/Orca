import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { criteriaReviewEnabled } from "../../src/control/criteriaReview.js";
import { markGroupsDone } from "../../src/control/groupDone.js";
import { groupNeedsYou } from "../../src/panel/controlOverview.js";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import type { StartEnvelope } from "../../src/control/executionPort.js";
import { readCommittedCheckpoint } from "../../src/control/checkpoints.js";
import { convergeDerivedCriteriaReviewGroups } from "../../src/control/criteriaReviewLifecycle.js";
import { criteriaReviewLines } from "../../src/commands/domains/verbs.js";
import { jointFunding } from "../../src/control/fundedAllowance.js";
import { planCeilingRaises } from "../../src/control/liveCeilingRaise.js";
import { flagDecision, listFlaggedDecisions, readFlaggedDecision } from "../../src/control/flaggedDecisions.js";
import { readArchivedPlan, readBudgetProposal } from "../../src/control/queries.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import { orchestrationRevision, readOrchestrationSettings } from "../../src/control/orchestration.js";
import { readSystemDebugMark, systemDebugGroupId } from "../../src/control/systemDebug.js";
import { readRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readWebGroup, WebControlService } from "../../src/control/webService.js";
import { driverHarness, git, type HarnessOptions } from "./fixtures/driverHarness.js";

/**
 * Protect-acceptance-criteria spec 2026-10-21 §5 as built (§9): a red test-change flag is judged by Orca's own debug group
 * (source criteria-review) before a person sees it. An empty attempt clears the flag as justified; a landed fix is folded
 * into the flagged group's branch and clears it as restored; a failed judge leaves it red. The reviewer can be switched
 * off per repository and globally (on by default); a flag on a judge's own landing is never judged again (§7a.5).
 * Driven through the driver's synthetic ccloop over a real repository; every assertion reads the store or git.
 */
const TEST = "import { expect, it } from 'vitest';\nit('adds', () => {\n  expect(1 + 1).toBe(2);\n  expect(2 + 2).toBe(4);\n});\n";
const WEAKENED = TEST.replace("  expect(2 + 2).toBe(4);\n", "");

type Store = Awaited<ReturnType<typeof driverHarness>>["h"]["store"];

function freezeHistory(store: Store, groupId: string): void {
  store.db.prepare("UPDATE groups SET body=json_set(body,'$.costReference',json(?)) WHERE id=?")
    .run(JSON.stringify({ tokens: 1_000_000, activeMs: null, n: 5 }), groupId);
}

/** The synthetic provider reports only the work it can perform under the envelope it received. */
function boundedWorker(needed: (id: string) => number): HarnessOptions {
  const ceilings = new Map<string, StartEnvelope["liveCeiling"]>();
  const bound = (id: string) => ceilings.get(id)?.tokens ?? Infinity;
  return {
    behaviour: (id) => needed(id) >= bound(id) ? "exhausted" : "succeed",
    workTokens: (id) => Math.min(needed(id), bound(id)),
    stopReason: (id) => needed(id) >= bound(id) ? "live token ceiling reached" : null,
    liveCeilingStop: (id, { liveCeiling }) => liveCeiling !== undefined && needed(id) >= liveCeiling.tokens
      ? { revision: liveCeiling.revision, tokens: liveCeiling.tokens, cause: liveCeiling.cause, observedTokens: liveCeiling.tokens, phase: "execute", at: "boundary" } : undefined,
    wrapPort: (port) => ({ ...port, accept: (envelope) => {
      ceilings.set(envelope.claim.workItemId, envelope.liveCeiling);
      return port.accept(envelope);
    } }),
  };
}

async function reviewWorld(judge: "justified" | "restored" | "fails", { sourceTokens = 99_000, ...options }: HarnessOptions & { sourceTokens?: number | null } = {}) {
  const t = await driverHarness([{ taskId: "a", targetPaths: ["tests/**", "a"], tokenBudget: sourceTokens }], {
    files: (id): Record<string, string> => id === "a" ? { "tests/add.test.ts": WEAKENED } : judge === "restored" ? { "tests/add.test.ts": TEST } : {},
    behaviour: (id) => id === "debug" && judge === "fails" ? "failed" : "succeed",
    ...options,
  });
  const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
  const raised = t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, attempts: limit.attempts + 10, sessions: limit.sessions + 10 } }));
  if ("error" in raised) throw new Error(`set-limit refused: ${JSON.stringify(raised.error)}`);
  await mkdir(join(t.repo, "tests"), { recursive: true });
  await writeFile(join(t.repo, "tests", "add.test.ts"), TEST);
  git(t.repo, "add", "tests/add.test.ts"); git(t.repo, "commit", "-qm", "tests");
  const service = new WebControlService({ ...t.h.deps, knownRepository: (repoId: string) => repoId === "repo", resolveRepository: () => t.repo });
  const driver = t.driver();
  const runId = await t.claim();
  await t.until(driver, () => t.body(runId).drive?.landedCommit != null || t.body(runId).state === "blocked", 120);
  const judgeId = systemDebugGroupId({ kind: "criteria-review", groupId: "g", taskId: "a", runId });
  const body = (groupId: string) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId)!.body)) as Record<string, unknown>;
  /** Start the judge as the pump would (start-on-confirm), and deliver its wake. */
  const claimJudge = async (): Promise<string> => {
    expect((await service.autoStart()).started).toContain(judgeId);
    const delivered = await deliverScheduledStart(t.dispatch, judgeId);
    if (delivered.kind !== "claimed") throw new Error(`judge claim refused: ${JSON.stringify(delivered)}`);
    return delivered.runId;
  };
  const driveJudge = async (): Promise<string> => {
    const runId = await claimJudge();
    await t.until(driver, () => ["settled", "settled-recoverable", "blocked"].includes(t.body(runId).state), 120);
    return runId;
  };
  return { t, service, runId, judgeId, claimJudge, driveJudge, body, decisionId: `${runId}/orca-criteria` };
}

describe("the automatic reviewer of a flagged test change (spec §5)", { timeout: 180_000 }, () => {
  it("does not let a manual confirmation replace a pending judge's inherited policy", async () => {
    const w = await reviewWorld("justified"); const { t } = w; try {
      const authority = new WebControlService(w.service.deps);
      vi.spyOn(w.service, "confirm").mockImplementation(async (command) => {
        // Removing the criteria-review ownership check lets this valid, ordinary command freeze a different policy.
        const manual = await authority.confirm({ ...command, commandId: "manual-confirm-judge", actorId: "human",
          payload: { ...command.payload, budgetMode: command.payload.budgetMode === "strict" ? "soft" : "strict" } });
        expect(manual).toMatchObject({ error: { code: "group-state-invalid", message: "group-state-invalid:system-debug-owned" } });
        expect(readBudgetProposal(t.h.store, w.judgeId).state).toBe("editable");
        return authority.confirm(command);
      });
      expect((await w.service.systemDebugPass()).confirmed).toContain(w.judgeId);
      expect(readBudgetProposal(t.h.store, w.judgeId).budgetMode).toBe(readBudgetProposal(t.h.store, "g").budgetMode);
    } finally { await t.h.dispose(); }
  });

  it("opens a judge stacked on the group as orca-auto; an empty attempt clears the flag as justified", async () => {
    const w = await reviewWorld("justified"); const { t } = w; try {
      expect(readFlaggedDecision(t.h.store, w.decisionId)?.state).toBe("flagged");
      const first = await w.service.systemDebugPass();
      expect(first.opened).toEqual([w.judgeId]);
      expect(first.confirmed).toEqual([w.judgeId]);
      expect(readSystemDebugMark(w.body(w.judgeId))).toEqual({ source: { kind: "criteria-review", groupId: "g", taskId: "a", runId: w.runId }, stackOn: "g", inputHash: expect.stringMatching(/^[a-f0-9]{64}$/), settled: null });
      const goal = (JSON.parse(readArchivedPlan(t.h.store, w.judgeId).plan.tasks[0]!.originalContractCanonicalJson) as { objective: { goal: string } }).objective.goal;
      expect(goal).toContain("fewer-assertions:tests/add.test.ts:2->1");
      expect(goal).toContain("If it did, change nothing.");
      expect(readBudgetProposal(t.h.store, w.judgeId).state).toBe("confirmed");
      // One judge per flagged run.
      expect((await w.service.systemDebugPass()).opened).toEqual([]);

      const gHead = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const judgeRun = await w.driveJudge();
      const settle = await w.service.systemDebugPass();
      expect(settle.settled).toEqual([w.judgeId]);
      expect(readSystemDebugMark(w.body(w.judgeId))?.settled?.state).toBe("justified");
      expect(readGroupSummary(t.h.store, "g").criteriaReviews).toEqual([{ taskId: "a", debugGroupId: w.judgeId, state: "justified", reason: null }]);
      // #179: the judge's verdict is a success, so its group reads done instead of a D14-blocked `done 0/1`.
      expect(readGroupSummary(t.h.store, w.judgeId).completion).toEqual({ done: 1, total: 1 });
      expect(readGroupSummary(t.h.store, w.judgeId).counts).toEqual({ idle: 0, running: 0, waiting: 0, blocked: 0, done: 1 });
      expect(readFlaggedDecision(t.h.store, w.decisionId)).toEqual(expect.objectContaining({ state: "ratified", ratifiedBy: "orca-auto" }));
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(gHead);

      // §7a.5: a flag on the judge's own landing goes to the person -- no judge of a judge.
      t.h.store.transaction(() => flagDecision(t.h.store, { decisionId: `${judgeRun}/orca-criteria`, groupId: w.judgeId, runId: judgeRun, source: "test-change", reason: "x", evidence: [], by: "orca-auto", at: new Date().toISOString() }));
      expect((await w.service.systemDebugPass()).opened).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it.each([null, 99_000])("charges a judge for 521k under its 1M budget with source contract tokens %s", async (sourceTokens) => {
    const w = await reviewWorld("justified", { tokenPolicy: "optional-v1", sourceTokens, ...boundedWorker((id) => id === "debug" ? 521_000 : 10) });
    const { t } = w; try {
      expect((await w.service.systemDebugPass()).confirmed).toEqual([w.judgeId]);
      freezeHistory(t.h.store, w.judgeId);
      const judgeRun = await w.driveJudge();
      expect(t.body(judgeRun).liveCeiling).toMatchObject({ cause: "group", tokens: 1_000_000 });
      expect(readWebGroup(t.h.store, w.judgeId).ledger.used.tokens).toBe(521_000);
      expect((await w.service.systemDebugPass()).settled).toEqual([w.judgeId]);
      expect(readGroupSummary(t.h.store, w.judgeId).systemDebug?.criteriaReviewBudget).toBe(1_000_000);
      expect(readGroupSummary(t.h.store, w.judgeId).card).not.toHaveProperty("expectation");
      expect(readControlGroup(t.h.store, "epoch", w.judgeId).workItems[0]).not.toHaveProperty("expected");
      expect(readFlaggedDecision(t.h.store, w.decisionId)?.state).toBe("ratified");
    } finally { await t.h.dispose(); }
  });

  it("an ordinary task still pauses at 500k with the same history and group limit", async () => {
    const t = await driverHarness([{ taskId: "a" }], { tokenPolicy: "optional-v1", ...boundedWorker(() => 521_000),
      beforeConfirm: (h) => {
        const result = new WebControlService(h.deps).editProposal(h.command("proposal-edit", {
          baseProposalVersion: readBudgetProposal(h.store, "g").proposalVersion,
          operations: [{ target: { scope: "goal-review", dimension: "tokens" }, value: 0, provenance: "human" }],
        }));
        expect(result).not.toHaveProperty("error");
      },
    });
    try {
      const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
      expect(t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: 1_000_000 } }))).not.toHaveProperty("error");
      freezeHistory(t.h.store, "g");
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "settled-recoverable", 120);
      expect(t.body(runId).liveCeilingStop).toMatchObject({ cause: "pause-line", observedTokens: 500_000 });
      expect(readWebGroup(t.h.store, "g").ledger.used.tokens).toBe(500_000);
      expect(readControlGroup(t.h.store, "epoch", "g").workItems[0]?.budgetState?.usagePause).not.toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("freezes a smaller confirmed hard task cap when opening the judge", async () => {
    const w = await reviewWorld("justified", { tokenPolicy: "optional-v1", beforeConfirm: (h) => {
      const result = new WebControlService(h.deps).editProposal(h.command("proposal-edit", {
        baseProposalVersion: readBudgetProposal(h.store, "g").proposalVersion,
        operations: [{ target: { scope: "task", taskId: "a", allocation: "work", dimension: "tokens" }, value: 99_000, provenance: "human", hard: true }],
      }));
      expect(result).not.toHaveProperty("error");
    } });
    try {
      expect((await w.service.systemDebugPass()).confirmed).toEqual([w.judgeId]);
      const { store } = w.t.h;
      const groupLimit = readBudgetProposal(store, w.judgeId).groupLimit;
      expect(groupLimit.tokens).toBe(99_000);
      const judgeRun = await w.claimJudge();
      expect(w.t.body(judgeRun).liveCeiling.tokens).toBe(99_000);
      const revision = Number(store.db.prepare("SELECT revision FROM groups WHERE id=?").get(w.judgeId)!.revision);
      expect(w.service.setLimit(w.t.h.rawCommand("raise-judge-group", revision, "set-limit", { kind: "group", groupId: w.judgeId },
        { limit: { ...groupLimit, tokens: 1_000_000 } }) as never)).not.toHaveProperty("error");
      expect(planCeilingRaises(store, w.judgeId, store.now())).toEqual([]);
    } finally { await w.t.h.dispose(); }
  });

  it.each([{ hard: false, setting: 1_000_000, limit: 1_000_000, work: 700_000 }, { hard: true, setting: 1_000_000, limit: 399_000, work: 99_000 }, { hard: false, setting: 250_000, limit: 250_000, work: null }])(
    "keeps the approved model-assisted handoff within the judge budget (hard cap: $hard, setting: $setting)", async ({ hard, setting, limit, work }) => {
    const w = await reviewWorld("justified", { tokenPolicy: "optional-v1",
      profile: (snapshot) => { snapshot.profile.capabilities.handoffExecution = "model-assisted-v1"; },
      beforeConfirm: (h) => {
        const result = new WebControlService(h.deps).editProposal(h.command("proposal-edit", {
          baseProposalVersion: readBudgetProposal(h.store, "g").proposalVersion,
          operations: [
            ...(["attempts", "sessions"] as const).map((dimension) => ({
              target: { scope: "task" as const, taskId: "a", allocation: "handoff" as const, dimension }, value: 1, provenance: "human" as const,
            })),
            ...(hard ? [{ target: { scope: "task" as const, taskId: "a", allocation: "work" as const, dimension: "tokens" as const }, value: 99_000, provenance: "human" as const, hard: true }] : []),
          ],
        }));
        expect(result).not.toHaveProperty("error");
      },
    });
    try {
      expect(w.service.setOrchestrationSettings(w.t.h.rawCommand("judge-limit", orchestrationRevision(w.t.h.store), "set-orchestration-settings",
        { kind: "orchestration" }, { maxRunningGroups: 3, criteriaReviewTokens: setting }) as never)).not.toHaveProperty("error");
      const pass = await w.service.systemDebugPass();
      const proposal = readBudgetProposal(w.t.h.store, w.judgeId);
      expect(proposal.groupLimit.tokens).toBe(limit);
      if (work === null) {
        expect(pass.confirmed).toEqual([]);
        expect(proposal.state).toBe("editable");
        expect(readSystemDebugMark(w.body(w.judgeId))?.settled).toMatchObject({ state: "unfinished", detail: "budget-insufficient-for-handoff" });
        expect((await w.service.autoStart()).started).not.toContain(w.judgeId);
        expect(readFlaggedDecision(w.t.h.store, w.decisionId)?.state).toBe("flagged");
        return;
      }
      expect(pass.confirmed).toEqual([w.judgeId]);
      expect(proposal.profiles?.handoff).toEqual(readBudgetProposal(w.t.h.store, "g").profiles?.handoff);
      const judgeRun = await w.driveJudge();
      expect(w.t.body(judgeRun).grant.handoff).toEqual({ tokens: 300_000, activeMs: 1_800_000, attempts: 1, sessions: 1 });
      expect(w.t.body(judgeRun).liveCeiling).toMatchObject({ tokens: work, cause: "group" });
    } finally { await w.t.h.dispose(); }
  });

  it.each([false, true])("records budget exhaustion and retains the flag and checkpoint (parent archived before settlement: %s)", async (archiveFirst) => {
    const needed = 1_100_000;
    const worker = boundedWorker((id) => id === "debug" ? needed : 10);
    // A ccloop plan boundary can report ordinary budget exhaustion before checking the live ceiling
    // when the runtime contract still carries a separate finite token budget.
    let contractCap: number | null = null;
    const w = await reviewWorld("justified", { tokenPolicy: "optional-v1", sourceTokens: null, ...worker,
      wrapPort: (port) => { const wrapped = worker.wrapPort!(port); return { ...wrapped, accept: (envelope) => {
        if (envelope.claim.workItemId === "debug" && envelope.work.kind === "loop") {
          contractCap = (envelope.work.contract as { executionPolicy: { tokenBudget: number | null } }).executionPolicy.tokenBudget;
        }
        return wrapped.accept(envelope);
      } }; },
      workTokens: (id) => id === "debug" && contractCap !== null ? needed : worker.workTokens!(id),
      liveCeilingStop: (id, envelope) => id === "debug" && contractCap !== null ? undefined : worker.liveCeilingStop!(id, envelope),
    });
    const { t } = w; try {
      expect((await w.service.systemDebugPass()).confirmed).toEqual([w.judgeId]);
      const parentTip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const runId = await w.driveJudge();
      expect(t.body(runId).liveCeilingStop).toMatchObject({ cause: "group", observedTokens: 1_000_000 });
      expect(readWebGroup(t.h.store, w.judgeId).ledger.used.tokens).toBe(1_000_000);
      expect((await readCommittedCheckpoint(t.h.store, runId)).checkpointId).toBe(`ceiling-${runId}`);
      const archive = () => {
        t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id='g'")
          .run(JSON.stringify({ at: t.h.store.now(), actor: "human" }));
        return convergeDerivedCriteriaReviewGroups(t.h.store, "g", { actor: "human" });
      };
      if (archiveFirst) expect(archive().archived).not.toContain(w.judgeId);
      expect((await w.service.systemDebugPass()).settled).toEqual([w.judgeId]);
      expect(readSystemDebugMark(w.body(w.judgeId))?.settled).toMatchObject({ state: "unfinished", detail: "budget-exhausted" });
      const reviews = readGroupSummary(t.h.store, "g").criteriaReviews;
      expect(reviews).toEqual([{ taskId: "a", debugGroupId: w.judgeId, state: "unfinished", reason: "budget-exhausted" }]);
      const lines = criteriaReviewLines(reviews).join("\n");
      expect(lines).toContain("unfinished (budget-exhausted)");
      expect(lines).not.toMatch(/set-limit|decide-usage/);
      expect(readControlGroup(t.h.store, "epoch", w.judgeId).workItems[0]?.budgetState?.next).toBeUndefined();
      t.h.store.transaction(() => markGroupsDone(t.h.store));
      const summary = readGroupSummary(t.h.store, w.judgeId);
      // Re-deriving "blocked" from the stopped judge's own task would turn this into an impossible action.
      expect.soft(summary.state).toBe("done");
      expect.soft(summary.completion).toEqual({ done: 0, total: 1 });
      expect.soft(summary.card?.firstFailure).toBeNull();
      expect.soft(groupNeedsYou(t.h.store, w.judgeId)).toBe(false);
      const activities = t.h.store.db.prepare("SELECT body FROM activity WHERE group_id=? AND kind='group-done'").all(w.judgeId);
      expect.soft(activities.map(row => JSON.parse(String(row.body)))).toEqual([{ from: "running", cause: "system-settled" }]);
      if (!archiveFirst) {
        const stored = t.h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId)!;
        const run = JSON.parse(String(stored.body));
        t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...run, state: "blocked", drive: { ...run.drive, blockedAt: "C", blockedReason: "checkpoint-id-conflict", outcome: "exhausted" } }), runId);
        expect.soft(readGroupSummary(t.h.store, w.judgeId).card?.firstFailure).toMatchObject({ cause: "checkpoint-id-conflict", next: `orca recovery retry --run ${runId}` });
        expect.soft(groupNeedsYou(t.h.store, w.judgeId)).toBe(true);
        t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(String(stored.body), runId);
      }
      expect(await w.service.systemDebugPass()).toMatchObject({ opened: [], settled: [] });
      archive();
      expect(readFlaggedDecision(t.h.store, w.decisionId)?.state).toBe("flagged");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(parentTip);
      expect(jointFunding(t.h.store, t.h.store.now(), { includeParked: true }).of(w.judgeId).funded.size).toBe(0);
    } finally { await t.h.dispose(); }
  });

  it("a judge that restores the criteria is folded into the group's branch and clears the flag as restored", async () => {
    const w = await reviewWorld("restored"); const { t } = w; try {
      await w.service.systemDebugPass();
      await w.driveJudge();
      expect((await w.service.systemDebugPass()).settled).toEqual([w.judgeId]);
      expect(readSystemDebugMark(w.body(w.judgeId))?.settled?.state).toBe("restored");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(git(t.repo, "rev-parse", `refs/heads/orca/${w.judgeId}`));
      expect(git(t.repo, "show", "refs/heads/orca/g:tests/add.test.ts") + "\n").toBe(TEST);
      expect(readFlaggedDecision(t.h.store, w.decisionId)).toEqual(expect.objectContaining({ state: "ratified", ratifiedBy: "orca-auto" }));
    } finally { await t.h.dispose(); }
  });

  it.each(["parent-archived", "source-run-moved"])("does not fold or ratify a restored verdict after %s", async (change) => {
    const w = await reviewWorld("restored"); const { t } = w; try {
      expect((await w.service.systemDebugPass()).confirmed).toEqual([w.judgeId]);
      const parentTip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      await w.driveJudge();
      expect(git(t.repo, "rev-parse", `refs/heads/orca/${w.judgeId}`)).not.toBe(parentTip);
      if (change === "parent-archived") {
        t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.archived',json(?)) WHERE id='g'")
          .run(JSON.stringify({ at: t.h.store.now(), actor: "human" }));
      } else {
        t.h.store.db.prepare("UPDATE work_items SET body=json_set(body,'$.currentRunId','newer-run') WHERE group_id='g' AND id='a'").run();
      }
      expect((await w.service.systemDebugPass()).settled).toEqual([w.judgeId]);
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(parentTip);
      expect(readFlaggedDecision(t.h.store, w.decisionId)?.state).toBe("flagged");
      expect(readSystemDebugMark(w.body(w.judgeId))?.settled?.state).toBe("superseded");
    } finally { await t.h.dispose(); }
  });

  it("a failed judge leaves the flag red for the person", async () => {
    const w = await reviewWorld("fails"); const { t } = w; try {
      await w.service.systemDebugPass();
      await w.driveJudge();
      expect((await w.service.systemDebugPass()).settled).toEqual([w.judgeId]);
      expect(readSystemDebugMark(w.body(w.judgeId))?.settled?.state).toBe("debug-failed");
      expect(readFlaggedDecision(t.h.store, w.decisionId)?.state).toBe("flagged");
      expect(readGroupSummary(t.h.store, "g").criteriaReviews).toEqual([{ taskId: "a", debugGroupId: w.judgeId, state: "failed", reason: null }]);
      // A failed judge is no verdict: its completion stays the blocked task's.
      expect(readGroupSummary(t.h.store, w.judgeId).completion).toEqual({ done: 0, total: 1 });
    } finally { await t.h.dispose(); }
  });

  it("starts from the target when the flagged group delivers locally (its change is there already)", async () => {
    const w = await reviewWorld("justified"); const { t } = w; try {
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...w.body("g"), integration: newGroupIntegration({ delivery: "local", trigger: "task", method: "merge", target: "main" }) }));
      expect((await w.service.systemDebugPass()).opened).toEqual([w.judgeId]);
      expect(readSystemDebugMark(w.body(w.judgeId))?.stackOn).toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("is on by default and can be switched off per repository and globally; a repository's own setting wins", async () => {
    const w = await reviewWorld("justified"); const { t } = w; try {
      const repoRevision = () => readRepositorySettingsBody(t.h.store, "repo")?.revision ?? 0;
      expect(criteriaReviewEnabled(t.h.store, "repo")).toBe(true);
      const off = w.service.setCriteriaReview(t.h.rawCommand("review-off", repoRevision(), "set-criteria-review", { kind: "repository", repoId: "repo" }, { enabled: false }) as never);
      expect("error" in off).toBe(false);
      expect((await w.service.systemDebugPass()).opened).toEqual([]);
      expect(listFlaggedDecisions(t.h.store, "g")[0]?.state).toBe("flagged");

      const global = w.service.setOrchestrationSettings(t.h.rawCommand("review-global-off", orchestrationRevision(t.h.store), "set-orchestration-settings", { kind: "orchestration" }, { maxRunningGroups: 3, criteriaReview: false }) as never);
      expect("error" in global).toBe(false);
      const on = w.service.setCriteriaReview(t.h.rawCommand("review-on", repoRevision(), "set-criteria-review", { kind: "repository", repoId: "repo" }, { enabled: true }) as never);
      expect("error" in on).toBe(false);
      expect(criteriaReviewEnabled(t.h.store, "repo")).toBe(true);
      expect((await w.service.systemDebugPass()).opened).toEqual([w.judgeId]);
      // Setting only the cap keeps the stored default.
      const cap = w.service.setOrchestrationSettings(t.h.rawCommand("cap-only", orchestrationRevision(t.h.store), "set-orchestration-settings", { kind: "orchestration" }, { maxRunningGroups: 4 }) as never);
      expect("error" in cap).toBe(false);
      expect(readOrchestrationSettings(t.h.store)).toEqual({ maxRunningGroups: 4, criteriaReview: false });
    } finally { await t.h.dispose(); }
  });

  it("the global default alone switches it off for a repository without its own setting", async () => {
    const w = await reviewWorld("justified"); const { t } = w; try {
      const global = w.service.setOrchestrationSettings(t.h.rawCommand("review-global-off", orchestrationRevision(t.h.store), "set-orchestration-settings", { kind: "orchestration" }, { maxRunningGroups: 3, criteriaReview: false }) as never);
      expect("error" in global).toBe(false);
      expect((await w.service.systemDebugPass()).opened).toEqual([]);
      expect(readFlaggedDecision(t.h.store, w.decisionId)?.state).toBe("flagged");
    } finally { await t.h.dispose(); }
  });
});
