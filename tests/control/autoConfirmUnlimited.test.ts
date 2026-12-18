import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { writeRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import { ControlError } from "../../src/control/errors.js";
import { hasPersonAuthority, principalLabel, type Principal } from "../../src/panel/permissions.js";
import { autoConfirmBlocker, autoConfirmCommandId, awaitingPersonConfirm, withAwaitingConfirm } from "../../src/control/autoConfirm.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { readGroupOrchestration } from "../../src/control/orchestration.js";
import { readBudgetProposal, readEstimateRecord } from "../../src/control/queries.js";
import { WebControlService, readWebGroup } from "../../src/control/webService.js";
import { replenishStartWakes } from "../../src/control/executionDriver.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import type { ImportDefaults } from "../../src/control/planImport.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { readDraft } from "../../src/control/requirementRecords.js";
import { FIXTURE_AGENT_ID, seedPreferences } from "./fixtures/agents.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";
import { profileSnapshot, webFixture, type WebFixtureOptions } from "./fixtures/web.js";

/**
 * Tester round 2 spec §7.2, §7.3 (ruling H4): an unlimited-token group a person created is confirmed -- and so started --
 * by `orca-auto` once nothing blocks it, one attempt per proposal version, through the unchanged confirm path. The pass's
 * only predicate is `autoConfirmBlocker` (C22b); condition 10 (agent slots resolve as orca-auto) is booked when it fails.
 * Security boundary (§2.2): never `integrationHash`, never a flow child, never a held effect.
 */
type Fixture = Awaited<ReturnType<typeof webFixture>>;
const PERSON = { client: "web", principal: "user:owner", personAuthority: true };
const PLAN_AGENT = { planAgents: { agent: { agent: FIXTURE_AGENT_ID } } };
/** An unlimited-token group "g" a person imported, whose plan names the group agent (so orca-auto resolves every slot). */
const unlimited = (extra: WebFixtureOptions = {}) => webFixture(undefined, [{ taskId: "a" }], { tokenPolicy: "optional-v1", importContext: PERSON, ...PLAN_AGENT, ...extra });
const body = (h: Fixture, id = "g") => JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as Record<string, unknown>;
const patch = (h: Fixture, fields: Record<string, unknown>) => h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...body(h), ...fields }));
const attemptRow = (h: Fixture) => h.store.db.prepare("SELECT actor_id, result, effective_payload_json FROM commands WHERE group_id='g' AND id=?").get(autoConfirmCommandId(readBudgetProposal(h.store, "g").proposalVersion));
const defaultsOf = (h: Fixture): ImportDefaults => h.deps.defaults()!;
const count = (h: Fixture, table: string) => Number(h.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);

/** C22b's single source: the predicate says "attempt" iff the pass attempted (confirmed or booked condition 10). */
async function passWithPredicate(h: Fixture, service: WebControlService, defaults: ImportDefaults | null = defaultsOf(h)) {
  const blocker = autoConfirmBlocker(h.store, body(h), defaults);
  const before = attemptRow(h);
  const result = await service.autoConfirmUnlimitedPass(() => defaults);
  const attempted = before === undefined && result.confirmed.concat(result.refused.map(r => r.groupId)).includes("g");
  expect([blocker === null, attempted]).toEqual([blocker === null, blocker === null]);
  return { blocker, result };
}

