import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { canonicalBytes, sha256Canonical } from "../../src/control/canonicalJson.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { routedCommandContext } from "../../src/panel/controlApi.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { readRunActivity } from "../../src/control/activity.js";
import { collectDebugInput } from "../../src/control/debugInput.js";
import { landedGroups } from "../../src/control/integrationCheck.js";
import { readConfirmedTaskExecution } from "../../src/control/executionSnapshot.js";
import { effectivePlanTaskOf, readWork } from "../../src/control/queries.js";
import { readCanonicalRecord, writeCanonicalRecord } from "../../src/control/snapshot.js";
import { currentSavedResultSource } from "../../src/control/savedResultRecovery.js";
import { applyScheduleCommand } from "../../src/control/schedules/commands.js";
import { taskResultVerificationFacts } from "../../src/control/taskResultProtocol.js";
import { saveTaskResultState } from "../../src/control/taskResultStore.js";
import { terminallyFailedRun } from "../../src/control/systemDebug.js";
import { validTerminalClosure } from "../../src/control/terminalRunClosure.js";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { driverHarness, type HarnessOptions } from "./fixtures/driverHarness.js";
import { loop } from "./fixtures/taskLoop.js";
import { ACCEPTANCE_DRIVER_WAIT_MS, driverWait } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Spec 2026-12-25 (tester #805, #807): a check or setup command only a run could show wrong is corrected by the command that
 * ends that run. Real git, a synthetic ccloop, no model.
 */
// Observed paths serve v<=3 contracts only (off-plan writes spec W5), so the one case that mixes both kinds asks for version 3.
const plan = vi.hoisted(() => ({ v3: false }));
vi.mock("../../src/control/loopPlans.js", async (importActual) => {
  const actual = await importActual<typeof import("../../src/control/loopPlans.js")>();
  const old = (await import("./fixtures/loopPlanV3.js")).loopPlansAtV3(actual);
  return { ...actual, expandLoopTask: (...args: Parameters<typeof actual.expandLoopTask>) => (plan.v3 ? old : actual).expandLoopTask(...args) };
});

type T = Awaited<ReturnType<typeof driverHarness>>;
const OWNER = { client: "web", principal: "user:owner" } as const;
const WRONG = "echo no such program; exit 1", RIGHT = "test -f a";
const FAILED = { failureCause: { cause: "required-check-failed", phase: "verify" as const, retries: 1, detail: null } };

async function blockedWorld(options: HarnessOptions & { task?: object } = {}) {
  const t = await driverHarness([{ taskId: "a", loop: { ...loop("a"), checks: [WRONG], ...options.task } }], {
    behaviour: () => "failed", sealedOwnerProof: true, failure: () => FAILED, ...options });
  const runId = await t.claim(), driver = t.driver();
  await t.until(driver, () => t.body(runId).state === "blocked");
  return { t, runId, driver };
}
let seq = 0;
const accept = (t: T, runId: string, extra: object) => {
  const command = t.h.command("accept-attempt", { taskId: "a", runId, note: "the check named a program this project does not have", ...extra } as never, `acc-${++seq}`);
  return withCommandContext(command.commandId, OWNER, () => t.service.acceptAttempt(command as never));
};
const retry = (t: T, runId: string, extra: object) => {
  const command = t.h.command("retry-task", { taskId: "a", runId, ...extra } as never, `ret-${++seq}`);
  return withCommandContext(command.commandId, routedCommandContext("web", { kind: "user", userId: "owner", name: "ana", roles: ["owner"] }, { by: "ana", via: "web" }), () => t.service.retryTask(command as never));
};
/** The next claim of a started group, armed and delivered as the driver does. */
const claimNext = async (t: T): Promise<string> => {
  replenishStartWakes({ store: t.h.store, admissionGate: t.h.deps.admissionGate });
  const delivered = await deliverScheduledStart(t.dispatch, "g");
  if (delivered.kind !== "claimed") throw new Error(JSON.stringify(delivered));
  return delivered.runId;
};
const raiseLimit = (t: T): void => {
  const limit = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)).limit;
  const wide = Object.fromEntries((["tokens", "activeMs", "attempts", "sessions"] as const).map((d) => [d, limit[d] === null ? null : limit[d] * 9]));
  expect(t.service.setLimit(t.h.command("set-limit", { limit: wide } as never, `lim-${++seq}`))).not.toHaveProperty("error");
};
const contract = (t: T) => readConfirmedTaskExecution(t.h.store, "g", "a").contract;
const wait = driverWait({ deadlineMs: ACCEPTANCE_DRIVER_WAIT_MS, order: "round-first" });
const judged = (t: T, runId: string) => () => ["landed", "refused"].includes(t.body(runId).operatorAcceptance?.state);
const error = (code: string, detail?: string) => ({ error: detail === undefined ? { code } : { code, message: expect.stringContaining(detail) } });

