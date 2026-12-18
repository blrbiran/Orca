/**
 * Task 10 steps 1-2: the whole web control plane driven through a real Panel.
 *
 * Everything a browser can do goes over HTTP here -- including token auth and the
 * canonical-JSON gate -- so a route that answers 200 with a body the ledger never
 * booked, or a view that leaks a trusted path, fails this file rather than a unit
 * test. The two facts a browser cannot supply (the estimate result and a run's
 * terminal disposition) are settled inside the Panel process; see
 * `fixtures/controlPanel.ts` for that boundary.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { sha256Canonical } from "../../src/control/canonicalJson.js";
import { newGroupIntegration } from "../../src/control/integrationScheme.js";
import {
  commandSuccessSchema,
  controlConfigSchema,
  controlSummarySchema,
  groupBriefV1Schema,
  recoveryViewSchema,
  type BudgetEstimateV1,
} from "../../src/control/webProtocol.js";
import type { Amount } from "../../src/control/types.js";
import {
  GROUP,
  command,
  createHarness,
  get,
  json,
  proposalEdit,
  revision,
  settleRecoverableWork,
  requestEstimate,
  settleRun,
  view,
} from "./fixtures/controlPanel.js";

/** The estimate this Panel is answered with; `model` provenance is only valid at exactly these numbers. */
const ESTIMATE_WORK: Amount = { tokens: 2_000_000, activeMs: 9_000_000, attempts: 2, sessions: 2 };
const ESTIMATE_HANDOFF: Amount = { tokens: 100_000, activeMs: 600_000, attempts: 0, sessions: 0 };
const amount = (tokens: number, activeMs: number, attempts: number, sessions: number): Amount => ({ tokens, activeMs, attempts, sessions });

const h = createHarness();
afterAll(async () => {
  await h.dispose();
});