describe("H4: the automatic confirm of unlimited-token groups", () => {
  // Tester follow-up F §1 (#195, human ruling 「要改」): the pass sends the proposal's threshold as it stands. It used to
  // send the worker profile's declared window (1,000,000 here) in place of a null one, a number nothing acts on.
  it("keeps the proposal's null context hand-off threshold instead of inventing the worker window (#195)", async () => {
    const h = await unlimited(); try {
      const service = new WebControlService(h.deps);
      expect(readBudgetProposal(h.store, "g").contextPolicy).toEqual({ handoffAtContextTokens: null });
      expect((await passWithPredicate(h, service)).result).toEqual({ confirmed: ["g"], refused: [] });
      expect(JSON.parse(String(attemptRow(h)!.effective_payload_json))).toMatchObject({ contextPolicy: { handoffAtContextTokens: null } });
      expect(readBudgetProposal(h.store, "g")).toMatchObject({ state: "confirmed", contextPolicy: { handoffAtContextTokens: null } });
    } finally { await h.dispose(); }
  });

  it("C19: confirms as orca-auto with start authorized, and the same pump pass starts it", async () => {
    const h = await unlimited(); try {
      const service = new WebControlService(h.deps);
      expect(body(h).createdByPerson).toBe(true);
      const { blocker, result } = await passWithPredicate(h, service);
      expect(blocker).toBeNull();
      expect(result).toEqual({ confirmed: ["g"], refused: [] });
      expect(readBudgetProposal(h.store, "g").state).toBe("confirmed");
      const row = h.store.db.prepare("SELECT actor_id, result FROM commands WHERE group_id='g' AND id=?").get(autoConfirmCommandId(1))!;
      expect(row.actor_id).toBe("orca-auto");
      expect(JSON.parse(String(row.result))).toMatchObject({ result: { kind: "confirmed" } });
      expect(readGroupOrchestration(h.store, "g")).toMatchObject({ mode: "run" });
      expect((await service.autoStart()).started).toEqual(["g"]);
    } finally { await h.dispose(); }
  });

  // Ruling (2026-11-20, human approval of #389): an operator installing a finite limit no longer has to close-run first.
  // The active run keeps its unbounded grant and may overspend until it ends (the repository's accepted one-turn
  // overshoot); the new limit binds every later claim. The refusal survives only where the write itself is a finite
  // binder for a provider that already holds an unbounded grant -- the spend cap and the agent group-cap path.
  it("#389: set-limit installs a finite limit beside an active unbounded run; the next claim is bounded", async () => {
    const h = await webFixture(undefined, [{ taskId: "a" }, { taskId: "b" }], { tokenPolicy: "optional-v1", importContext: PERSON, ...PLAN_AGENT });
    try {
      const service = new WebControlService(h.deps);
      expect((await passWithPredicate(h, service)).result).toEqual({ confirmed: ["g"], refused: [] });
      expect((await service.autoStart()).started).toEqual(["g"]);
      const first = await deliverScheduledStart(h.deps, "g");
      expect(first.kind).toBe("claimed");
      if (first.kind !== "claimed") return;
      expect(JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(first.runId)!.body))).toMatchObject({ grant: { work: { tokens: null } } });
      // mutation: restore `assertNoActiveUnbounded` in `setLimit` -> the refusal, red.
      const before = readWebGroup(h.store, "g").ledger.groupLimit;
      expect(service.setLimit(h.command("set-limit", { limit: { ...before, tokens: 5_000_000 } }))).toMatchObject({ result: { kind: "limit-set" } });
      expect(readWebGroup(h.store, "g").ledger.groupLimit.tokens).toBe(5_000_000);
      // The conservation/reserve rules are unchanged: a decrease below what is occupied refuses and rolls back, and a top-up
      // is admitted.
      const occupied = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      expect(service.setLimit(h.command("set-limit", { limit: { ...before, tokens: occupied.used.tokens + occupied.reserved.tokens - 1 } })))
        .toMatchObject({ error: { code: "group-budget-unavailable" } });
      expect(readWebGroup(h.store, "g").ledger.groupLimit.tokens).toBe(5_000_000);
      expect(service.setLimit(h.command("set-limit", { limit: { ...before, tokens: 5_500_000 } }))).toMatchObject({ result: { kind: "limit-set" } });
      expect(readWebGroup(h.store, "g").ledger.groupLimit.tokens).toBe(5_500_000);
      // The run stays active with its unbounded grant: what remains of the accepted overshoot is the rest of that run.
      expect(h.store.db.prepare("SELECT active FROM runs WHERE id=?").get(first.runId)).toMatchObject({ active: 1 });
      expect(JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(first.runId)!.body)).grant.work.tokens).toBeNull();
      // The next claim is funded from the new limit -- never an unbounded grant.
      expect(replenishStartWakes({ store: h.store, admissionGate: h.deps.admissionGate })).toHaveLength(1);
      const next = await deliverScheduledStart(h.deps, "g");
      expect(next.kind).toBe("claimed");
      if (next.kind !== "claimed") return;
      // The next claim is bounded by the new limit: in this group's expectation model it holds a finite live ceiling
      // (a token grant is null by construction) whose tokens cannot exceed the limit just installed.
      const run = JSON.parse(String(h.store.db.prepare("SELECT body FROM runs WHERE id=?").get(next.runId)!.body));
      expect(run.grant.work.tokens).toBeNull();
      expect(run.liveCeiling.tokens).toBeGreaterThan(0);
      expect(run.liveCeiling.tokens).toBeLessThanOrEqual(5_500_000);
    } finally { await h.dispose(); }
  });

  it("C20: a limited group is never confirmed automatically", async () => {
    const h = await webFixture(undefined, [{ taskId: "a" }], { importContext: PERSON, ...PLAN_AGENT }); try {
      const service = new WebControlService(h.deps);
      const { blocker, result } = await passWithPredicate(h, service);
      expect(blocker).toEqual({ condition: 2, code: "limited" });
      expect(result).toEqual({ confirmed: [], refused: [] });
      expect(attemptRow(h)).toBeUndefined();
      expect(readBudgetProposal(h.store, "g").state).toBe("editable");
    } finally { await h.dispose(); }
  });

  it("C21: a group with a delivery scheme is never confirmed automatically and nothing is booked", async () => {
    const h = await unlimited({ integration: { delivery: "push-branch", trigger: "task", target: "main", remote: "origin" } }); try {
      const service = new WebControlService(h.deps);
      const { blocker } = await passWithPredicate(h, service);
      expect(blocker).toEqual({ condition: 6, code: "delivery-scheme" });
      expect(attemptRow(h)).toBeUndefined();
      expect(h.store.db.prepare("SELECT count(*) AS n FROM commands WHERE group_id='g' AND effective_payload_json LIKE '%integrationHash%'").get()!.n).toBe(0);
      expect(readControlGroup(h.store, "epoch", "g").autoConfirm).toEqual({ eligible: false, refusedCode: null });
    } finally { await h.dispose(); }
  });

  // Working-tree delivery spec §4.2 (controller ruling C1, amending §7.2 condition 6 / H4): a `working-tree` copy equal to
  // the stored project default passes condition 6 and its confirm carries `integrationHash`; anything else is unchanged.
  describe("C1 (#365): a working-tree copy of the stored default", () => {
    const WT = { delivery: "working-tree" } as const;
    const LOCAL = { delivery: "local", trigger: "group", method: "merge", target: "main" } as const;
    const store = (h: Fixture, integration: Record<string, unknown>) => writeRepositorySettingsBody(h.store, "repo", { workspaceMode: "worktree", revision: 1, integration: integration as never });
    const gitRepo = (h: Fixture) => execFileSync("git", ["init", "-q", join(h.root, "repo")], { stdio: "pipe" });
    it("is confirmed automatically, its confirm carrying integrationHash", async () => {
      const h = await unlimited({ integration: WT }); try {
        gitRepo(h); store(h, WT);
        // The registered path confirm's preflight checks (a work tree's top level).
        const service = new WebControlService({ ...h.deps, resolveRepository: () => join(h.root, "repo") });
        // mutations: remove the exemption -> blocker condition 6, red; send no hash -> refused integration-unapproved, red
        const { blocker, result } = await passWithPredicate(h, service);
        expect(blocker).toBeNull();
        expect(result).toEqual({ confirmed: ["g"], refused: [] });
        expect(JSON.parse(String(attemptRow(h)!.effective_payload_json))).toMatchObject({ integrationHash: (body(h).integration as { schemeHash: string }).schemeHash });
        expect(readBudgetProposal(h.store, "g").state).toBe("confirmed");
      } finally { await h.dispose(); }
    });
    it("a working-tree record while the stored default is keep (a person set only that group) is refused delivery-scheme", async () => {
      const h = await unlimited({ integration: WT }); try {
        gitRepo(h); store(h, { delivery: "keep" });
        // mutation: drop the equality check -> confirmed, red
        expect(autoConfirmBlocker(h.store, body(h), defaultsOf(h))).toEqual({ condition: 6, code: "delivery-scheme" });
        expect((await new WebControlService(h.deps).autoConfirmUnlimitedPass(() => defaultsOf(h)))).toEqual({ confirmed: [], refused: [] });
      } finally { await h.dispose(); }
    });
    it("a local record equal to the stored default is still refused delivery-scheme", async () => {
      const h = await unlimited({ integration: LOCAL }); try {
        store(h, LOCAL);
        expect(autoConfirmBlocker(h.store, body(h), defaultsOf(h))).toEqual({ condition: 6, code: "delivery-scheme" });
      } finally { await h.dispose(); }
    });
  });

  it.each([
    ["a flow child", { flow: { role: "child" } }, { condition: 4, code: "flow-child" }],
    ["a system-debug group", { systemDebug: { source: { kind: "ladder", groupId: "x", taskId: "a", runId: "run-1" }, stackOn: "x", inputHash: "a".repeat(64), settled: null } }, { condition: 4, code: "system-debug" }],
    ["a correction-debug group", { debug: { correctionId: "c1" } }, { condition: 4, code: "correction-debug" }],
  ])("C22: %s is skipped, and the pass writes no effect record or flow message", async (_name, fields, expected) => {
    const h = await unlimited(); try {
      patch(h, fields);
      const service = new WebControlService(h.deps);
      const effects = count(h, "effect_records"), messages = count(h, "flow_messages");
      const { blocker, result } = await passWithPredicate(h, service);
      expect(blocker).toEqual(expected);
      expect(result).toEqual({ confirmed: [], refused: [] });
      expect(attemptRow(h)).toBeUndefined();
      expect([count(h, "effect_records"), count(h, "flow_messages")]).toEqual([effects, messages]);
    } finally { await h.dispose(); }
  });

  it.each([
    ["an agent's socket import", { client: "cli", principal: "agent:cli" }, false],
    ["a dispatched run's import (no person authority)", { client: "cli", principal: "agent:cli", personAuthority: false }, false],
    ["a Web user's import", { client: "web", principal: "user:member" }, true],
    ["a legacy web principal", { client: "web", principal: "web" }, true],
    ["C22d: a socket import with an owner's person token", { client: "cli", principal: "agent:cli", personAuthority: true }, true],
  ])("C22a: condition 11 -- %s", async (_name, importContext, confirmed) => {
    const h = await unlimited({ importContext }); try {
      const service = new WebControlService(h.deps);
      const { blocker, result } = await passWithPredicate(h, service);
      expect(blocker).toEqual(confirmed ? null : { condition: 11, code: "not-person-created" });
      expect(result.confirmed).toEqual(confirmed ? ["g"] : []);
      if (!confirmed) expect(attemptRow(h)).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("C22d (review M4): through the routes' own context, a dispatched run carrying an owner's person token is not a person", async () => {
    // The context controlApi.ts builds for a socket command (withCommandContext with principalLabel / hasPersonAuthority).
    const owner = { userId: "owner", name: "Owner", roles: ["owner"] as const };
    for (const [principal, person] of [
      [{ kind: "agent", client: "cli", dispatchedRun: "run-dispatched", person: owner }, false],
      [{ kind: "agent", client: "cli", person: owner }, true],
    ] as const) {
      const p = principal as unknown as Principal;
      const h = await unlimited({ importContext: { client: "cli", principal: principalLabel(p), personAuthority: hasPersonAuthority(p) } }); try {
        expect(body(h).createdByPerson).toBe(person);
        const { result } = await passWithPredicate(h, new WebControlService(h.deps));
        expect(result.confirmed).toEqual(person ? ["g"] : []);
      } finally { await h.dispose(); }
    }
  });

  it("C22a: a group a person's schedule fired (origin.kind = schedule), imported by orca-auto, is confirmed", async () => {
    const h = await unlimited({ importContext: { client: "panel", principal: "orca-auto" } }); try {
      expect(body(h).createdByPerson).toBe(false);
      patch(h, { origin: { kind: "schedule" } });
      const { result } = await passWithPredicate(h, new WebControlService(h.deps));
      expect(result.confirmed).toEqual(["g"]);
    } finally { await h.dispose(); }
  });

  it("C22a: an unstamped (older) group falls back to its creating command's principal", async () => {
    for (const [principal, confirmed] of [["user:owner", true], ["agent:cli", false]] as const) {
      const h = await unlimited({ importContext: { client: "web", principal } }); try {
        const { createdByPerson: _drop, ...rest } = body(h);
        h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(rest));
        const { result } = await passWithPredicate(h, new WebControlService(h.deps));
        expect(result.confirmed).toEqual(confirmed ? ["g"] : []);
      } finally { await h.dispose(); }
    }
  });

  it("C22a: requirement-draft-accept stamps who accepted it", async () => {
    for (const [context, stamped] of [[PERSON, true], [{ client: "cli", principal: "agent:cli" }, false]] as const) {
      const x = await requirementHarness({ answers: [{ purpose: "split", output: VALID_SPLIT }], startAt: "split" }); try {
        await x.until(() => readDraft(x.store, "r", 1).state === "awaiting-review");
        const command = x.command("requirement-draft-accept", { draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash! }) as { commandId: string };
        const answer = await withCommandContext(command.commandId, context, () => x.service.acceptRequirementDraft(command as never));
        expect(answer).not.toHaveProperty("error");
        expect(JSON.parse(String(x.store.db.prepare("SELECT body FROM groups WHERE id='r'").get()!.body)).createdByPerson).toBe(stamped);
      } finally { await x.dispose(); }
    }
  });

  it("#388: the automatic confirm resolves against the creator's preferences, not an empty orca-auto layer", async () => {
    // The lock group's shape: the person chose a model per agent (`perAgent.codex.model`) and the group auto-confirmed
    // without a person touching confirm. Resolved as `orca-auto` the model fell to the descriptor default
    // (`fixture-model` here, `gpt-6-sol` in the report) which the provider refused; the creator's layer has to be the one
    // confirm uses. The plan names the group agent so the reconcile slot resolves too (spec T10's fixture shape).
    const picked = { defaultAgent: FIXTURE_AGENT_ID, perAgent: { [FIXTURE_AGENT_ID]: { model: "operator-pick" } } };
    const h = await webFixture(undefined, [{ taskId: "a" }], { tokenPolicy: "optional-v1", importContext: PERSON, ...PLAN_AGENT }); try {
      seedPreferences(h.store, PERSON.principal, picked);
      const service = new WebControlService(h.deps);
      expect((await passWithPredicate(h, service)).result).toEqual({ confirmed: ["g"], refused: [] });
      const work = JSON.parse(String(h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      expect(work.agent).toMatchObject({ agent: FIXTURE_AGENT_ID, model: "operator-pick" });
      expect(work.agentProvenance).toMatchObject({ model: "operator-agent" });
    } finally { await h.dispose(); }
  });

  it("C22c: an unresolved slot is booked once, shown, and not re-resolved; the predicate then names condition 9", async () => {
    // No plan agent and no operator preferences at all (#388: the creator is the operator now): no layer names a model,
    // so the slots do not resolve.
    const h = await webFixture(undefined, [{ taskId: "a" }], { tokenPolicy: "optional-v1", importContext: PERSON, preferences: null }); try {
      const service = new WebControlService(h.deps);
      const { blocker, result } = await passWithPredicate(h, service);
      expect(blocker).toBeNull();
      expect(result).toEqual({ confirmed: [], refused: [{ groupId: "g", code: "auto-confirm-selections-unresolved" }] });
      expect(JSON.parse(String(attemptRow(h)!.result))).toMatchObject({ error: { code: "auto-confirm-selections-unresolved" } });
      expect(readControlGroup(h.store, "epoch", "g").autoConfirm).toEqual({ eligible: true, refusedCode: "auto-confirm-selections-unresolved" });
      expect(autoConfirmBlocker(h.store, body(h), defaultsOf(h))).toEqual({ condition: 9, code: "already-attempted", booked: "auto-confirm-selections-unresolved" });
      const asked = h.asked.length;
      expect(await service.autoConfirmUnlimitedPass(() => defaultsOf(h))).toEqual({ confirmed: [], refused: [] });
      expect(h.asked.length).toBe(asked);
      expect(h.store.db.prepare("SELECT count(*) AS n FROM commands WHERE group_id='g' AND id LIKE 'orca-auto-confirm-unlimited-%'").get()!.n).toBe(1);
    } finally { await h.dispose(); }
  });

  it("C22c: missing defaults (condition 8) book nothing, and the first pass after they are set confirms", async () => {
    const h = await unlimited(); try {
      const service = new WebControlService(h.deps);
      const { blocker, result } = await passWithPredicate(h, service, null);
      expect(blocker).toEqual({ condition: 8, code: "defaults-missing" });
      expect(result).toEqual({ confirmed: [], refused: [] });
      expect(attemptRow(h)).toBeUndefined();
      expect((await passWithPredicate(h, service)).result.confirmed).toEqual(["g"]);
    } finally { await h.dispose(); }
  });

  // Ruling (session 3cfc2e73 R3): 「这次批准改写所有必要的判据。」 An unlimited import queues no estimate (spec 2026-11-05
  // §3.3), so the estimate here is the one a person asks for with `orca group estimate`.
  it("C23: a running estimate holds the confirm; a queued one is withdrawn by it with no run", async () => {
    const running = await unlimited(); try {
      const service = new WebControlService(running.deps);
      expect(await service.claimEstimate("g", await running.requestEstimate(service))).not.toBeNull();
      const { blocker, result } = await passWithPredicate(running, service);
      expect(blocker).toEqual({ condition: 7, code: "estimate-running" });
      expect(result.confirmed).toEqual([]);
    } finally { await running.dispose(); }
    const queued = await unlimited(); try {
      const service = new WebControlService(queued.deps);
      const estimateId = await queued.requestEstimate(service);
      expect(readEstimateRecord(queued.store, "g", estimateId).state).toBe("queued");
      expect((await passWithPredicate(queued, service)).result.confirmed).toEqual(["g"]);
      expect(await service.claimEstimate("g", estimateId)).toBeNull();
      expect(readEstimateRecord(queued.store, "g", estimateId)).toMatchObject({ state: "withdrawn", reasonCode: "estimate-withdrawn:proposal-confirmed" });
      expect(count(queued, "runs")).toBe(0);
    } finally { await queued.dispose(); }
  });

  it("C24: a refused confirm is booked once per proposal version; an edit allows one new attempt", async () => {
    // A profile whose handoffs are model-assisted needs every handoff dimension >= 1; the default handoff grant has 0
    // attempts, so confirm refuses it by name (handoff-grant-insufficient, a durable 422).
    const snapshot = profileSnapshot(); snapshot.profile.capabilities.handoffExecution = "model-assisted-v1";
    const h = await webFixture(snapshot, [{ taskId: "a" }], { tokenPolicy: "optional-v1", importContext: PERSON, ...PLAN_AGENT }); try {
      const service = new WebControlService(h.deps);
      expect((await passWithPredicate(h, service)).result.refused).toEqual([{ groupId: "g", code: "handoff-grant-insufficient" }]);
      const asked = h.asked.length;
      expect(await service.autoConfirmUnlimitedPass(() => defaultsOf(h))).toEqual({ confirmed: [], refused: [] });
      expect(h.asked.length).toBe(asked);
      expect(readControlGroup(h.store, "epoch", "g").autoConfirm!.refusedCode).toBe("handoff-grant-insufficient");
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [{ target: { scope: "goal-review", dimension: "tokens" }, value: 900_000, provenance: "human" }] }))).not.toHaveProperty("error");
      expect(readControlGroup(h.store, "epoch", "g").autoConfirm!.refusedCode).toBeNull();
      expect((await service.autoConfirmUnlimitedPass(() => defaultsOf(h))).refused).toEqual([{ groupId: "g", code: "handoff-grant-insufficient" }]);
      expect(h.store.db.prepare("SELECT id FROM commands WHERE group_id='g' AND id LIKE 'orca-auto-confirm-unlimited-%' ORDER BY rowid").all().map(r => r.id)).toEqual([autoConfirmCommandId(1), autoConfirmCommandId(2)]);
    } finally { await h.dispose(); }
  });

  it("C25: agents that resolve only through the person's own default agent are not used (D6); the failure is booked (N5)", async () => {
    // webFixture seeds the importing person's default agent; the plan names none.
    const h = await webFixture(undefined, [{ taskId: "a" }], { tokenPolicy: "optional-v1", importContext: PERSON }); try {
      const service = new WebControlService(h.deps);
      const { result } = await passWithPredicate(h, service);
      expect(result).toEqual({ confirmed: [], refused: [{ groupId: "g", code: "auto-confirm-selections-unresolved" }] });
      expect(readBudgetProposal(h.store, "g").state).toBe("editable");
    } finally { await h.dispose(); }
  });

  it.each([
    ["archived", { archived: { at: 1, actor: "human" } }, { condition: 3, code: "archived" }],
    ["stopped", { stopped: true }, { condition: 3, code: "stopped" }],
  ])("C26: an %s group is skipped", async (_name, fields, expected) => {
    const h = await unlimited(); try {
      patch(h, fields);
      const { blocker, result } = await passWithPredicate(h, new WebControlService(h.deps));
      expect(blocker).toEqual(expected);
      expect(result).toEqual({ confirmed: [], refused: [] });
      expect(attemptRow(h)).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("C26: a group with a stop intent is skipped", async () => {
    const h = await unlimited(); try {
      const service = new WebControlService(h.deps);
      expect(await service.pauseDispatch(h.command("pause-dispatch", {}))).not.toHaveProperty("error");
      patch(h, { stopped: false });
      const { blocker, result } = await passWithPredicate(h, service);
      expect(blocker).toEqual({ condition: 3, code: "stop-intent" });
      expect(result).toEqual({ confirmed: [], refused: [] });
    } finally { await h.dispose(); }
  });

  it("review I1: a slot resolution that throws (a transient port failure) books nothing and is retried next pass", async () => {
    const h = await unlimited(); try {
      const port = h.deps.port as { resolveAgent: (partial: unknown) => Promise<unknown> };
      const real = port.resolveAgent;
      port.resolveAgent = async () => { throw new ControlError("control-peer-timeout"); };
      const lines: string[] = [];
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true; });
      const service = new WebControlService(h.deps);
      try {
        expect(await service.autoConfirmUnlimitedPass(() => defaultsOf(h))).toEqual({ confirmed: [], refused: [] });
      } finally { stderr.mockRestore(); }
      expect(attemptRow(h)).toBeUndefined();
      expect(lines.filter(line => line.includes("automatic confirm"))).toEqual(["orca-control: automatic confirm of g skipped: control-peer-timeout\n"]);
      port.resolveAgent = real;
      expect((await service.autoConfirmUnlimitedPass(() => defaultsOf(h))).confirmed).toEqual(["g"]);
    } finally { await h.dispose(); }
  });

  it("review M2: a group the pass cannot read is skipped with one stderr line naming it and the code", async () => {
    const h = await unlimited(); try {
      patch(h, { archived: "not a mark" });
      const lines: string[] = [];
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { lines.push(String(chunk)); return true; });
      try {
        expect(await new WebControlService(h.deps).autoConfirmUnlimitedPass(() => defaultsOf(h))).toEqual({ confirmed: [], refused: [] });
      } finally { stderr.mockRestore(); }
      expect(lines.filter(line => line.includes("automatic confirm"))).toEqual(["orca-control: automatic confirm of g skipped: recovery-blocked:group-archived-invalid\n"]);
      expect(attemptRow(h)).toBeUndefined();
    } finally { await h.dispose(); }
  });

  it("§7.3: an eligible group's view says so; an absent attempt has no refused code", async () => {
    const h = await unlimited(); try {
      expect(readControlGroup(h.store, "epoch", "g").autoConfirm).toEqual({ eligible: true, refusedCode: null });
    } finally { await h.dispose(); }
  });
});