describe("accept-attempt corrects the checks and judges the saved attempt", { timeout: loadScaledMs(180_000) }, () => {
  it.each(["finite", "optional-v1"] as const)("one command closes a blocked run, corrects its check and lands it (%s)", async (policy) => {
    const { t, runId, driver } = await blockedWorld(policy === "finite" ? {} : { tokenPolicy: "optional-v1" });
    try {
      // mutation: keep the close-run-first refusal -> accept-attempt-run-not-settled, red
      expect(await accept(t, runId, { checks: [RIGHT] })).toMatchObject({ result: { kind: "attempt-accept-requested", runId } });
      // mutation: accept only close-run receipts -> false, red
      expect(validTerminalClosure(t.h.store, t.body(runId))).toBe(true);
      expect(contract(t).verification.requiredChecks).toEqual([RIGHT]);
      await wait(driver, judged(t, runId));
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "landed" });
      expect(readWork(t.h.store, "g", "a").status).toBe("done");
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get()!.n).toBe(1);
      expect(readRunActivity(t.h.store, runId, 50).find((row) => row.kind === "task-commands-corrected")?.body).toMatchObject({ actor: "user:owner", checks: { from: [WRONG], to: [RIGHT] } });
      // mutation: keep the base recipe in the chain -> the view shows the wrong check, red
      expect(readControlGroup(t.h.store, "epoch", "g").workItems[0]!.loopPlan!.inputs.checks).toEqual([RIGHT]);
      // Tester #808: the task is the group's last, and nothing but the acceptance ended it.
      // mutation: a `ready` group needs a verdict to end (groupDone.ts) -> ready for good, red
      await wait(driver, () => readGroupSummary(t.h.store, "g").state === "done");
      // A stored status that has not caught up asks for nothing either: the accepted run's failure is history.
      const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...body, status: "review" }));
      // mutation: read a done task's last run in cardFacts -> required-check-failed with two refused commands, red
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("a red correction refuses and stays; another accept, then a plain retry, is taken under it", async () => {
    const { t, runId, driver } = await blockedWorld();
    try {
      await accept(t, runId, { checks: ["exit 3"] });
      await wait(driver, judged(t, runId));
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "refused", reason: "check-failed:exit 3" });
      // The card goes on offering the correction, for the check that judged last.
      // mutation: read only the run's own final check -> no such alternative, red
      const card = readGroupSummary(t.h.store, "g").card!.firstFailure!;
      expect(card.failingCommand).toBe("exit 3");
      expect(card.alternatives!.at(-1)).toContain("--check 'exit 3' --as-person");
      await new Promise((done) => setTimeout(done, 1_100)); // the second acceptance rebuilds the attempt at another second
      expect(await accept(t, runId, { checks: ["exit 4"], setup: ["true"] })).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      await wait(driver, judged(t, runId));
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "refused", reason: "check-failed:exit 4" });
      expect(readControlGroup(t.h.store, "epoch", "g").workItems[0]!.status).toBe("blocked");
      // mutation: compare the claim with the task's current contract -> retry-claim-identity, red
      expect(retry(t, runId, {})).toMatchObject({ result: { kind: "task-retried" } });
      // mutation: one record per run in retryGrant.ts -> recovery-blocked, red
      expect(readControlGroup(t.h.store, "epoch", "g").workItems[0]!.status).toBe("ready");
      const next = await claimNext(t);
      expect(contract(t).verification.requiredChecks).toEqual(["exit 4"]);
      // mutation: re-expand from the base recipe -> the second correction loses nothing here but the first; both lists are the task's.
      expect(contract(t).context.setupCommands).toEqual(["true"]);
      expect(t.body(next).state).not.toBe("settled-failed");
      expect(readControlGroup(t.h.store, "epoch", "g").workItems[0]!.loopPlan!.inputs).toMatchObject({ checks: ["exit 4"], setup: ["true"] });
    } finally { await t.h.dispose(); }
  });

  it("while it is carried out, no retry and no automatic pass takes the task", async () => {
    const { t, runId, driver } = await blockedWorld();
    try {
      expect(terminallyFailedRun(t.h.store, "g", "a")?.runId).toBe(runId);
      expect(await accept(t, runId, { checks: [RIGHT] })).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      // mutation: drop the guard in retryTask.ts -> task-retried, red
      expect(retry(t, runId, {})).toMatchObject(error("accept-attempt-pending"));
      // mutation: drop the guard in terminallyFailedRun -> the run, red
      expect(terminallyFailedRun(t.h.store, "g", "a")).toBeNull();
      await wait(driver, judged(t, runId));
      expect(t.body(runId).operatorAcceptance.state).toBe("landed");
    } finally { await t.h.dispose(); }
  });

  it("nor does a saved-result verification, with no correction to make its source stale", async () => {
    const { t, runId, driver } = await blockedWorld({ task: { checks: ["exit 3"] } });
    try {
      await accept(t, runId, {});
      // mutation: drop the guard in savedResultRecovery.ts -> the source is returned, red
      expect(() => currentSavedResultSource(t.h.store, runId)).toThrow("saved-result-source-stale");
      await wait(driver, judged(t, runId));
      expect(currentSavedResultSource(t.h.store, runId).run.runId).toBe(runId);
    } finally { await t.h.dispose(); }
  });

  it("an unchanged list, or unknown usage, refuses and writes nothing", async () => {
    const { t, runId } = await blockedWorld();
    try {
      const before = readConfirmedTaskExecution(t.h.store, "g", "a").derivedContractHash;
      expect(await accept(t, runId, { checks: [WRONG] })).toMatchObject(error("task-commands-unchanged"));
      expect(t.body(runId).state).toBe("blocked"); // the close rolled back with it
      const body = t.body(runId);
      t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...body, unknown: { ...body.unknown, work: true } }), runId);
      expect(await accept(t, runId, { checks: [RIGHT] })).toMatchObject(error("run-closure-evidence"));
      expect(t.body(runId).state).toBe("blocked");
      expect(readConfirmedTaskExecution(t.h.store, "g", "a").derivedContractHash).toBe(before);
    } finally { await t.h.dispose(); }
  });

  it("accept-red names a check of the corrected list", async () => {
    const { t, runId, driver } = await blockedWorld();
    try {
      const flaky = "echo flaky; exit 5";
      expect(await accept(t, runId, { checks: [RIGHT, flaky], acceptRed: [WRONG] })).toMatchObject(error("accept-red-not-required"));
      expect(contract(t).verification.requiredChecks).toEqual([WRONG]);
      await accept(t, runId, { checks: [RIGHT, flaky], acceptRed: [flaky] });
      await wait(driver, judged(t, runId));
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "landed", acceptRed: [flaky] });
    } finally { await t.h.dispose(); }
  });
});

