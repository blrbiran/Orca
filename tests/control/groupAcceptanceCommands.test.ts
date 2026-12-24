/**
 * Tester follow-up E §5 (#241): the two ways out of a failed group acceptance besides a moved tip. `recheck-acceptance`
 * (any principal) removes the failed record, so the next driver round checks the same tip again; `waive-acceptance` (a
 * person) records who accepted the failed tip and why, with a `group-acceptance` activity row, and the group may then be
 * done. Both refuse a record that has not failed. The record is written straight onto the group body (as the pass writes
 * it); groupAcceptance.test.ts drives the pass itself.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { acceptanceAnswers, deliveredAcceptanceAnswers } from "../../src/control/groupProblemAnswers.js";
import { acceptanceSatisfied } from "../../src/control/groupAcceptanceRecord.js";
import { flagDecision, readFlaggedDecision } from "../../src/control/flaggedDecisions.js";
import { closeTestChangeFlags, settleTestChanges } from "../../src/control/testChangeApproval.js";
import { writeRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import { readGroupSummary } from "../../src/panel/controlViews.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const TIP = "c".repeat(40);
const FAILED = { tip: TIP, result: "failed", commands: [{ command: "npm test", exit: "1", ms: 12 }], tail: "1 failed", at: 1 };

const body = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as Record<string, unknown>;
function setAcceptance(t: Harness, acceptance: unknown): void {
  t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...body(t), acceptance }));
}
const rows = (t: Harness) => readGroupActivity(t.h.store, "g", 200).filter((entry) => entry.kind === "group-acceptance");
const asOwner = <T>(commandId: string, action: () => T): T => withCommandContext(commandId, { client: "web", principal: "user:owner" }, action);

it("a measured suite-count shortfall offers a recheck but no waiver", () => {
  expect(acceptanceAnswers("g", true)).toEqual(["orca group recheck g"]);
  expect(deliveredAcceptanceAnswers("g", true)).toEqual(["orca group recheck g"]);
});

/** The person answers in these cases: with the switch off no round of Orca's reads the test changes (testChangeReading.test.ts has those). */
const nobodyReads = (t: Harness) => t.h.store.transaction(() => writeRepositorySettingsBody(t.h.store, "repo", { workspaceMode: "worktree", revision: 1, criteriaReview: false }));

async function pendingTestChange() {
  const before = "it('works', () => { expect(1).toBe(1); });\n";
  const after = `${before}// changed in the accepted run\n`;
  const t = await driverHarness([{ taskId: "a", targetPaths: ["tests/**", "a"] }], {
    requiredChecks: ["true"], files: () => ({ a: "a\n", "tests/existing.test.ts": after }),
  });
  mkdirSync(join(t.repo, "tests"), { recursive: true });
  writeFileSync(join(t.repo, "tests", "existing.test.ts"), before);
  git(t.repo, "add", "tests/existing.test.ts"); git(t.repo, "commit", "-qm", "test baseline");
  nobodyReads(t);
  await t.claim();
  const driver = t.driver();
  await t.until(driver, () => (body(t).acceptance as { result?: string } | undefined)?.result === "test-change-pending", 120);
  return { t, driver };
}

