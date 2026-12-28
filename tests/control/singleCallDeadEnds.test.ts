import { describe, expect, it } from "vitest";
import { withCommandContext } from "../../src/control/commandClient.js";
import { endLeftBehindGroupCalls } from "../../src/control/groupCallEnd.js";
import { recoverControl } from "../../src/control/recovery.js";
import { reopenEligibility } from "../../src/control/reopenTask.js";
import { REQUIREMENT_LIMIT_DEFAULT } from "../../src/control/requirementSchemas.js";
import { groupStopState } from "../../src/control/stopIntent.js";
import type { Amount } from "../../src/control/types.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlRecovery, readOverviewGroupSource, readRequirementView, readRunEntry, readRunEvidence, requirementSummaryOf } from "../../src/panel/controlViews.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { quotaProbeWorld } from "./fixtures/quotaProbeWorld.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ROUND_ONE } from "./fixtures/requirementOutputs.js";
import { reviewWorld, type Harness } from "./fixtures/reviewWorld.js";
import { answerSingleCalls, type SingleCallAnswer } from "./fixtures/singleCallAnswers.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * Spec 2026-12-23 group dead ends D3 (and its amendments): every single call with unknown usage has a command that settles
 * it -- blocked at C under any purpose, or closed by a stop while it was in flight -- and a stop that closes a requirement
 * review's or a goal judge's run ends the review or judge too.
 */
const OWNER = { client: "web", principal: "user:owner" };
const AGENT = { client: "cli", principal: "agent:cli" };
type Acknowledge = "charge-remaining-grant" | "charge-observed-floor";
const FAILED: SingleCallAnswer = { outcome: "failed", errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: "boom" }, tokens: null };

const groupOf = (t: Harness) => JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as { used: Amount; reserved: Amount; limit: Amount; ledger: { usageUnknown: boolean }; requirementReview?: unknown };
const callRun = (t: Harness, purpose: string) => {
  const row = t.h.store.db.prepare("SELECT id, active, body FROM runs WHERE json_extract(body,'$.purpose')=? ORDER BY rowid DESC LIMIT 1").get(purpose);
  return row === undefined ? null : { runId: String(row.id), active: Number(row.active), ...JSON.parse(String(row.body)) };
};
const settle = async (t: Harness, runId: string, acknowledge?: Acknowledge, as: typeof OWNER = OWNER) => {
  const command = { ...(t.h.command("recovery-retry" as never, { scope: "run", runId, ...(acknowledge === undefined ? {} : { acknowledge }) } as never) as object), target: { kind: "run", groupId: "g", runId } } as unknown as { commandId: string };
  return withCommandContext(command.commandId, as, () => t.service.recoveryRetry(command as never));
};
const listed = (t: Harness, runId: string) => readControlRecovery(t.h.store, "epoch").blockedCalls?.find((row) => row.runId === runId);
const stopUntilClosed = async (t: Harness, driver: ReturnType<Harness["driver"]>, purpose: string) => {
  expect(await t.service.handoffStop(t.h.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
  await t.until(driver, () => callRun(t, purpose)!.active === 0);
  return callRun(t, purpose)!;
};
const resume = (t: Harness) => t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }));

async function judged(answer: () => SingleCallAnswer | "pending") {
  const t = await driverHarness([{ taskId: "a" }], { files: () => ({}) });
  const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
  expect(t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, activeMs: limit.activeMs * 4, attempts: limit.attempts + 20, sessions: limit.sessions + 20 } }))).not.toHaveProperty("error");
  answerSingleCalls(t, answer);
  return { t, first: await t.claim(), driver: t.driver() };
}