describe("retry corrects the commands of the next run", { timeout: loadScaledMs(180_000) }, () => {
  it.each(["finite", "optional-v1"] as const)("two corrections of different lists both reach the later claim (%s)", async (policy) => {
    const { t, runId, driver } = await blockedWorld(policy === "finite" ? {} : { tokenPolicy: "optional-v1" });
    try {
      raiseLimit(t);
      const claimed = (id: string): string => JSON.parse(readCanonicalRecord(t.h.store,
        JSON.parse(String(t.h.store.db.prepare("SELECT body FROM outbox WHERE id=?").get(`work:g:${id}`)!.body)).envelopeHash)).derivedContractHash;
      expect(retry(t, runId, { setup: ["true"] })).toMatchObject({ result: { kind: "task-retried" } });
      const second = await claimNext(t);
      expect(claimed(second)).toBe(readConfirmedTaskExecution(t.h.store, "g", "a").derivedContractHash);
      expect(claimed(second)).not.toBe(claimed(runId));
      await t.until(driver, () => t.body(second).state === "blocked");
      expect(retry(t, second, { checks: [RIGHT] })).toMatchObject({ result: { kind: "task-retried" } });
      const third = await claimNext(t);
      expect(claimed(third)).toBe(readConfirmedTaskExecution(t.h.store, "g", "a").derivedContractHash);
      // mutation: fold only the contract, not the recipe -> the setup is lost, red
      expect(contract(t)).toMatchObject({ context: { setupCommands: ["true"] }, verification: { requiredChecks: [RIGHT] } });
      expect(readControlGroup(t.h.store, "epoch", "g").workItems[0]!.loopPlan!.inputs).toMatchObject({ checks: [RIGHT], setup: ["true"] });
      await t.until(driver, () => t.body(third).state === "blocked");
      expect(retry(t, third, { setup: [], ...(policy === "finite" ? {} : { work: { sessions: 1, attempts: 1 } }) })).toMatchObject({ result: { kind: "task-retried" } });
      expect(contract(t).context.setupCommands).toBeUndefined();
    } finally { await t.h.dispose(); }
  });

  it("an observed path before and after a correction survives it", async () => {
    plan.v3 = true;
    let miss = "one.txt";
    const stopped = { behaviour: () => "blocked-waiting-human" as const, failure: () => undefined, stopReason: () => `allowlist miss: ${miss}`, pathPolicyMisses: () => [{ repoKey: null, path: miss }] };
    const { t, runId, driver } = await blockedWorld({ ...stopped, tokenPolicy: "optional-v1" });
    try {
      raiseLimit(t);
      const again = async (from: string, extra: object): Promise<string> => {
        expect(retry(t, from, { ...extra, work: { attempts: 1, sessions: 1 } })).toMatchObject({ result: { kind: "task-retried" } });
        const id = await claimNext(t);
        await t.until(driver, () => t.body(id).state === "blocked");
        return id;
      };
      const second = await again(runId, { allowObservedPaths: true });
      const third = await again(second, { checks: [RIGHT] });
      miss = "two.txt"; // what the fourth run reports
      expect(contract(t)).toMatchObject({ context: { targetPaths: ["a", "one.txt"] }, verification: { requiredChecks: [RIGHT] } });
      const fourth = await again(third, { setup: ["true"] });
      expect(retry(t, fourth, { allowObservedPaths: true, work: { attempts: 1, sessions: 1 } })).toMatchObject({ result: { kind: "task-retried" } });
      expect(contract(t)).toMatchObject({ context: { targetPaths: ["a", "one.txt", "two.txt"], setupCommands: ["true"] }, verification: { requiredChecks: [RIGHT] } });
    } finally { plan.v3 = false; await t.h.dispose(); }
  });

  it("a person's correction sent through an agent is recorded as the person's", async () => {
    const { t, runId } = await blockedWorld();
    try {
      const command = t.h.command("retry-task", { taskId: "a", runId, checks: [RIGHT] } as never, "ret-person");
      withCommandContext("ret-person", { client: "cli:claude", principal: "agent:cli:claude", personAuthority: true, personPrincipal: "user:ana" }, () => t.service.retryTask(command as never));
      // mutation: record the sending principal -> agent:cli:claude, red
      expect(readRunActivity(t.h.store, runId, 50).find((row) => row.kind === "task-commands-corrected")?.body).toMatchObject({ actor: "user:ana" });
    } finally { await t.h.dispose(); }
  });

  it("refuses the combinations and says which", async () => {
    const { t, runId } = await blockedWorld();
    try {
      expect(retry(t, runId, { checks: [RIGHT], allowObservedPaths: true })).toMatchObject(error("task-commands-not-combined", "allow-observed-paths"));
      expect(retry(t, runId, { checks: [WRONG] })).toMatchObject(error("task-commands-unchanged"));
      expect(t.body(runId).state).toBe("blocked");
      const work = readWork(t.h.store, "g", "a") as object;
      t.h.store.db.prepare("UPDATE work_items SET body=? WHERE id='a'").run(JSON.stringify({ ...work, usageStopped: {} }));
      // mutation: drop the guard -> the usage-stopped branch answers and drops the correction silently, red
      expect(retry(t, runId, { checks: [RIGHT] })).toMatchObject(error("task-commands-unsupported"));
    } finally { await t.h.dispose(); }
  });

  it("refuses a folder or multi-directory group by name (C8)", async () => {
    const { t, runId } = await blockedWorld();
    try {
      const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...body, dirWorkspace: { dir: "/nowhere", vaultId: "a".repeat(64) } }));
      // mutation: drop the guard in applyTaskCommands -> another answer, red
      expect(retry(t, runId, { checks: [RIGHT] })).toMatchObject(error("task-commands-unsupported", "folder-or-multi-directory-group"));
      expect(t.body(runId).state).toBe("blocked");
    } finally { await t.h.dispose(); }
  });

  it("a hand-written task is corrected too, and the readers outside the execution see it", async () => {
    const t = await driverHarness([{ taskId: "a", targetPaths: ["a"] }], { behaviour: () => "failed", sealedOwnerProof: true, failure: () => FAILED, requiredChecks: [WRONG],
      integration: { delivery: "local", trigger: "group", method: "merge", target: "main" } });
    try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "blocked");
      expect(retry(t, runId, { checks: [RIGHT], setup: ["true"] })).toMatchObject({ result: { kind: "task-retried" } });
      expect(JSON.parse(effectivePlanTaskOf(t.h.store, "g", "a")!.originalContractCanonicalJson).verification.requiredChecks).toEqual([RIGHT]);
      // mutation: read the archived plan in debugInput.ts -> the wrong check, red
      await mkdir(join(t.repo, ".decisions"), { recursive: true });
      await writeFile(join(t.repo, ".decisions", `${runId}.jsonl`), JSON.stringify({ ev: "decision", id: `${runId}/agent-0`, at: "2026-12-25T00:00:00.000Z", run: runId, question: "q", chose: "c",
        alternatives: [{ option: "o", why_not: "w" }], because: "b", undo: { how: "h", cost: "c", blast_radius: "r" }, scope: "repo", kind: "interface" }) + "\n");
      const evidence = await collectDebugInput({ store: t.h.store, repoPath: t.repo }, { id: "c_0", projectKey: "example.invalid/o/r", kind: "wrong", because: "b", at: "2026-12-25T00:00:00.000Z", by: "o@example.invalid", decisionId: `${runId}/agent-0` } as never);
      expect(evidence.contract!.verification.requiredChecks).toEqual([RIGHT]);
      // mutation: schedule the archived plan -> the wrong check, red
      const scheduled = t.h.command("schedule-from-group", { scheduleId: "sch-a", name: "n", cron: "0 9 * * *", enabled: false } as never, "sched");
      expect(applyScheduleCommand({ store: t.h.store, knownRepository: () => true, resolveRepository: () => t.repo, now: () => new Date(t.h.store.now()) } as never, scheduled as never)).not.toHaveProperty("error");
      expect(String(t.h.store.db.prepare("SELECT doc FROM plan_library_versions").get()!.doc)).toContain(RIGHT);
      const body = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      body.integration = { ...body.integration, integratedCommit: "0".repeat(40) };
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(body));
      // mutation: read the archived plan -> the wrong check and no setup, red
      expect(landedGroups(t.h.store, body.plan.repoId)).toMatchObject([{ checks: [RIGHT], setup: ["true"] }]);
    } finally { await t.h.dispose(); }
  });

  it("a record whose lists were altered blocks the task by name", async () => {
    const { t, runId } = await blockedWorld();
    try {
      retry(t, runId, { checks: [RIGHT] });
      const work = readWork(t.h.store, "g", "a") as unknown as { observedPathAmendmentHash: string };
      const record = JSON.parse(readCanonicalRecord(t.h.store, work.observedPathAmendmentHash));
      const forged = { ...record, checks: ["true"] }, hash = sha256Canonical(forged);
      writeCanonicalRecord(t.h.store, "g", hash, canonicalBytes(forged).toString("utf8"));
      t.h.store.db.prepare("UPDATE work_items SET body=? WHERE id='a'").run(JSON.stringify({ ...work, observedPathAmendmentHash: hash }));
      expect(() => effectivePlanTaskOf(t.h.store, "g", "a")).toThrow(expect.objectContaining({ detail: "observed-path-amendment-invalid:a" }));
    } finally { await t.h.dispose(); }
  });
});

