import { createServer } from "node:http";
import { join } from "node:path";
import express from "express";
import { describe, expect, it } from "vitest";
import { authMiddleware, registerAuthRoutes } from "../../src/panel/authRoutes.js";
import { login, quietPanelAuth, seedUser, type Session } from "../panel/fixtures/auth.js";
import { registerControlReadRoutes, verifyControlJsonBody } from "../../src/panel/controlApi.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { endLeftBehindGroupCalls } from "../../src/control/groupCallEnd.js";
import { recoverControl } from "../../src/control/recovery.js";
import { reopenEligibility } from "../../src/control/reopenTask.js";
import { REQUIREMENT_LIMIT_DEFAULT } from "../../src/control/requirementSchemas.js";
import { groupStopState } from "../../src/control/stopIntent.js";
import type { Amount } from "../../src/control/types.js";
import { readWebGroup } from "../../src/control/webService.js";
import { readControlGroup, readControlRecovery, readOverviewGroupSource, readRequirementView, readRunEntry, readRunEvidence, readSingleCallRecovery, requirementSummaryOf } from "../../src/panel/controlViews.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { quotaProbeWorld } from "./fixtures/quotaProbeWorld.js";
import { requirementHarness, requirementQuote } from "./fixtures/requirementHarness.js";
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
  const recovery = as.client === "web" && acknowledge !== undefined ? readSingleCallRecovery(t.h.store, "g", runId).decision : undefined;
  const quote = recovery?.kind === "accounting" ? (acknowledge === "charge-observed-floor" ? recovery.floor : recovery.grant) : null;
  const command = t.h.runCommand("recovery-retry", runId, { scope: "run", runId, ...(acknowledge === undefined ? {} : { acknowledge }),
    ...(quote == null ? {} : { quoteWitness: quote.witness }) });
  return withCommandContext(command.commandId, as, () => t.service.recoveryRetry(command));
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