describe("recheck and waive a failed group acceptance (tester follow-up E §5)", () => {
  it("a person disposition records the checked tip and paths digest while leaving the underlying result intact", async () => {
    const { t, driver } = await pendingTestChange(); try {
      const pending = body(t).acceptance as { tip: string; testChanges: { digest: string } };
      const command = t.h.command("accept-test-changes", { note: "reviewed the changed test", tip: pending.tip, digest: pending.testChanges.digest });
      const answer = await asOwner(command.commandId, () => t.service.acceptTestChanges(command));
      expect(answer).toMatchObject({ result: { kind: "test-changes-accepted", groupId: "g" } });
      expect(body(t).acceptance).toMatchObject({ result: "not-needed", testChanges: {
        paths: ["tests/existing.test.ts"], disposition: { by: "user:owner", note: "reviewed the changed test" },
      } });
      expect(acceptanceSatisfied(t.h.store, "g", body(t))).toBe(true);
      await t.until(driver, () => body(t).status === "done", 120);
    } finally { await t.h.dispose(); }
  });

  it("an agent cannot disposition test changes, and a command waiver cannot clear the test-change gate", async () => {
    const { t } = await pendingTestChange(); try {
      const acceptance = body(t).acceptance;
      const pending = body(t).acceptance as { tip: string; testChanges: { digest: string } };
      const command = t.h.command("accept-test-changes", { note: "agent attempt", tip: pending.tip, digest: pending.testChanges.digest });
      const agent = await withCommandContext(command.commandId, { client: "cli:claude", principal: "agent:cli:claude" }, () => t.service.acceptTestChanges(command));
      expect(agent).toMatchObject({ error: { code: "group-acceptance-person-required" } });
      const waiver = t.h.command("waive-acceptance", { note: "known flake" });
      expect(asOwner(waiver.commandId, () => t.service.waiveAcceptance(waiver))).toMatchObject({ error: { code: "group-acceptance-not-failed" } });
      expect(body(t).acceptance).toEqual(acceptance);
      expect(acceptanceSatisfied(t.h.store, "g", body(t))).toBe(false);
    } finally { await t.h.dispose(); }
  });

  it("refuses a disposition when the accepted tip has moved", async () => {
    const { t } = await pendingTestChange();
    const moved = join(t.h.root, "moved-acceptance-tip");
    let registered = false;
    try {
      git(t.repo, "worktree", "add", "-q", moved, "orca/g");
      registered = true;
      writeFileSync(join(moved, "moved.txt"), "moved\n");
      git(moved, "add", "moved.txt"); git(moved, "commit", "-qm", "moved tip");
      git(t.repo, "worktree", "remove", moved);
      registered = false;
      const command = t.h.command("accept-test-changes", { note: "stale tip", tip: "a".repeat(40), digest: (body(t).acceptance as { testChanges: { digest: string } }).testChanges.digest });
      const answer = await asOwner(command.commandId, () => t.service.acceptTestChanges(command));
      expect(answer).toMatchObject({ error: { code: "group-acceptance-test-change-stale" } });
      expect((body(t).acceptance as { result: string }).result).toBe("test-change-pending");
    } finally {
      if (registered) try { git(t.repo, "worktree", "remove", moved); } catch { /* cleanup if the test failed before the explicit removal */ }
      await t.h.dispose();
    }
  });

  it("refuses a disposition when the stored path digest is stale", async () => {
    const { t } = await pendingTestChange(); try {
      const stored = body(t).acceptance as Record<string, unknown>;
      const testChanges = stored.testChanges as Record<string, unknown>;
      const readDigest = String(testChanges.digest);
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...body(t), acceptance: { ...stored, testChanges: { ...testChanges, digest: "0".repeat(64) } } }));
      const pending = body(t).acceptance as { tip: string };
      const command = t.h.command("accept-test-changes", { note: "stale review", tip: pending.tip, digest: readDigest });
      const answer = await asOwner(command.commandId, () => t.service.acceptTestChanges(command));
      expect(answer).toMatchObject({ error: { code: "group-acceptance-test-change-stale" } });
      expect((body(t).acceptance as { result: string }).result).toBe("test-change-pending");
    } finally { await t.h.dispose(); }
  });

  it("recheck removes the failed record (the next round checks the tip again) and writes no acceptance row", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      setAcceptance(t, FAILED);
      const answer = t.service.recheckAcceptance(t.h.command("recheck-acceptance", {}));
      expect(answer).toMatchObject({ result: { kind: "acceptance-recheck-requested", groupId: "g", tip: TIP } });
      expect(body(t).acceptance).toBeUndefined();
      expect(rows(t)).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("waive records who and why on the failed tip, writes one activity row, and lets the group's acceptance gate pass", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      setAcceptance(t, FAILED);
      const command = t.h.command("waive-acceptance", { note: "the red test is a known flake" });
      const answer = asOwner(command.commandId, () => t.service.waiveAcceptance(command));
      expect(answer).toMatchObject({ result: { kind: "acceptance-waived", groupId: "g", tip: TIP } });
      const waived = body(t).acceptance as Record<string, unknown>;
      expect(waived).toMatchObject({ ...FAILED, result: "waived", waived: { by: "user:owner", note: "the red test is a known flake" } });
      expect(rows(t).map((row) => row.body)).toEqual([waived]);
    } finally { await t.h.dispose(); }
  });

  describe("an answered record closes the test-change flags it lists (spec 2026-12-23 rule 4)", () => {
    const DIGEST = "d".repeat(64);
    async function flaggedWorld() {
      const t = await driverHarness([{ taskId: "a" }]);
      const runId = await t.claim();
      t.h.store.db.prepare("UPDATE runs SET body=json_set(body,'$.drive',json(?)) WHERE id=?").run(JSON.stringify({ landedCommit: "e".repeat(40) }), runId);
      const flag = (decisionId: string, source = "test-change") => t.h.store.transaction(() => flagDecision(t.h.store, { decisionId, groupId: "g", runId, source, reason: "Checks weakened", evidence: [], by: "orca-auto", at: "2026-12-23T00:00:00.000Z" }));
      flag("listed"); flag("newer"); flag("other", "reconcile");
      const state = (id = "listed") => readFlaggedDecision(t.h.store, id)!;
      const changes = (extra: Record<string, unknown> = {}) => ({ paths: [], weakeningSignals: [], digest: DIGEST, flags: ["listed", "other"], since: {}, ...extra });
      return { t, state, changes };
    }

    it("a person's acceptance ratifies them as that person, and leaves a flag the record does not list", async () => {
      const { t, state, changes } = await flaggedWorld(); try {
        setAcceptance(t, { tip: TIP, result: "test-change-pending", commands: [], at: 1, testChanges: changes({ paths: ["x.test.ts"], pendingResult: "passed" }) });
        const command = t.h.command("accept-test-changes", { note: "intended", tip: TIP, digest: DIGEST });
        expect(await asOwner(command.commandId, () => t.service.acceptTestChanges(command))).toMatchObject({ result: { kind: "test-changes-accepted" } });
        // mutation: drop the call in writeTestChangeDisposition -> flagged
        expect(state()).toMatchObject({ state: "ratified", ratifiedBy: "user:owner", ratifiedVia: "group-acceptance", note: "intended" });
        // mutation: close every open flag instead of the listed ones -> ratified
        expect(state("newer").state).toBe("flagged");
        expect(state("other").state).toBe("flagged");
      } finally { await t.h.dispose(); }
    });

    it("a failed or pending record, or one whose scan failed, closes nothing; the waiver of a failed one does", async () => {
      const { t, state, changes } = await flaggedWorld(); try {
        const close = () => t.h.store.transaction(() => closeTestChangeFlags(t.h.store, "g"));
        setAcceptance(t, { ...FAILED, testChanges: changes() }); close();
        expect(state().state).toBe("flagged"); // mutation: drop the failed check -> ratified
        setAcceptance(t, { tip: TIP, result: "test-change-pending", commands: [], at: 1, testChanges: changes({ paths: ["x.test.ts"], pendingResult: "passed" }) }); close();
        expect(state().state).toBe("flagged"); // mutation: drop the pending check -> ratified
        const waive = () => { const command = t.h.command("waive-acceptance", { note: "known flake" }); return asOwner(command.commandId, () => t.service.waiveAcceptance(command)); };
        setAcceptance(t, { ...FAILED, testChanges: changes({ error: "test-change-scan-failed: x", digest: "" }) });
        expect(waive()).toMatchObject({ result: { kind: "acceptance-waived" } });
        expect(state().state).toBe("flagged"); // mutation: drop the error check -> ratified
        setAcceptance(t, { ...FAILED, testChanges: changes() });
        expect(waive()).toMatchObject({ result: { kind: "acceptance-waived" } });
        expect(state().state).toBe("ratified"); // mutation: drop the call in applyWaiveAcceptance -> flagged
      } finally { await t.h.dispose(); }
    });

    it("a satisfied record with nothing outstanding closes them as orca-auto when it is written", async () => {
      const { t, state, changes } = await flaggedWorld(); try {
        setAcceptance(t, { tip: TIP, result: "passed", commands: [], at: 1, testChanges: changes() });
        t.h.store.transaction(() => settleTestChanges(t.h.store, "g", "acceptance"));
        // mutation: drop the call in settleTestChanges -> flagged
        expect(state()).toMatchObject({ state: "ratified", ratifiedBy: "orca-auto", note: `the accepted tip ${TIP} no longer holds this change` });
      } finally { await t.h.dispose(); }
    });
  });

  it("a person cannot waive a measured suite-count shortfall", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const shortfall = { ...FAILED, evidence: { cwd: null, head: TIP, trackedFiles: 1, testFiles: 1, tests: 79, baselineTests: 552,
        baselineCount: { state: "counted", tests: 552, source: "base-suite" }, shortfall: { tests: 79, baselineTests: 552 } } };
      setAcceptance(t, shortfall);
      const command = t.h.command("waive-acceptance", { note: "accept despite missing tests" });
      expect(asOwner(command.commandId, () => t.service.waiveAcceptance(command))).toMatchObject({ error: { code: "group-acceptance-shortfall-not-waivable" } });
      expect(body(t).acceptance).toEqual(shortfall);
      expect(rows(t)).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it("waive without a person behind the command is refused and leaves the failed record", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      setAcceptance(t, FAILED);
      expect(t.service.waiveAcceptance(t.h.command("waive-acceptance", { note: "n" }))).toMatchObject({ error: { code: "group-acceptance-person-required" } });
      expect(body(t).acceptance).toEqual(FAILED);
      expect(rows(t)).toEqual([]);
    } finally { await t.h.dispose(); }
  });

  it.each([["passed"], ["not-needed"], ["waived"], [null]] as const)("recheck and waive refuse a %s acceptance (group-acceptance-not-failed)", async (result) => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const record = result === null ? undefined : { ...FAILED, result };
      if (record !== undefined) setAcceptance(t, record);
      expect(t.service.recheckAcceptance(t.h.command("recheck-acceptance", {}))).toMatchObject({ error: { code: "group-acceptance-not-failed" } });
      const command = t.h.command("waive-acceptance", { note: "n" });
      expect(asOwner(command.commandId, () => t.service.waiveAcceptance(command))).toMatchObject({ error: { code: "group-acceptance-not-failed" } });
      expect(body(t).acceptance).toEqual(record);
    } finally { await t.h.dispose(); }
  });

  // §5: the failure is a problem the Board, Problems and `group show` read from the group summary, named by its command.
  it("the group summary carries the record, and a failed one names its problem group-acceptance-failed:<command>", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      expect(readGroupSummary(t.h.store, "g").acceptance).toBeUndefined();
      setAcceptance(t, FAILED);
      expect(readGroupSummary(t.h.store, "g").acceptance).toEqual({ ...FAILED, problem: "group-acceptance-failed:npm test" });
      setAcceptance(t, { ...FAILED, result: "passed", tail: undefined });
      const passed = readGroupSummary(t.h.store, "g").acceptance;
      expect(passed?.result).toBe("passed");
      expect(passed?.problem).toBeUndefined();
    } finally { await t.h.dispose(); }
  });

  it("a failed acceptance does not satisfy the done gate; the waiver does", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      setAcceptance(t, FAILED);
      expect(acceptanceSatisfied(t.h.store, "g", body(t))).toBe(false);
      const command = t.h.command("waive-acceptance", { note: "known flake" });
      asOwner(command.commandId, () => t.service.waiveAcceptance(command));
      expect(acceptanceSatisfied(t.h.store, "g", body(t))).toBe(true);
    } finally { await t.h.dispose(); }
  });
});