describe("the card names the correction (C9)", { timeout: loadScaledMs(60_000) }, () => {
  it("a blocked required-check failure offers accept-attempt with the list to edit; nothing while one is carried out", async () => {
    const { t, runId } = await blockedWorld();
    try {
      const failure = readGroupSummary(t.h.store, "g").card!.firstFailure!;
      expect(failure.next).toBe("orca task retry g a");
      expect(failure.alternatives?.[0]).toContain(`orca task accept-attempt g a --run ${runId}`);
      expect(await accept(t, runId, { checks: [RIGHT] })).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).not.toHaveProperty("next");
    } finally { await t.h.dispose(); }
  });

  // Tester #809: the run goes on after a failed setup (spec 2026-12-24 S4), so its cause is the red check's.
  it.each([true, false])("a red check offers the setup to edit only when a setup command failed before it (%s)", async (setupFailed) => {
    const { t, runId } = await blockedWorld({ task: { setup: ["npm ci --bad"] }, failure: () => ({ ...FAILED, currentAttempt: 1 }) });
    try {
      const run = t.body(runId), ref = { artifactId: "verify", hash: "a".repeat(64) }, attempt = 1;
      const identity = { groupId: "g", taskId: "a", runId, workItemId: run.workItemId, generation: run.generation, graphVersion: run.graphVersion,
        targetVersion: run.targetVersion, executionId: run.executionId, envelopeHash: run.drive.envelopeHash };
      const manifest = { stage: "verification", attempt, revision: 1, identity, verificationRef: ref } as never;
      const verdict = Buffer.from(JSON.stringify({ approved: false, rejectCategory: "required-check-failed", primaryTargetPaths: [], failingCommand: WRONG, safeToRetry: true,
        evidence: ["exit=1", ...(setupFailed ? ["setup command failed: npm ci --bad exit=1"] : [])], pauseSignals: [], stopSignals: [] }));
      t.h.store.transaction(() => saveTaskResultState(t.h.store, runId, "g", { schema: "orca-task-result-store-v1", identity, revision: 1, sourceRevision: 1, currentAttempt: attempt,
        observations: [{ manifestRef: ref, manifest, ...taskResultVerificationFacts(manifest, verdict) }], status: "available", reason: null }));
      const failure = readGroupSummary(t.h.store, "g").card!.firstFailure!;
      expect(failure).toMatchObject({ next: "orca task retry g a", failingCommand: WRONG });
      // mutation: offer it for cause setup-failed only -> absent, red; offer it for every red check -> red in the other case
      expect(failure.alternatives!.filter((line) => line.includes("--setup"))).toEqual(setupFailed ? ["orca task retry g a --setup 'npm ci --bad'"] : []);
      expect(failure.alternatives!.at(-1)).toContain("--check ");
    } finally { await t.h.dispose(); }
  });

  it("a setup failure names the retry with its commands to edit", async () => {
    const { t, runId } = await blockedWorld({ task: { setup: ["npm ci --bad"] }, failure: () => ({ failureCause: { cause: "setup-failed", phase: "setup" as const, retries: 0, detail: null } }) });
    try {
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).toMatchObject({ cause: "setup-failed", next: "orca task retry g a --setup 'npm ci --bad'" });
      expect(await accept(t, runId, {})).toMatchObject({ result: { kind: "attempt-accept-requested" } });
      // mutation: offer it while an acceptance is carried out -> a retry the code refuses, red
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).not.toHaveProperty("next");
    } finally { await t.h.dispose(); }
  });
});