async function serveRecovery(t: Harness, channel: "web" | "socket" = "web") {
  const app = express();
  let session: Session | null = null;
  const root = join(t.h.store.stateDir, "quote-test-accounts");
  app.use(express.json({ verify: verifyControlJsonBody }));
  if (channel === "web") {
    seedUser(root, "quote-owner");
    seedUser(root, "quote-member", "member");
    const auth = quietPanelAuth(root);
    app.use("/api", authMiddleware(auth));
    registerAuthRoutes(app, auth);
  }
  registerControlReadRoutes(app, { store: t.h.store, epoch: "epoch", config: { readView: async () => ({}) } as never, service: t.service }, channel);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("missing HTTP address");
  const base = `http://127.0.0.1:${address.port}`;
  let accountId: string | undefined;
  const selectAccount = async (name: string) => {
    session = await login(base, name);
    accountId = (await (await session.fetch("/api/auth/me")).json()).user.id;
  };
  if (channel === "web") await selectAccount("quote-owner");
  const send = (path: string, init?: RequestInit) => session?.fetch(path, init) ?? fetch(`${base}${path}`, init);
  return {
    asMember: async () => selectAccount("quote-member"),
    anonymousStatus: async (path: string) => (await fetch(`${base}/api/control${path}`)).status,
    async get(path: string) {
      const response = await send(`/api/control${path}`);
      return { status: response.status, cacheControl: response.headers.get("cache-control"), body: await response.json().catch(() => null) };
    },
    async post(commandId: string, expectedRevision: number, payload: Record<string, unknown>, expectedAccount = accountId) {
      const response = await send("/api/control/recovery/retry", {
        method: "POST", headers: { "content-type": "application/json", ...(expectedAccount === undefined ? {} : { "x-orca-recovery-account": expectedAccount }) },
        body: JSON.stringify({ commandId, expectedRevision, payload }),
      });
      return { status: response.status, body: await response.json() };
    },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

const reviewCharge = (t: Harness, runId: string) => {
  const { commandRevision, decision: recovery } = readSingleCallRecovery(t.h.store, "g", runId);
  return { revision: commandRevision, quote: recovery?.kind === "accounting" ? recovery.grant : null };
};

// Removing either the Web witness requirement or the transactional comparison lets these requests book the grant.
describe("Web recovery confirms the quote the owner saw", () => {
  it("serves an on-demand quote without putting witnesses in either Web detail", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => ({ ...FAILED, usageLowerBound: { tokens: 500 } }) });
    const { t } = w;
    const web = await serveRecovery(t), socket = await serveRecovery(t, "socket");
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "blocked", 120);
      const run = callRun(t, "requirement-review")!;
      const [webGroup, webRequirement, socketGroup, socketRequirement] = await Promise.all([
        web.get("/groups/g"), web.get("/groups/g/requirement"), socket.get("/groups/g"), socket.get("/groups/g/requirement"),
      ]);
      expect([webGroup.status, webRequirement.status, socketGroup.status, socketRequirement.status]).toEqual([200, 200, 200, 200]);
      const { singleCallRecoveries, ...legacyGroup } = webGroup.body;
      const { blockedCallRecovery, ...legacyRequirement } = webRequirement.body;
      const path = `/groups/g/runs/${run.runId}/recovery-quote`;
      expect(await web.anonymousStatus(path)).toBe(401);
      const selected = await web.get(path);
      expect(selected.status).toBe(200);
      expect(selected.cacheControl).toBe("no-store");
      expect(selected.body).toMatchObject({ groupId: "g", runId: run.runId, decision: { kind: "accounting", runId: run.runId,
        grant: { tokens: 600_000, witness: expect.stringMatching(/^[a-f0-9]{64}$/) }, floor: { total: 500, additional: 500 } } });
      expect(blockedCallRecovery).toEqual({ kind: "accounting", runId: run.runId });
      expect(singleCallRecoveries).toEqual({ [run.runId]: blockedCallRecovery });
      expect((await web.get(`/groups/wrong/runs/${run.runId}/recovery-quote`)).status).toBe(404);
      expect((await socket.get(path)).status).toBe(404);
      expect(socketGroup.body).toEqual(legacyGroup);
      const { blockedCallSettlement: _legacyQuote, ...socketRequirementDetail } = socketRequirement.body;
      expect(socketRequirementDetail).toEqual(legacyRequirement);
      t.h.store.db.prepare("INSERT INTO usage_events(run_id,seq,payload_hash,body) VALUES (?,?,?,?)")
        .run(run.runId, run.highWater + 1, "f".repeat(64), JSON.stringify({ source: { artifactId: "pending-usage", hash: "a".repeat(64) } }));
      expect((await web.get(path)).body.decision).toEqual({ kind: "unavailable", runId: run.runId, refusal: "run-usage-pending" });
      const before = { grantTokens: 600_000, floor: { total: 500, additional: 500 } };
      expect(socketRequirement.body.blockedCallSettlement).toEqual(before);
      expect((await socket.get("/groups/g/requirement")).body).toEqual(socketRequirement.body);
    } finally { await web.close(); await socket.close(); await t.h.dispose(); }
  }, loadScaledMs(240000));
  it("refuses the legacy Web acknowledgement before booking", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => FAILED });
    const { t } = w;
    const http = await serveRecovery(t);
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "blocked", 120);
      const run = callRun(t, "requirement-review")!, before = groupOf(t);
      const { revision } = reviewCharge(t, run.runId);
      const payload = { scope: "run", runId: run.runId, acknowledge: "charge-remaining-grant" };
      const legacy = await http.post("legacy-charge", revision, payload);
      expect(legacy.body).toMatchObject({ error: { code: "run-usage-not-settleable", message: expect.stringContaining("quote-required") } });
      expect(groupOf(t)).toEqual(before);
      expect(callRun(t, "requirement-review")).toEqual(run);
      const { quote } = reviewCharge(t, run.runId);
      expect(quote?.witness).toMatch(/^[a-f0-9]{64}$/);
      for (const [commandId, invalid] of [["unacknowledged-witness", { scope: "run", runId: run.runId, quoteWitness: quote!.witness }],
        ["group-witness", { scope: "group", groupId: "g", quoteWitness: quote!.witness }], ["malformed-witness", { ...payload, quoteWitness: "invalid" }]] as const) {
        expect((await http.post(commandId, revision, invalid)).status).toBeGreaterThanOrEqual(400);
        expect(groupOf(t)).toEqual(before);
        expect(callRun(t, "requirement-review")).toEqual(run);
      }
      await http.asMember();
      expect((await http.get(`/groups/g/runs/${run.runId}/recovery-quote`)).status).toBe(200);
      expect((await http.post("member-charge", revision, { ...payload, quoteWitness: quote!.witness })).status).toBe(403);
      expect(groupOf(t)).toEqual(before);
      expect(callRun(t, "requirement-review")).toEqual(run);
    } finally { await http.close(); await t.h.dispose(); }
  }, loadScaledMs(240000));

  it("refuses an old witness at the same command revision, then books and replays the fresh quote", async () => {
    const w = await reviewWorld({ tasks: [{ taskId: "a" }], answer: () => ({ ...FAILED, usageLowerBound: { tokens: 500 } }) });
    const { t } = w;
    const http = await serveRecovery(t);
    try {
      await w.runAll();
      await t.until(w.driver, () => callRun(t, "requirement-review")?.state === "blocked", 120);
      const run = callRun(t, "requirement-review")!;
      const old = reviewCharge(t, run.runId);
      t.h.store.db.prepare("UPDATE runs SET body=json_set(body, '$.highWater', ?) WHERE id=?").run(run.highWater + 1, run.runId);
      const fresh = reviewCharge(t, run.runId);
      expect(fresh.revision).toBe(old.revision);
      const before = groupOf(t), changedRun = callRun(t, "requirement-review");
      const payload = { scope: "run", runId: run.runId, acknowledge: "charge-remaining-grant" } as const;
      // Enter the real command application with trusted Web context. This lets the RED run reach the writer
      // even before the HTTP decoder recognizes quoteWitness.
      const stale = t.h.runCommand("recovery-retry", run.runId, { ...payload, quoteWitness: old.quote?.witness ?? "a".repeat(64) });
      const refusal = await withCommandContext(stale.commandId, OWNER, () => t.service.recoveryRetry(stale));
      expect(refusal).toMatchObject({ error: { code: "run-usage-not-settleable", message: expect.stringContaining("quote-stale") } });
      expect(groupOf(t)).toEqual(before);
      expect(callRun(t, "requirement-review")).toEqual(changedRun);
      expect(old.quote?.tokens).toBe(600_000);
      expect(fresh.quote?.tokens).toBe(600_000);
      expect(fresh.quote?.witness).not.toBe(old.quote?.witness);
      const quotedPayload = { ...payload, quoteWitness: fresh.quote!.witness };
      const usage = () => t.h.store.db.prepare("SELECT * FROM usage_ledger WHERE run_id=?").all(run.runId);
      const unbooked = usage();
      const detail = readControlGroup(t.h.store, "epoch", "g", "web");
      expect(readSingleCallRecovery(t.h.store, "g", run.runId).decision).toMatchObject({ floor: { total: 500, additional: 500, witness: expect.any(String) } });
      for (const [field, invalid] of [["method", { ...quotedPayload, acknowledge: "charge-observed-floor" }],
        ["run", { ...quotedPayload, runId: detail.runs.find(candidate => candidate.phase === "work")!.runId }]] as const) {
        const response = await http.post(`wrong-${field}`, fresh.revision, invalid);
        expect(response.body).toMatchObject({ error: { code: "run-usage-not-settleable", message: expect.stringContaining(field === "method" ? "quote-stale" : "not-single-call-usage-unknown") } });
        expect(groupOf(t)).toEqual(before);
        expect(callRun(t, "requirement-review")).toEqual(changedRun);
        expect(usage()).toEqual(unbooked);
      }
      const corruptRun = t.h.store.db.prepare("UPDATE runs SET body=json_set(body, '$.workItemId', 'different-item') WHERE id=?");
      corruptRun.run(run.runId);
      const identityDrift = await http.post("identity-drift", fresh.revision, quotedPayload);
      expect(identityDrift.status).toBeGreaterThanOrEqual(400);
      expect(usage()).toEqual(unbooked);
      const plain = await http.post("identity-drift-retry", fresh.revision, { scope: "run", runId: run.runId });
      expect(plain.status).toBeGreaterThanOrEqual(400);
      t.h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(changedRun), run.runId);
      const otherAccount = await http.post("fresh-charge", fresh.revision, quotedPayload, "different-account");
      expect(otherAccount).toMatchObject({ status: 403, body: { error: { code: "owner-required" } } });
      expect(groupOf(t)).toEqual(before);
      expect(usage()).toEqual(unbooked);
      const applied = await http.post("fresh-charge", fresh.revision, quotedPayload);
      expect(applied.body).toMatchObject({ result: { resolved: true } });
      expect(await http.post("fresh-charge", fresh.revision, quotedPayload)).toEqual(applied);
      expect((await http.post("fresh-charge", fresh.revision, { ...quotedPayload, quoteWitness: old.quote!.witness })).body)
        .toMatchObject({ error: { code: "command-id-conflict" } });
      expect(groupOf(t).used.tokens - before.used.tokens).toBe(600_000);
      expect(callRun(t, "requirement-review")).toMatchObject({ singleCallSettlement: { method: "remaining-grant", charged: { tokens: 600_000 } } });
    } finally { await http.close(); await t.h.dispose(); }
  }, loadScaledMs(240000));
});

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
      expect(readSingleCallRecovery(t.h.store, "g", runId).decision).toMatchObject({ kind: "accounting", floorInvalid: true,
        grant: { tokens: 600_000, witness: expect.any(String) }, floor: null, observedTotal: null });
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
    const charge = (acknowledge: Acknowledge) => { const { runId } = x.runs()[0]!; return send({ scope: "run", runId, acknowledge, ...requirementQuote(x.store, runId, acknowledge) }, { kind: "run", groupId: "r", runId }); };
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

  it("refuses a quote when a stopped run's identity no longer agrees with its row", async () => {
    const { x } = await stopped();
    try {
      const { runId } = x.runs()[0]!;
      const payload = { scope: "run", runId, acknowledge: "charge-remaining-grant", ...requirementQuote(x.store, runId, "charge-remaining-grant") };
      expect(payload.quoteWitness).toMatch(/^[a-f0-9]{64}$/);
      x.store.db.prepare("UPDATE runs SET body=json_set(body,'$.workItemId','different-item') WHERE id=?").run(runId);
      expect(readSingleCallRecovery(x.store, "r", runId).decision.kind).toBe("unavailable");
      const command = x.command("recovery-retry", payload, { kind: "run", groupId: "r", runId }) as { commandId: string };
      const before = x.group();
      expect(await withCommandContext(command.commandId, OWNER, () => x.service.recoveryRetry(command as never)))
        .toMatchObject({ error: { code: "run-usage-not-settleable" } });
      expect(x.group()).toEqual(before);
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