describe("suite count evidence endpoint", () => {
  it("uses one DELETE-journal snapshot for the paired brief even when a writer tries to commit between reads", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-count-barrier", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "count-barrier-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    const writer = new DatabaseSync(join(panel.store.stateDir, "control.sqlite"));
    writer.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    let commitError: unknown, fired = false;
    const originalPrepare = panel.store.db.prepare.bind(panel.store.db);
    const spy = vi.spyOn(panel.store.db, "prepare").mockImplementation(((sql: string) => {
      const statement = originalPrepare(sql);
      if (sql !== "SELECT body, projection_seq FROM groups WHERE id=?") return statement;
      return new Proxy(statement, { get(target, key) {
        if (key === "get") return (...args: Parameters<typeof statement.get>) => {
          const row = statement.get(...args);
          if (!fired) {
            fired = true;
            writer.prepare("UPDATE groups SET body=json_set(body, '$.acceptance', json(?)) WHERE id=?").run(JSON.stringify({ tip: "a".repeat(40), result: "passed", commands: [], at: 1 }), GROUP);
            try { writer.exec("COMMIT"); } catch (error) { commitError = error; }
          }
          return row;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      } });
    }) as typeof panel.store.db.prepare);
    try {
      const response = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence?include=brief-v1`);
      expect(response.status).toBe(200);
      const body = await json(response) as { tip: { state: string }; brief: { acceptance?: unknown } };
      expect([body.tip.state, body.brief.acceptance]).toEqual(["not-recorded", undefined]);
      expect(fired).toBe(true);
      expect(String(commitError)).toMatch(/database is locked/i);
      writer.exec("COMMIT");
      expect(JSON.parse(String(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!.body)).acceptance).toMatchObject({ tip: "a".repeat(40) });
    } finally { spy.mockRestore(); writer.close(); }
  });

  it.each(["present", "omitted", "failed"] as const)("records a %s checkout observation outside the brief payload", async (state) => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-checkout", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "count-checkout-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    const reader = vi.spyOn(panel.service, "repositoryPathOf").mockImplementation(() => {
      if (state === "failed") throw new Error("checkout observation failed");
      return state === "present" ? paths.repo : null;
    });
    const row = panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!;
    panel.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(String(row.body)), integration: newGroupIntegration({ delivery: "working-tree" }) }), GROUP);
    try {
      const response = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence?include=brief-v1`);
      expect(response.status).toBe(200);
      const paired = await json(response) as { checkoutObservation: {state: string; observedAt: number}; brief: Record<string, unknown> };
      expect(paired.checkoutObservation).toEqual({state, observedAt: expect.any(Number)});
      expect(paired.brief.checkoutPath).toBe(state === "present" ? paths.repo : undefined);
      expect(paired.brief).not.toHaveProperty("checkoutObservation");
      expect(await json(await get(panel, `/api/control/groups/${GROUP}/brief`))).toEqual(paired.brief);
    } finally { reader.mockRestore(); }
  });

  it("uses one sampled time for orchestration backoff and running-task cost", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-count-clock", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "count-clock-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    const row = panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!;
    const body = JSON.parse(String(row.body));
    panel.store.db.prepare("UPDATE groups SET body=? WHERE id=?").run(JSON.stringify({ ...body, status: "ready" }), GROUP);
    panel.store.db.prepare("INSERT INTO group_orchestration(group_id,body) VALUES (?,?)").run(GROUP, JSON.stringify({
      mode: "run", confirmRevision: 1, confirmedAt: 1, startedRevision: null,
      refusal: { code: "retry", detail: null, count: 1, at: 1, nextAt: 2_000_000 },
    }));
    const workItem = panel.store.db.prepare("SELECT id FROM work_items WHERE group_id=?").get(GROUP);
    expect(workItem).toBeDefined();
    panel.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?, ?, ?, 1, 0, ?)").run("clock-run", GROUP, String(workItem!.id), JSON.stringify({
      taskId: "a", phase: "work", state: "accepted", startedAt: 100_000,
      cumulative: { work: { tokens: 1, activeMs: 0 }, handoff: { tokens: 0, activeMs: 0 } },
    }));
    const prior = panel.store.now;
    let calls = 0;
    panel.store.now = () => (++calls === 1 ? 1_900_000 : 3_000_000);
    try {
      const response = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence?include=brief-v1`);
      expect(response.status).toBe(200);
      const paired = await json(response) as { sampledAt: number; brief: { orchestration?: { state: string }; costOutliers?: Array<{ ms: number }> } };
      expect(paired.sampledAt).toBe(1_900_000);
      expect(paired.brief.orchestration?.state).toBe("backoff");
      expect(paired.brief.costOutliers?.[0]?.ms).toBe(1_800_000);
    } finally { panel.store.now = prior; }
  });

  // #616: the paired route parses the brief strictly, so a key the brief producer emits that the schema lacks turned
  // every `group brief`/`group show` into "suite-count advisory unavailable: 500" -- and dropped the "agent said" lines.
  it("answers 200 for a brief whose waiting pre-existing failure carries what the agent said", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-count-said", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "count-said-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    panel.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES (?,?,?,'preexisting-failure',?,1)")
      .run(GROUP, "a", "run-said", JSON.stringify({ taskId: "a", runId: "run-said", command: "npm test", chose: "continued", said: "flaky network" }));
    const plain = await json(await get(panel, `/api/control/groups/${GROUP}/brief`)) as { preexistingFailuresWaiting?: Array<{ explanations?: unknown }> };
    expect(plain.preexistingFailuresWaiting?.[0]?.explanations).toEqual([{ taskId: "a", runId: "run-said", said: "flaky network" }]);
    const response = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence?include=brief-v1`);
    expect(response.status).toBe(200);
    const paired = await json(response) as { brief: unknown };
    expect(paired.brief).toEqual(plain);
    expect(groupBriefV1Schema.safeParse(paired.brief).success).toBe(true);
  });

  // #616 remainder: whatever the next drift between the brief producer and its strict schema is, the paired read answers
  // the count evidence and names where the brief failed -- not 500 on every `group brief` / `group show`.
  it("answers 200 without the brief, naming where it failed, when the brief does not match its schema", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-count-drift", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "count-drift-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    // A run id the brief schema refuses stands in for any key or value the producer emits that the schema lacks.
    panel.store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,kind,body,at) VALUES (?,?,?,'preexisting-failure',?,1)")
      .run(GROUP, "a", "run-said", JSON.stringify({ taskId: "a", runId: "run said!", command: "npm test", chose: "continued", said: "flaky network" }));
    expect(groupBriefV1Schema.safeParse(await json(await get(panel, `/api/control/groups/${GROUP}/brief`))).success).toBe(false);
    const response = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence?include=brief-v1`);
    // mutation: parse the pair with .parse again (no fallback) -> 500, red
    expect(response.status).toBe(200);
    const body = await json(response) as Record<string, unknown>;
    expect(body).toMatchObject({ schema: "orca-suite-count-evidence-v1", groupId: GROUP, tip: { state: "not-recorded" },
      briefOmitted: { reason: "brief-schema-mismatch", paths: ["brief.preexistingFailuresWaiting.0.explanations.0.runId"] } });
    expect(body).not.toHaveProperty("brief");
  });

  // #618: the documented paths -- show `.body.summary.<key>`, brief `.body.<key>` -- name the same value for every key of
  // the group view's summary, through the real routes.
  it("the brief carries the group view's summary flattened, value for value", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-brief-flat", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "brief-flat-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    panel.store.db.prepare("UPDATE groups SET body=json_set(body, '$.acceptance', json(?)) WHERE id=?").run(JSON.stringify({ tip: "a".repeat(40), result: "passed", commands: [], at: 1 }), GROUP);
    const shown = await json(await get(panel, `/api/control/groups/${GROUP}`)) as { summary: Record<string, unknown> };
    const brief = await json(await get(panel, `/api/control/groups/${GROUP}/brief`)) as Record<string, unknown>;
    expect((shown.summary.acceptance as { tip: string }).tip).toBe("a".repeat(40));
    expect((brief.acceptance as { tip: string }).tip).toBe("a".repeat(40));
    expect(Object.fromEntries(Object.keys(shown.summary).map((key) => [key, brief[key]]))).toEqual(shown.summary);
  });

  it("keeps the existing group response unchanged while providing a separate advisory", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-count-evidence", paths);
    const imported = await command(panel, "/api/control/groups/import-plan", {
      commandId: "count-evidence-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    });
    expect(imported.status).toBe(201);
    const beforeBody = panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!.body;
    const beforeActivity = panel.store.db.prepare("SELECT count(*) AS n FROM activity WHERE group_id=?").get(GROUP)!.n;
    const beforeBytes = await (await get(panel, `/api/control/groups/${GROUP}/brief`)).text();
    const before = JSON.parse(beforeBytes) as unknown;
    const response = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await json(response)).toMatchObject({ schema: "orca-suite-count-evidence-v1", epoch: "epoch-count-evidence", groupId: GROUP, tip: { state: "not-recorded" } });
    const paired = await get(panel, `/api/control/groups/${GROUP}/suite-count-evidence?include=brief-v1`);
    expect(paired.status).toBe(200);
    expect(await json(paired)).toMatchObject({ groupId: GROUP, brief: before, checkoutObservation: { state: expect.any(String), observedAt: expect.any(Number) } });
    expect(await (await get(panel, `/api/control/groups/${GROUP}/brief`)).text()).toBe(beforeBytes);
    expect(panel.store.db.prepare("SELECT body FROM groups WHERE id=?").get(GROUP)!.body).toBe(beforeBody);
    expect(panel.store.db.prepare("SELECT count(*) AS n FROM activity WHERE group_id=?").get(GROUP)!.n).toBe(beforeActivity);
  });
});

describe("group ids without the summary (#497)", () => {
  it("answers the names a CLI prefix resolves against, and they are the summary's groups", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-ids", paths);
    const imported = await command(panel, "/api/control/groups/import-plan", {
      commandId: "ids-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    });
    expect(imported.status).toBe(201);
    const ids = await json(await get(panel, "/api/control/group-ids")) as { groupIds: string[] };
    const summary = controlSummarySchema.parse(await json(await get(panel, "/api/control/summary")));
    expect(ids.groupIds).toEqual(summary.groups.map((group) => group.groupId));
    expect(ids.groupIds).toContain(GROUP);
  });
});

describe("one resolver of typed group and task ids (#732, panel id resolution spec 2026-12-19)", () => {
  it("answers an exact id over a longer one it prefixes, a unique prefix, and refuses ambiguity and misses by kind", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-resolve", paths);
    expect((await command(panel, "/api/control/groups/import-plan", {
      commandId: "resolve-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    })).status).toBe(201);
    const db = panel.store.db;
    const group = db.prepare("SELECT revision, graph_version, body FROM groups WHERE id=?").get(GROUP)!;
    const addGroup = (id: string) => db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES(?,?,?,?)").run(id, group.revision, group.graph_version, group.body);
    const addWork = (groupId: string, id: string, kind: string) =>
      db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES(?,?,?,?)").run(groupId, id, 1, JSON.stringify({ kind, workItemId: id }));
    for (const id of [`${GROUP}0`, "pair-x", "pair-y", "zeta", ...Array.from({ length: 22 }, (_, i) => `many-${String(i).padStart(2, "0")}`)]) addGroup(id);
    // The imported plan's task is "a"; "ab" is a second task it prefixes, "rc" a reconcile item, "q" a task of another group.
    addWork(GROUP, "ab", "task"); addWork(GROUP, "bx", "task"); addWork(GROUP, "by", "task"); addWork(GROUP, "rc", "reconcile"); addWork("zeta", "q", "task");
    const ask = async (query: string) => { const res = await get(panel, `/api/control/resolve-ids?${query}`); return [res.status, await json(res)] as const; };
    const refusal = (body: unknown) => { const { code, message } = (body as { error: { code: string; message: string } }).error; return [code, message]; };

    expect(await ask(`group=${GROUP}`)).toEqual([200, { schema: "orca-resolved-ids-v1", groupId: GROUP }]);
    expect(await ask("group=ze")).toEqual([200, { schema: "orca-resolved-ids-v1", groupId: "zeta" }]);
    expect(await ask(`group=${GROUP}&task=a`)).toEqual([200, { schema: "orca-resolved-ids-v1", groupId: GROUP, taskId: "a" }]);
    expect(await ask(`group=${GROUP}&task=r`).then(([s, b]) => [s, ...refusal(b)])).toEqual([404, "task-not-found", `no task "r" in group ${GROUP}`]);
    expect(await ask(`group=${GROUP}&task=q`).then(([s, b]) => [s, ...refusal(b)])).toEqual([404, "task-not-found", `no task "q" in group ${GROUP}`]);
    expect(await ask(`group=${GROUP}&task=b`).then(([s, b]) => [s, ...refusal(b)])).toEqual([409, "id-ambiguous", `task of group ${GROUP} "b" matches 2: bx, by`]);
    expect(await ask("group=pair").then(([s, b]) => [s, ...refusal(b)])).toEqual([409, "id-ambiguous", `group "pair" matches 2: pair-x, pair-y`]);
    const many = refusal((await ask("group=many"))[1]);
    expect(many[1]).toMatch(/^group "many" matches more than 20: many-00, .*, many-19$/);
    for (const miss of ["nope", "", "gr%25", "zeta%0A"]) expect(await ask(`group=${miss}`).then(([s, b]) => [s, refusal(b)[0]]), miss).toEqual([404, "group-not-found"]);
    expect(refusal((await ask("group=nope"))[1])[1]).toBe(`no group "nope"`);
    expect((await ask("task=a"))[0]).toBe(400);
    expect((await ask("group=a&group=b"))[0]).toBe(400);
  });
});

describe("a group's revision and a run's group without the summary (#646)", () => {
  it("answers one group's commandRevision and one run's group from their rows; a missing one is its not-found", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-narrow", paths);
    const imported = await command(panel, "/api/control/groups/import-plan", {
      commandId: "narrow-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    });
    expect(imported.status).toBe(201);
    const summary = controlSummarySchema.parse(await json(await get(panel, "/api/control/summary")));
    const revision = await get(panel, `/api/control/groups/${GROUP}/revision`);
    expect(revision.status).toBe(200);
    expect(await json(revision)).toEqual({ groupId: GROUP, commandRevision: summary.groups.find((g) => g.groupId === GROUP)!.commandRevision });
    const absent = await get(panel, "/api/control/groups/g-absent/revision");
    expect([absent.status, ((await json(absent)) as { error: { code: string } }).error.code]).toEqual([404, "group-not-found"]);
    panel.store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES(?,?,?,?,?,?)").run("run-narrow", GROUP, "t1", 1, 0, "{}");
    expect(await json(await get(panel, "/api/control/runs/run-narrow/group"))).toEqual({ runId: "run-narrow", groupId: GROUP });
    const missingRun = await get(panel, "/api/control/runs/run-absent/group");
    expect([missingRun.status, ((await json(missingRun)) as { error: { code: string } }).error.code]).toEqual([404, "run-not-found"]);
  });
});

describe("web control acceptance over a real panel (task 10 step 1)", () => {
  it("takes a plan from import to a continued task, and the ledger's own state is durable at every boundary", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-accept", paths);

    const config = controlConfigSchema.parse(await json(await get(panel, "/api/control/config")));
    expect(config).toMatchObject({ epoch: "epoch-accept", defaults: { estimatorProfileId: "all", estimateMode: "soft" } });
    expect(config.repositories).toEqual([{ repoId: "repo", displayName: "Repo" }]);
    expect(config.plans).toEqual([{ planId: "plan", repoId: "repo", displayName: "Plan" }]);
    expect(config.profiles[0]).toMatchObject({ profileId: "all", observed: { budgetEnforcement: "bounded", contextObservation: "unavailable" } });
    expect(JSON.stringify(config)).not.toContain(panel.root);

    const imported = await command(panel, "/api/control/groups/import-plan", {
      commandId: "accept-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" },
    });
    expect(imported.status).toBe(201);
    const importResult = commandSuccessSchema.parse(imported.body);
    expect(importResult).toMatchObject({ commandId: "accept-import", verb: "import-plan", result: { kind: "imported" } });
    expect(String(imported.body.actorId)).toMatch(/^operator-/);
    expect(panel.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(GROUP)).toMatchObject({ revision: 1 });
    // Ruling (session 3cfc2e73 R3): 「这次批准改写所有必要的判据。」 A planId import has no token limit, so it queues no
    // estimate (spec 2026-11-05 §3.3); the person asks for one with `orca group estimate`, and that one is queued.
    expect(importResult.result).toMatchObject({ estimateId: null, estimateState: "none" });
    expect(panel.store.db.prepare("SELECT COUNT(*) AS n FROM estimates WHERE group_id=?").get(GROUP)).toMatchObject({ n: 0 });
    await requestEstimate(panel, "accept-estimate");
    expect(panel.store.db.prepare("SELECT state FROM estimates WHERE group_id=?").get(GROUP)).toMatchObject({ state: "queued" });
    expect(panel.store.db.prepare("SELECT delivered FROM scheduler_wakes WHERE group_id=? AND kind='budget-estimate'").get(GROUP)).toMatchObject({ delivered: 0 });

    const draft = await view(panel);
    expect(draft.schema).toBe("orca-control-group-v1");
    expect(draft.epoch).toBe("epoch-accept");
    expect(draft.plan.planHash).toMatch(/^[a-f0-9]{64}$/);
    expect(draft.proposal).toMatchObject({ state: "editable", proposalVersion: 1, budgetMode: null, executionSnapshotHash: null });
    expect(draft.workItems.map((item) => item.taskId)).toEqual(["a"]);
    expect(draft.allocations.find((row) => row.ownerKind === "task" && row.bucket === "work")!.fieldProvenance.tokens).toMatchObject({ provenance: "complex-1m-default" });
    // No trusted path is rendered to the browser, in any view.
    expect(JSON.stringify(draft)).not.toContain(panel.root);
    expect(JSON.stringify(draft)).not.toContain("repoPath");

    await panel.drainWakes();
    const estimateRun = panel.store.db.prepare("SELECT id FROM runs WHERE group_id=? AND work_item_id=?").get(GROUP, String(draft.estimates[0].estimateId))!;
    settleRun(panel.store, String(estimateRun.id), "settled-restartable");
    const output: BudgetEstimateV1 = {
      schema: "budget-estimate-v1", planHash: draft.plan.planHash,
      tasks: [{ taskId: "a", complexity: "M", confidence: "high", work: ESTIMATE_WORK, handoff: ESTIMATE_HANDOFF, rationale: "one module", assumptions: ["clean tree"] }],
      goalReviewReserve: amount(200_000, 900_000, 1, 1), groupRationale: "single task",
    };
    panel.service.completeEstimate(GROUP, draft.estimates[0].estimateId, output);

    const estimated = await view(panel);
    expect(estimated.estimates[0]).toMatchObject({ state: "ready", output, outputHash: sha256Canonical(output) });
    // The model's advice is only authority for the exact number it named.
    // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the budget
    // defaults spec 2026-11-11 §7 item 3 -- this planId import has no token limit, so the estimate's task-work tokens are
    // the expectation and are refused as a ceiling by name over HTTP; the model's advice is applied to the task's handoff
    // reserve instead, which keeps today's apply behaviour (§7 item 1).
    const workRefused = await command(panel, `/api/control/groups/${GROUP}/proposal/edit`, {
      commandId: "accept-edit-work", expectedRevision: await revision(panel),
      payload: { baseProposalVersion: estimated.proposal.proposalVersion, operations: [{ target: { scope: "task", taskId: "a", allocation: "work", dimension: "tokens" }, value: ESTIMATE_WORK.tokens, provenance: "model", estimateId: estimated.estimates[0].estimateId }] },
    });
    // Ruling (2026-11-12, tester follow-up H): 「这次批准改写所有必要的判据。」 -- a group imported now is an expectation-model group (spec G §11), whose
    // refusal of model task-work tokens is named estimate-advisory-in-expectation-group (spec G §12.1); the refusal is unchanged.
    expect([workRefused.status, (workRefused.body as { error?: { code?: string } }).error?.code]).toEqual([422, "estimate-advisory-in-expectation-group"]);
    const edited = await command(panel, `/api/control/groups/${GROUP}/proposal/edit`, {
      commandId: "accept-edit", expectedRevision: await revision(panel),
      payload: { baseProposalVersion: estimated.proposal.proposalVersion, operations: [{ target: { scope: "task", taskId: "a", allocation: "handoff", dimension: "tokens" }, value: ESTIMATE_HANDOFF.tokens, provenance: "model", estimateId: estimated.estimates[0].estimateId }] },
    });
    expect(edited.status).toBe(200);
    expect(commandSuccessSchema.parse(edited.body).result).toMatchObject({ kind: "proposal-edited", proposalVersion: 2 });
    expect((await view(panel)).allocations.find((row) => row.ownerKind === "task" && row.bucket === "handoff")!.fieldProvenance.tokens)
      .toEqual({ provenance: "model", estimateId: estimated.estimates[0].estimateId });

    const binding = { profileId: "all", profileHash: config.profiles[0]!.profileHash };
    const confirmed = await command(panel, `/api/control/groups/${GROUP}/confirm`, {
      commandId: "accept-confirm", expectedRevision: await revision(panel),
      payload: {
        planHash: draft.plan.planHash, proposalVersion: 2, budgetMode: "soft",
        profileIds: { estimator: "all", worker: "all", handoff: "all", goalReview: "all" },
        profileHashes: { estimator: binding.profileHash, worker: binding.profileHash, handoff: binding.profileHash, goalReview: binding.profileHash },
        contextPolicy: { handoffAtContextTokens: 800_000 },
        // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the confirm envelope carries the
        // selectionsHash the panel operator previewed (spec §6.4 step 3); the rest of the journey is judged as before.
        selectionsHash: await panel.selectionsHash(),
      },
    });
    expect(confirmed.status).toBe(200);
    expect(commandSuccessSchema.parse(confirmed.body).result).toMatchObject({ kind: "confirmed" });
    const ready = await view(panel);
    expect(ready.summary.state).toBe("ready");
    expect(ready.proposal).toMatchObject({ state: "confirmed", budgetMode: "soft", executionSnapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(panel.store.db.prepare("SELECT hash FROM execution_snapshots WHERE group_id=?").all(GROUP).length).toBeGreaterThan(0);

    const started = await command(panel, `/api/control/groups/${GROUP}/start`, { commandId: "accept-start", expectedRevision: await revision(panel), payload: {} });
    expect(started.status).toBe(202);
    const scheduled = commandSuccessSchema.parse(started.body).result as { kind: string; wakeId: string };
    expect(scheduled.kind).toBe("scheduled");
    expect(panel.store.db.prepare("SELECT delivered FROM scheduler_wakes WHERE id=?").get(scheduled.wakeId)).toMatchObject({ delivered: 0 });
    await panel.drainWakes();
    const running = await view(panel);
    const workRun = running.runs.find((run) => run.phase === "work")!;
    expect(workRun).toMatchObject({ taskId: "a", state: "starting", phase: "work" });
    expect(panel.store.db.prepare("SELECT id FROM outbox WHERE kind='work-claim' AND id=?").get(`work:${GROUP}:${workRun.runId}`)).toBeDefined();

    const paused = await command(panel, `/api/control/groups/${GROUP}/pause-dispatch`, { commandId: "accept-pause", expectedRevision: await revision(panel), payload: {} });
    expect(paused.status).toBe(200);
    expect((await view(panel)).stop).toMatchObject({ mode: "pause", state: "paused" });
    expect(panel.store.db.prepare("SELECT mode FROM stop_intents WHERE group_id=?").get(GROUP)).toMatchObject({ mode: "pause" });
    const resumed = await command(panel, `/api/control/groups/${GROUP}/resume-dispatch`, { commandId: "accept-resume", expectedRevision: await revision(panel), payload: {} });
    expect(resumed.status).toBe(202);
    expect((await view(panel)).stop).toBeNull();
    expect(panel.store.db.prepare("SELECT mode FROM stop_intents WHERE group_id=?").get(GROUP)).toBeUndefined();

    const stopped = await command(panel, `/api/control/groups/${GROUP}/handoff-stop`, { commandId: "accept-handoff", expectedRevision: await revision(panel), payload: {} });
    expect(stopped.status).toBe(200);
    expect(["handoff-stopped", "handoff-requested", "stop-requested"]).toContain((commandSuccessSchema.parse(stopped.body).result as { kind: string }).kind);
    const handingOff = await view(panel);
    expect(handingOff.stop?.mode).toBe("handoff");
    expect(panel.store.db.prepare("SELECT mode FROM stop_intents WHERE group_id=?").get(GROUP)).toMatchObject({ mode: "handoff" });

    await settleRecoverableWork(panel, workRun.runId, "cp-a-1");
    const recovered = await view(panel);
    expect(recovered.summary.stopState).toBe("handoff-complete");
    expect(recovered.checkpoints.map((row) => row.checkpointId)).toEqual(["cp-a-1"]);
    expect(recovered.runs.find((run) => run.runId === workRun.runId)).toMatchObject({ state: "settled-recoverable" });

    const continued = await command(panel, `/api/control/groups/${GROUP}/resume-from-handoff`, {
      commandId: "accept-continue", expectedRevision: await revision(panel),
      payload: { selections: [{ taskId: "a", predecessorRunId: workRun.runId, checkpointId: "cp-a-1" }] },
    });
    expect(continued.status).toBe(200);
    expect(commandSuccessSchema.parse(continued.body).result).toMatchObject({ kind: "resumed-from-handoff", pendingRuns: [{ taskId: "a" }] });
    expect((await view(panel)).stop).toBeNull();
    await panel.drainWakes();
    const after = await view(panel);
    // The view lists runs by id, so the continuation is named by lineage, not by position.
    const continuedRuns = after.runs.filter((run) => run.phase === "work");
    expect(continuedRuns.map((run) => run.state).sort()).toEqual(["settled-recoverable", "starting"]);
    const next = continuedRuns.find((run) => run.runId !== workRun.runId)!;
    expect(next).toMatchObject({ taskId: "a", state: "starting" });
    expect(recoveryViewSchema.parse(await json(await get(panel, "/api/control/recovery"))).blockers).toEqual([]);
    await panel.close();
  }, 30_000);

  it("archives and unarchives a group over HTTP, and the summary follows (issue-fixes spec §6.3)", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-archive", paths);
    const imported = await command(panel, "/api/control/groups/import-plan", { commandId: "archive-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
    expect(imported.status).toBe(201);
    const archived = await command(panel, `/api/control/groups/${GROUP}/archive`, { commandId: "archive-1", expectedRevision: await revision(panel), payload: {} });
    expect(archived.status).toBe(200);
    expect(commandSuccessSchema.parse(archived.body)).toMatchObject({ verb: "archive-group", result: { kind: "archived", groupId: GROUP } });
    const summary = controlSummarySchema.parse(await json(await get(panel, "/api/control/summary")));
    expect(summary.groups.find((group) => group.groupId === GROUP)?.archived).toBe(true);
    const unarchived = await command(panel, `/api/control/groups/${GROUP}/unarchive`, { commandId: "unarchive-1", expectedRevision: await revision(panel), payload: {} });
    expect(commandSuccessSchema.parse(unarchived.body)).toMatchObject({ verb: "unarchive-group", result: { kind: "unarchived" } });
    await panel.close();
  }, 30_000);
});

describe("lost answers, restart and a second tab (task 10 step 2)", () => {
  it("answers an applied-but-lost command from the ledger, and replays the identical envelope instead of re-issuing", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-lost", paths);
    await command(panel, "/api/control/groups/import-plan", { commandId: "lost-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });

    // The browser's side of a lost response: the request committed and the answer
    // never reached `sendControlCommand`, so the id stays unresolved and is looked up.
    const envelope = { commandId: "lost-edit", expectedRevision: await revision(panel), payload: proposalEdit(1) };
    const committed = await command(panel, `/api/control/groups/${GROUP}/proposal/edit`, envelope);
    expect(committed.status).toBe(200);
    const discarded = await command(panel, `/api/control/groups/${GROUP}/proposal/edit`, envelope);
    expect(discarded).toEqual(committed);
    const lookup = await json(await get(panel, `/api/control/groups/${GROUP}/commands/lost-edit`));
    // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the lookup also
    // answering the booked request's argumentsHash (issue #149; its value is pinned in commandLedger.test.ts).
    expect(lookup).toEqual({ schema: "orca-command-lookup-v1", originalStatus: committed.status, body: committed.body, argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(panel.store.db.prepare("SELECT COUNT(*) AS n FROM commands WHERE group_id=?").get(GROUP)).toMatchObject({ n: 2 });

    // A command nobody ever answered: the lookup says so, which is what lets the
    // person issue it again under a fresh id instead of being stuck on a phantom.
    const absent = await get(panel, `/api/control/groups/${GROUP}/commands/never-sent`);
    expect(absent.status).toBe(404);
    expect(await absent.json()).toMatchObject({ error: { code: "command-result-not-found" } });
    await panel.close();
  });

  it("refuses the second of two commands naming the same revision and keeps exactly one durable effect", async () => {
    const paths = await h.workspace();
    const panel = await h.boot("epoch-tabs", paths);
    await command(panel, "/api/control/groups/import-plan", { commandId: "tabs-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
    const before = await view(panel);
    const competing = await Promise.all([
      command(panel, `/api/control/groups/${GROUP}/proposal/edit`, { commandId: "tab-a", expectedRevision: before.summary.commandRevision, payload: proposalEdit(1) }),
      command(panel, `/api/control/groups/${GROUP}/proposal/edit`, { commandId: "tab-b", expectedRevision: before.summary.commandRevision, payload: proposalEdit(2) }),
    ]);
    const statuses = competing.map((result) => result.status).sort();
    expect(statuses).toEqual([200, 409]);
    const refused = competing.find((result) => result.status === 409)!;
    expect(refused.body).toMatchObject({ error: { code: "revision-conflict" } });
    // The refusal names what to re-read against: the winner's revision, not the one it sent.
    expect((refused.body.error as { commandRevision: number }).commandRevision).toBe(before.summary.commandRevision + 1);
    const winner = competing.find((result) => result.status === 200)!;
    const after = await view(panel);
    // Exactly one durable effect: the ledger moved once and the winning edit is the visible one.
    expect(after.proposal.proposalVersion).toBe((winner.body.result as { proposalVersion: number }).proposalVersion);
    expect(after.allocations.find((row) => row.ownerKind === "goal-review")!.amount.tokens).toBe(winner.body.commandId === "tab-a" ? 1 : 2);
    expect((await revision(panel)) - before.summary.commandRevision).toBe(1);
    // Three retained rows, one applied command: the refused one is durable too, which is
    // what lets a second tab read back why its own write did not land.
    expect(panel.store.db.prepare("SELECT COUNT(*) AS n FROM commands WHERE group_id=?").get(GROUP)).toMatchObject({ n: 3 });
    expect(panel.store.db.prepare("SELECT COUNT(*) AS n FROM commands WHERE group_id=? AND original_status=409").get(GROUP)).toMatchObject({ n: 1 });
    await panel.close();
  });

  it("restarts under a new epoch, voids the cached projection, and keeps the durable group state", async () => {
    const paths = await h.workspace();
    const first = await h.boot("epoch-one", paths);
    await command(first, "/api/control/groups/import-plan", { commandId: "restart-import", expectedRevision: 0, payload: { groupId: GROUP, repoId: "repo", planId: "plan" } });
    const before = await view(first);
    const staleRevision = before.summary.commandRevision;
    await first.close();

    const second = await h.boot("epoch-two", paths);
    const summary = controlSummarySchema.parse(await json(await get(second, "/api/control/summary")));
    expect(summary).toMatchObject({ epoch: "epoch-two", resetRequired: true });
    expect(summary.groups.map((group) => group.groupId)).toEqual([GROUP]);
    const reloaded = await view(second);
    expect(reloaded.epoch).toBe("epoch-two");
    expect(reloaded.plan.planHash).toBe(before.plan.planHash);
    expect(reloaded.proposal.proposalVersion).toBe(before.proposal.proposalVersion);
    // The ledger's own revision survived the restart, so it -- not any cached view --
    // is what a new command must name: a stale one is refused, the reloaded one applies.
    const stale = await command(second, `/api/control/groups/${GROUP}/proposal/edit`, { commandId: "restart-stale", expectedRevision: staleRevision - 1, payload: proposalEdit(7) });
    expect(stale.status).toBe(409);
    expect((await view(second)).proposal.proposalVersion).toBe(before.proposal.proposalVersion);
    const replayed = await command(second, `/api/control/groups/${GROUP}/proposal/edit`, { commandId: "restart-edit", expectedRevision: staleRevision, payload: proposalEdit(7) });
    expect(replayed.status).toBe(200);
    expect((await view(second)).proposal.proposalVersion).toBe(before.proposal.proposalVersion + 1);
    // A command the browser lost across the restart is still answerable.
    const lookup = await get(second, `/api/control/groups/${GROUP}/commands/restart-import`);
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toMatchObject({ originalStatus: 201, body: { commandId: "restart-import" } });
    const recovery = recoveryViewSchema.parse(await json(await get(second, "/api/control/recovery")));
    expect(recovery.epoch).toBe("epoch-two");
    await second.close();
  });
});