describe("a group's own call blocked on unknown usage in a token-limited group", () => {
  it("a requirement review: the listed command settles it, the review leaves `reviewing`, the limit is unchanged", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => FAILED });
    const { t } = w;
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "blocked", 120);
      const run = callRun(t, "requirement-review")!, before = groupOf(t);
      expect(before.ledger.usageUnknown).toBe(true);
      // Mutation: recommend the agent form for a large grant -> the command offered here is refused below.
      const command = `orca recovery retry --run ${run.runId} --acknowledge charge-remaining-grant --as-person`;
      expect(listed(t, run.runId)).toMatchObject({ purpose: "requirement-review", next: command, note: expect.stringContaining("owner") });
      // Every place that names the way on names the same command: an archive refused for the active run too.
      const refused = await t.service.archiveGroup(t.h.command("archive-group" as never, {} as never) as never) as { error: { activeRuns: unknown } };
      expect(refused.error.activeRuns).toEqual([expect.objectContaining({ runId: run.runId, next: command })]);
      // Without the acknowledgement the retry would collect the same record and block again: it is refused, not "resolved".
      expect(await settle(t, run.runId)).toMatchObject({ error: { code: "run-usage-not-settleable", message: expect.stringContaining("acknowledge-required") } });
      // C-1 covers this call's grant too: an agent may not charge it.
      expect(await settle(t, run.runId, "charge-remaining-grant", AGENT)).toMatchObject({ error: { message: expect.stringContaining("large-charge-needs-person") } });
      expect(await settle(t, run.runId, "charge-remaining-grant")).toMatchObject({ result: { resolved: true } });
      const after = groupOf(t), charged = run.remaining.work.tokens as number;
      expect(charged).toBeGreaterThan(0);
      expect(after.ledger.usageUnknown).toBe(false);
      expect(after.used.tokens - before.used.tokens).toBe(charged);
      expect(before.reserved.tokens - after.reserved.tokens).toBe(charged);
      expect(after.limit).toEqual(before.limit);
      expect(w.review()).toMatchObject({ state: "not-passed", why: "failed", rounds: [{ runId: run.runId, result: "failed", summary: expect.stringContaining("codex-exit-error") }] });
      expect(callRun(t, "requirement-review")).toMatchObject({ active: 0, state: "settled-restartable", singleCallSettlement: { method: "remaining-grant", disposition: "completed" } });
      expect(listed(t, run.runId)).toBeUndefined();
    } finally { await t.h.dispose(); }
  }, loadScaledMs(240000));

  it("refuses a malformed floor but lets the owner book the valid remaining grant (#822)", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => FAILED });
    const { t } = w;
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "blocked", 120);
      const { runId } = callRun(t, "requirement-review")!;
      const malformed = { tokens: 500, extra: true };
      t.h.store.db.prepare("UPDATE runs SET body=json_set(body, '$.singleCallUsageLowerBound', json(?)) WHERE id=?")
        .run(JSON.stringify(malformed), runId);
      const before = groupOf(t);
      expect.soft(listed(t, runId)).toMatchObject({ next: `orca recovery retry --run ${runId} --acknowledge charge-remaining-grant --as-person`, note: expect.stringMatching(/600000.*owner.*invalid/) });
      expect.soft(readRunEntry(t.h.store, "epoch", runId)).toMatchObject({ run: { runId } });
      expect.soft(() => readOverviewGroupSource(t.h.store, "g")).not.toThrow();
      await expect.soft(readRunEvidence(t.h.store, runId)).resolves.toMatchObject({ runId });
      expect(await settle(t, runId, "charge-observed-floor")).toMatchObject({ error: { message: expect.stringContaining("observed-floor-invalid") } });
      expect.soft(await settle(t, runId, "charge-remaining-grant", AGENT)).toMatchObject({ error: { message: expect.stringContaining("large-charge-needs-person:600000") } });
      expect(groupOf(t)).toEqual(before);
      expect(await settle(t, runId, "charge-remaining-grant")).toMatchObject({ result: { resolved: true } });
      expect(groupOf(t).used.tokens - before.used.tokens).toBe(600_000);
      expect(before.reserved.tokens - groupOf(t).reserved.tokens).toBe(600_000);
      expect(groupOf(t).ledger.usageUnknown).toBe(false);
      expect(callRun(t, "requirement-review")).toMatchObject({ active: 0, singleCallUsageLowerBound: malformed,
        singleCallSettlement: { method: "remaining-grant", usageLowerBound: null, charged: { tokens: 600_000 } } });
      const entry = readRunEntry(t.h.store, "epoch", runId);
      expect(entry).toMatchObject({ run: { runId } });
      expect(entry.run).not.toHaveProperty("usageLowerBound");
      expect(await settle(t, runId, "charge-remaining-grant")).toMatchObject({ error: { code: "run-usage-not-settleable" } });
      expect(groupOf(t).used.tokens - before.used.tokens).toBe(600_000);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(240000));

  it.each([["refused for its shape", { errorCode: "single-call-output-invalid" }],
    ["cut at the output cap", { errorCode: "codex-exit-error", failureCause: { cause: "unknown", detail: "Incomplete response returned, reason: max_output_tokens" } }]])("a review answer %s is asked again after the settlement, as the driver asks it", async (_name, failure) => {
    let n = 0;
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => (n++ === 0 ? { outcome: "failed", ...failure, tokens: null } : "pending") });
    const { t } = w;
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "blocked", 120);
      const { runId } = callRun(t, "requirement-review")!;
      // The floor form, on a call whose record carried a floor.
      t.h.store.transaction(() => {
        const row = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId)!.body));
        t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify({ ...row, singleCallUsageLowerBound: { tokens: 500 } }), runId);
      });
      expect(await settle(t, runId, "charge-observed-floor", AGENT)).toMatchObject({ result: { resolved: true } });
      expect(callRun(t, "requirement-review")).toMatchObject({ active: 1 });
      expect(callRun(t, "requirement-review")!.runId).not.toBe(runId);
      expect(w.review()).toMatchObject({ state: "reviewing", rounds: [] });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(240000));

  it.each([false, true])("a goal judge: an agent can charge a small grant even with malformed floor=%s", async (malformed) => {
    const { t, first, driver } = await judged(() => FAILED);
    try {
      await t.until(driver, () => callRun(t, "no-change-judge")?.state === "blocked");
      const run = callRun(t, "no-change-judge")!;
      if (malformed) t.h.store.db.prepare("UPDATE runs SET body=json_set(body, '$.singleCallUsageLowerBound', json('{\"tokens\":0}')) WHERE id=?").run(run.runId);
      expect(listed(t, run.runId)?.next).toContain("--acknowledge charge-remaining-grant");
      expect(await settle(t, run.runId, "charge-remaining-grant", AGENT)).toMatchObject({ result: { resolved: true } });
      expect(groupOf(t).ledger.usageUnknown).toBe(false);
      expect(t.body(first).drive).toMatchObject({ noChangeJudge: { state: "failed", runId: run.runId }, blockedReason: "no-change-judge-failed:codex-exit-error" });
      expect(reopenEligibility(t.h.store, "g", "a", first)).toBe("blocked");
      // A judge that ended is not ended again at boot.
      endLeftBehindGroupCalls(t.h.store);
      expect(t.body(first).drive.blockedReason).toBe("no-change-judge-failed:codex-exit-error");
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60000));

  it("a quota probe: settled, it keeps the verdict and the end its blocked run already stored", async () => {
    const w = await quotaProbeWorld({ tasks: [{ taskId: "a", agent: { agent: "codex" } }] as never, failing: ["a"], answers: [{ outcome: "failed", failureCause: { cause: "auth", detail: "401" }, tokens: null }] });
    const { t } = w;
    try {
      const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
      expect(t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: limit.tokens! + 500_000 } }))).not.toHaveProperty("error");
      w.restEnds();
      await w.pass();
      const blocked = w.probes()[0]!;
      expect(blocked.body).toMatchObject({ state: "blocked", probeVerdict: { verdict: "failed", cause: "auth" } });
      w.clock.value += 3_600_000;
      expect(await settle(t, blocked.runId, "charge-remaining-grant", AGENT)).toMatchObject({ result: { resolved: true } });
      expect(w.probes()[0]!.body).toMatchObject({ state: "settled-restartable", unknown: { work: false }, probeVerdict: blocked.body.probeVerdict, endedAt: blocked.body.endedAt });
      expect(groupOf(t).ledger.usageUnknown).toBe(false);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60000));
});