/**
 * #721 (spec 2026-12-19 R2.5, R2.8): one carry rule for every principal, at both acceptance writes. A record re-written for
 * the identical (tip, path digest) keeps the disposition it had -- across `recheck-acceptance` too -- and a pending record
 * written after the review's round already explained it is accepted at the write, not left for a person.
 */
describe("a test-change disposition survives a re-written record (#721)", () => {
  it("a person's disposition carries across recheck-acceptance to the record the full check writes again", async () => {
    const before = "it('works', () => { expect(1).toBe(1); });\n";
    const t = await driverHarness([{ taskId: "a", targetPaths: ["tests/**", "a"] }, { taskId: "b" }], {
      requiredChecks: ["true"], files: (taskId): Record<string, string | null> => (taskId === "a" ? { a: "a\n", "tests/existing.test.ts": `${before}// changed in the accepted run\n` } : { b: "b\n" }),
    });
    try {
      mkdirSync(join(t.repo, "tests"), { recursive: true });
      writeFileSync(join(t.repo, "tests", "existing.test.ts"), before);
      git(t.repo, "add", "tests/existing.test.ts"); git(t.repo, "commit", "-qm", "test baseline");
      nobodyReads(t);
      await t.claim(); await t.claim();
      const driver = t.driver();
      await t.until(driver, () => (body(t).acceptance as { result?: string } | undefined)?.result === "test-change-pending", 400);
      const pending = body(t).acceptance as { tip: string; testChanges: { digest: string } };
      const command = t.h.command("accept-test-changes", { note: "the expanded test is intended", tip: pending.tip, digest: pending.testChanges.digest });
      expect(await asOwner(command.commandId, () => t.service.acceptTestChanges(command))).toMatchObject({ result: { kind: "test-changes-accepted" } });
      // The accepted record's own commands failed (as a pendingResult `failed` would leave it); the person asks for a recheck.
      setAcceptance(t, { ...(body(t).acceptance as Record<string, unknown>), result: "failed" });
      expect(t.service.recheckAcceptance(t.h.command("recheck-acceptance", {}))).toMatchObject({ result: { kind: "acceptance-recheck-requested" } });
      expect(body(t).acceptance).toBeUndefined();
      await t.until(driver, () => (body(t).acceptance as { result?: string } | undefined)?.result !== undefined, 400);
      // mutation: drop keepTestChangeDisposition at recheck -> test-change-pending again, the person asked twice
      expect(body(t).acceptance).toMatchObject({ tip: pending.tip, result: "passed", testChanges: { digest: pending.testChanges.digest,
        disposition: { by: "user:owner", note: "the expanded test is intended" } } });
      expect(body(t).keptTestChangeDisposition).toBeUndefined();
    } finally { await t.h.dispose(); }
  });

  it("a pending record written after the review's round explained it is accepted at the write", async () => {
    const { t, driver } = await pendingTestChange(); try {
      const pending = body(t).acceptance as { tip: string; testChanges: { digest: string; paths: string[] } };
      const path = pending.testChanges.paths[0]!;
      const round = { roundNo: 1, tip: pending.tip, runId: null, at: 1, result: "passed", summary: "ok",
        criteria: [{ id: "AC1", verdict: "met", evidence: [{ path: "a", line: 1 }], missing: null }],
        testChanges: { tip: pending.tip, digest: pending.testChanges.digest, blockers: [], answers: [{ path, verdict: "follows-requirement", criteria: ["AC1"], because: "AC1 asks for it" }] } };
      // The review's round exists; the acceptance record is then written again for the same tree (it was removed).
      const current = body(t);
      delete current.acceptance;
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...current, requirementReview: { state: "passed", rounds: [round], autoFixRounds: 0 } }));
      await t.until(driver, () => (body(t).acceptance as { result?: string } | undefined)?.result !== undefined, 120);
      // mutation: drop settleTestChanges at the single-landing write -> test-change-pending
      expect(body(t).acceptance).toMatchObject({ tip: pending.tip, result: "not-needed", testChanges: { disposition: { by: "orca-requirement-review", review: { roundNo: 1, runId: null } } } });
    } finally { await t.h.dispose(); }
  });
});