/**
 * Tester #552 (human ruling 2026-12-02): a draft waiting for `orca group confirm` is counted as needing a person only
 * when the automatic confirm is blocked for a reason a person must act on; a draft Orca will confirm (or that an
 * estimate will move) is not. The predicate is the pass's own (`autoConfirmBlocker`); only the choice of codes is new.
 */
describe("#552: which waiting drafts need a person", () => {
  it("a limited group, a delivery scheme and missing defaults need a person; an unlimited draft Orca will confirm does not", async () => {
    const limited = await webFixture(undefined, [{ taskId: "a" }], { importContext: PERSON, ...PLAN_AGENT }); try {
      // mutation: drop "limited" from the counted codes -> null, red.
      expect(awaitingPersonConfirm(limited.store, body(limited), defaultsOf(limited))).toBe("limited");
    } finally { await limited.dispose(); }
    const scheme = await unlimited({ integration: { delivery: "push-branch", trigger: "task", target: "main", remote: "origin" } }); try {
      expect(awaitingPersonConfirm(scheme.store, body(scheme), defaultsOf(scheme))).toBe("delivery-scheme");
    } finally { await scheme.dispose(); }
    const free = await unlimited(); try {
      // mutation: count every blocked draft, or every draft -> a code here, red.
      expect(awaitingPersonConfirm(free.store, body(free), defaultsOf(free))).toBeNull();
      expect(awaitingPersonConfirm(free.store, body(free), null)).toBe("defaults-missing");
    } finally { await free.dispose(); }
  });

  it("a running estimate, an agent's own import and a group that is no longer a draft are not counted", async () => {
    const running = await unlimited(); try {
      const service = new WebControlService(running.deps);
      expect(await service.claimEstimate("g", await running.requestEstimate(service))).not.toBeNull();
      expect(autoConfirmBlocker(running.store, body(running), defaultsOf(running))).toEqual({ condition: 7, code: "estimate-running" });
      // mutation: count estimate-running -> "estimate-running", red.
      expect(awaitingPersonConfirm(running.store, body(running), defaultsOf(running))).toBeNull();
    } finally { await running.dispose(); }
    const agent = await unlimited({ importContext: { client: "web", principal: "agent:cli" } }); try {
      expect(autoConfirmBlocker(agent.store, body(agent), defaultsOf(agent))).toEqual({ condition: 11, code: "not-person-created" });
      expect(awaitingPersonConfirm(agent.store, body(agent), defaultsOf(agent))).toBeNull();
    } finally { await agent.dispose(); }
    const limited = await webFixture(undefined, [{ taskId: "a" }], { importContext: PERSON, ...PLAN_AGENT }); try {
      // A summary that is not a draft gets no field, whatever its stored body says; a draft one gets the code.
      expect(withAwaitingConfirm(limited.store, defaultsOf(limited), [{ groupId: "g", state: "draft" }, { groupId: "g", state: "ready" }]))
        .toEqual([{ groupId: "g", state: "draft", awaitingConfirm: "limited" }, { groupId: "g", state: "ready" }]);
    } finally { await limited.dispose(); }
  });
});