describe("a call a stop closed while it was in flight", () => {
  const FLOOR = { usageLowerBound: { tokens: 777 } };
  const stopped = async (limit?: Amount) => {
    const x = await requirementHarness({ stoppable: true, ...(limit === undefined ? {} : { limit }), answers: [{ purpose: "clarify", output: ROUND_ONE, tokens: null, recordExtra: FLOOR }, { purpose: "clarify", output: ROUND_ONE }] });
    await x.until(() => x.runs()[0]?.state === "accepted" && x.fake.calls.collect > 0);
    expect(await x.service.handoffStop(x.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
    await x.until(() => x.round(1).state === "interrupted");
    const send = async (payload: Record<string, unknown>, target?: Record<string, unknown>) => {
      const command = x.command("recovery-retry", payload, target as never) as { commandId: string };
      return withCommandContext(command.commandId, OWNER, () => x.service.recoveryRetry(command as never));
    };
    const charge = (acknowledge: Acknowledge) => { const { runId } = x.runs()[0]!; return send({ scope: "run", runId, acknowledge }, { kind: "run", groupId: "r", runId }); };
    return { x, charge, lift: () => send({ scope: "group", groupId: "r" }) };
  };

  it.each([["charge-observed-floor", 777], ["charge-remaining-grant", 1_000_000]] as const)("%s books %i once, clears the flag, and the next clarify call is accepted", async (acknowledge, tokens) => {
    const { x, charge, lift } = await stopped();
    try {
      const [closed] = x.runs();
      expect(closed).toMatchObject({ active: 0, state: "settled-restartable", unknown: { work: true }, singleCallUsageLowerBound: { tokens: 777 } });
      expect(x.group()).toMatchObject({ used: { tokens: 0 }, reserved: { tokens: 0 }, ledger: { usageUnknown: true } });
      expect(requirementSummaryOf(x.store, "r")).toMatchObject({ blockedRun: { runId: closed!.runId, reason: "requirement-usage-unknown" }, blockedRunCharge: { tokens: 1_000_000, usageLowerBound: 777 } });
      expect(readControlRecovery(x.store, "epoch").blockedCalls).toMatchObject([{ groupId: "r", runId: closed!.runId, purpose: "clarify", blockedAt: "stopped", reason: "requirement-usage-unknown",
        next: `orca recovery retry --run ${closed!.runId} --acknowledge charge-observed-floor`, note: expect.stringContaining("777") }]);
      expect(await lift()).toMatchObject({ result: { resolved: true } });
      await x.until(() => x.round(1).waiting === "requirement-usage-unknown");
      expect(await charge(acknowledge)).toMatchObject({ result: { resolved: true } });
      // The stop gave the reservation back: only `used` moves, and only once.
      expect(x.group()).toMatchObject({ used: { tokens }, reserved: { tokens: 0 }, ledger: { usageUnknown: false } });
      expect(x.runs()[0]).toMatchObject({ singleCallSettlement: { blockedReason: null, disposition: "stopped" },
        ...(acknowledge === "charge-observed-floor" ? { usageApproximate: { floorTokens: 777, reason: "requirement-usage-unknown" } } : {}) });
      expect(await charge(acknowledge)).toMatchObject({ error: { code: "run-usage-not-settleable" } });
      expect(readControlRecovery(x.store, "epoch").blockedCalls).toBeUndefined();
      await x.until(() => x.fake.calls.accept.length === 2);
    } finally { await x.dispose(); }
  });

  it("refuses to charge a stopped call's inconsistent grant remainder, with or without a floor", async () => {
    const { x, charge } = await stopped();
    try {
      const { runId } = x.runs()[0]!;
      const change = x.store.db.prepare("UPDATE runs SET body=json_set(body,'$.remaining.work.tokens',1100000,'$.singleCallUsageLowerBound',json(?)) WHERE id=?");
      change.run('{"tokens":777}', runId);
      expect.soft(readRequirementView(x.store, "epoch", "r").blockedCallSettlement).toEqual({ grantTokens: null, floor: null });
      change.run('{"tokens":777,"extra":true}', runId);
      const before = { run: x.runs()[0], group: x.group() };
      expect(await charge("charge-remaining-grant")).toMatchObject({ error: { message: "run-usage-not-settleable:remaining-grant-invalid" } });
      expect({ run: x.runs()[0], group: x.group() }).toEqual(before);
    } finally { await x.dispose(); }
  });

  it("in a group with no token limit the stop itself books the floor: no person is needed", async () => {
    const { x, lift } = await stopped({ ...REQUIREMENT_LIMIT_DEFAULT } as unknown as Amount);
    try {
      expect(x.runs()[0]).toMatchObject({ active: 0, unknown: { work: false }, cumulative: { work: { tokens: 777 } }, usageApproximate: { floorTokens: 777, reason: "requirement-usage-unknown" } });
      expect(x.group()).toMatchObject({ used: { tokens: 777 }, reserved: { tokens: 0 }, ledger: { usageUnknown: false } });
      expect(await lift()).toMatchObject({ result: { resolved: true } });
      await x.until(() => x.fake.calls.accept.length === 2);
    } finally { await x.dispose(); }
  });

  it("in a group with no token limit, usage the tool reported is booked as it is, never marked approximate", async () => {
    const x = await requirementHarness({ stoppable: true, limit: { ...REQUIREMENT_LIMIT_DEFAULT } as unknown as Amount, answers: [{ purpose: "clarify", output: ROUND_ONE, tokens: 1_200 }] });
    try {
      await x.until(() => x.runs()[0]?.state === "accepted" && x.fake.calls.collect > 0);
      expect(await x.service.handoffStop(x.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
      await x.until(() => x.round(1).state === "interrupted");
      expect(x.group()).toMatchObject({ used: { tokens: 1_200 }, reserved: { tokens: 0 }, ledger: { usageUnknown: false } });
      expect(x.runs()[0]).not.toHaveProperty("usageApproximate");
    } finally { await x.dispose(); }
  });

  it.each([["is not JSON", { recordRaw: "{" }], ["breaks its contract", { recordExtra: { ...FLOOR, surprise: true } }]])("a record that %s never holds the stop, and its floor is not trusted", async (_name, broken) => {
    const x = await requirementHarness({ stoppable: true, answers: [{ purpose: "clarify", output: ROUND_ONE, tokens: null, ...broken }] });
    try {
      await x.until(() => x.runs()[0]?.state === "accepted" && x.fake.calls.collect > 0);
      expect(await x.service.handoffStop(x.command("handoff-stop", {}))).toMatchObject({ result: { kind: "handoff-stopped" } });
      await x.until(() => x.round(1).state === "interrupted");
      expect(x.runs()[0]).toMatchObject({ active: 0, unknown: { work: true } });
      expect(x.runs()[0]).not.toHaveProperty("singleCallUsageLowerBound");
    } finally { await x.dispose(); }
  });

  it("is not listed once its group is archived", async () => {
    const { x } = await stopped();
    try {
      expect(readControlRecovery(x.store, "epoch").blockedCalls).toHaveLength(1);
      const archive = x.command("archive-group", {}) as { commandId: string };
      expect(await withCommandContext(archive.commandId, OWNER, () => x.service.archiveGroup(archive as never))).toMatchObject({ result: { kind: "archived" } });
      expect(readControlRecovery(x.store, "epoch").blockedCalls).toBeUndefined();
    } finally { await x.dispose(); }
  });
});

describe("a stop ends the review or judge whose call it closes", () => {
  it.each([["known", 11_000, undefined], ["unknown", null, undefined], ["unknown with a floor", null, 777]] as const)("a review in flight, usage %s: the round fails, the grant returns once, and a re-run is accepted", async (_name, tokens, floor) => {
    let answer: SingleCallAnswer | "pending" = "pending";
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => answer });
    const { t } = w;
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "accepted", 120);
      const before = groupOf(t);
      answer = { outcome: "aborted", tokens, ...(floor === undefined ? {} : { usageLowerBound: { tokens: floor } }) };
      const closed = await stopUntilClosed(t, w.driver, "requirement-review");
      expect(w.review()).toMatchObject({ state: "not-passed", why: "failed", rounds: [{ runId: closed.runId, result: "failed", summary: expect.stringContaining("stopped") }] });
      const grant = closed.grant.work.tokens as number;
      expect(before.reserved.tokens - groupOf(t).reserved.tokens).toBe(grant);
      expect(groupOf(t).used.tokens - before.used.tokens).toBe(tokens ?? 0);
      expect(groupStopState(t.h.store, "g")).toBe("handoff-complete");
      expect(await resume(t)).toMatchObject({ result: { kind: "resumed-from-handoff" } });
      if (tokens === null) {
        expect(await settle(t, closed.runId, floor === undefined ? "charge-remaining-grant" : "charge-observed-floor")).toMatchObject({ result: { resolved: true } });
        expect(groupOf(t)).toMatchObject({ reserved: { tokens: before.reserved.tokens - grant }, ledger: { usageUnknown: false } });
        expect(groupOf(t).used.tokens - before.used.tokens).toBe(floor ?? grant);
        // The settlement charges only: it neither completes the call nor adds a round.
        expect(w.review()!.rounds).toHaveLength(1);
      }
      expect(t.service.reviewRerun(t.h.command("review-rerun", { note: "again" }))).toMatchObject({ result: { kind: "review-rerun-requested" } });
      // The re-run's own call is not ended by the first round's closed run at the next boot.
      answer = "pending";
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "accepted", 120);
      endLeftBehindGroupCalls(t.h.store);
      expect(w.review()).toMatchObject({ state: "reviewing", rounds: [{ roundNo: 1 }] });
    } finally { await t.h.dispose(); }
  }, loadScaledMs(240000));

  it("a round asked again: only its latest call ends it, and only the call with unknown usage is listed", async () => {
    let answer: SingleCallAnswer | "pending" = { outcome: "failed", errorCode: "single-call-output-invalid", tokens: 1_000 };
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => answer });
    const { t } = w;
    try {
      await w.runAll();
      const calls = () => t.h.store.db.prepare("SELECT id, active FROM runs WHERE json_extract(body,'$.purpose')='requirement-review' ORDER BY rowid").all();
      await t.until(w.driver, () => { if (calls().length === 2) answer = "pending"; return callRun(t, "requirement-review")?.state === "accepted" && calls().length === 2; }, 120);
      endLeftBehindGroupCalls(t.h.store);
      expect(w.review()).toMatchObject({ state: "reviewing", rounds: [] });
      answer = { outcome: "aborted", tokens: null };
      const closed = await stopUntilClosed(t, w.driver, "requirement-review");
      expect(w.review()).toMatchObject({ state: "not-passed", rounds: [{ runId: closed.runId }] });
      expect(readControlRecovery(t.h.store, "epoch").blockedCalls?.map(({ runId }) => runId)).toEqual([closed.runId]);
    } finally { await t.h.dispose(); }
  }, loadScaledMs(240000));

  it("a judge in flight becomes failed, and its task can be reopened", async () => {
    let answer: SingleCallAnswer | "pending" = "pending";
    const { t, first, driver } = await judged(() => answer);
    try {
      await t.until(driver, () => callRun(t, "no-change-judge")?.state === "accepted");
      answer = { outcome: "aborted" };
      const closed = await stopUntilClosed(t, driver, "no-change-judge");
      expect(t.body(first).drive).toMatchObject({ noChangeJudge: { state: "failed", runId: closed.runId }, blockedReason: "no-change-judge-failed:call-stopped" });
      expect(await resume(t)).toMatchObject({ result: { kind: "resumed-from-handoff" } });
      expect(reopenEligibility(t.h.store, "g", "a", first)).toBe("blocked");
    } finally { await t.h.dispose(); }
  }, loadScaledMs(60000));

  // An older version closed the run and left the record waiting: the next boot ends it; a record it does not own is untouched.
  it("rows an older version left behind are ended at boot, once", async () => {
    let answer: SingleCallAnswer | "pending" = "pending";
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => answer });
    const j = await judged(() => answer);
    try {
      const boot = (t: Harness) => recoverControl(t.h.store, t.fake.port, undefined, { driverOwnsWebRuns: true });
      await w.runAll();
      await w.t.until(w.driver, () => callRun(w.t, "requirement-review")?.state === "accepted", 120);
      await j.t.until(j.driver, () => callRun(j.t, "no-change-judge")?.state === "accepted");
      const asOldVersion = (t: Harness, purpose: string) => t.h.store.db.prepare("UPDATE runs SET active=0, body=json_set(body,'$.state','settled-restartable') WHERE id=?").run(callRun(t, purpose)!.runId);
      // While the call still runs, boot leaves both alone.
      await boot(w.t); await boot(j.t);
      expect(w.review()!.state).toBe("reviewing");
      expect(j.t.body(j.first).drive.noChangeJudge.state).toBe("pending");
      asOldVersion(w.t, "requirement-review"); asOldVersion(j.t, "no-change-judge");
      // A review a person has decided since is theirs.
      const setState = (state: string) => w.t.h.store.db.prepare("UPDATE groups SET body=json_set(body,'$.requirementReview.state',?) WHERE id='g'").run(state);
      setState("accepted"); endLeftBehindGroupCalls(w.t.h.store);
      expect(w.review()).toMatchObject({ state: "accepted", rounds: [] });
      setState("reviewing");
      await boot(w.t); await boot(j.t); await boot(w.t);
      expect(w.review()).toMatchObject({ state: "not-passed", why: "failed", rounds: [{ result: "failed" }] });
      expect(j.t.body(j.first).drive).toMatchObject({ noChangeJudge: { state: "failed" }, blockedReason: "no-change-judge-failed:call-stopped" });
      // A run no one can read is recovery's obligation to name, not a boot that fails here.
      w.t.h.store.db.prepare("UPDATE runs SET body='{' WHERE id=?").run(callRun(w.t, "requirement-review")!.runId);
      endLeftBehindGroupCalls(w.t.h.store);
    } finally { await w.t.h.dispose(); await j.t.h.dispose(); }
  }, loadScaledMs(240000));
});
