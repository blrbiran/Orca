import { describe, expect, it } from "vitest";
import { WebControlService } from "../../src/control/webService.js";
import { readBudgetProposal } from "../../src/control/queries.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { proposalEditPayloadSchema, rawAuthorityCommandSchema, setTaskLoopPayloadSchema } from "../../src/control/webProtocol.js";
import { webFixture } from "./fixtures/web.js";
import express from "express";
import { createServer } from "node:http";
import { registerControlReadRoutes, verifyControlJsonBody } from "../../src/panel/controlApi.js";

describe("proposal commands", () => {
  it("applies atomic field deltas, refunds reserve, and replays the original result", async () => {
    // Ruling (2026-11-12, tester follow-up H): 「这次批准改写所有必要的判据。」 -- a task's work tokens in the proposal ledger
    // (moved from the reserve, applied from an estimate) exist only in a group created before the follow-up G release.
    const h = await webFixture(undefined, undefined, { modelVersion: null }); try {
      const service = new WebControlService(h.deps), before = readBudgetProposal(h.store, "g");
      const operation = { target: { scope: "task" as const, taskId: "a", allocation: "work" as const, dimension: "tokens" as const }, value: 2_000_000, provenance: "human" as const };
      const command = h.command("proposal-edit", { baseProposalVersion: 1, operations: [operation] });
      const result = service.editProposal(command);
      expect(result).toMatchObject({ result: { kind: "proposal-edited", proposalVersion: 2 } });
      const after = readBudgetProposal(h.store, "g");
      expect(after.explicitUnallocatedReserve.tokens).toBe(before.explicitUnallocatedReserve.tokens! + 1_000_000);
      expect(after.allocations.find(a => a.ownerId === "a" && a.bucket === "work")!.fieldProvenance.tokens).toEqual({ provenance: "human", estimateId: null });
      expect(service.editProposal(command)).toEqual(result);
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 2, operations: [operation] }))).toMatchObject({ error: { code: "no-op-command" } });
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 2, operations: [operation, operation] }))).toMatchObject({ error: { code: "duplicate-proposal-target" } });
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [operation] }))).toMatchObject({ error: { code: "proposal-version-conflict" } });
      expect(readBudgetProposal(h.store, "g")).toEqual(after);
    } finally { await h.dispose(); }
  });
  it("checks proposal version before domain state and applies allocation plus limit atomically", async () => {
    // Ruling (2026-11-12, tester follow-up H): 「这次批准改写所有必要的判据。」 -- a task's work tokens in the proposal ledger
    // (moved from the reserve, applied from an estimate) exist only in a group created before the follow-up G release.
    const h = await webFixture(undefined, undefined, { modelVersion: null }); try {
      const service = new WebControlService(h.deps), before = readBudgetProposal(h.store, "g");
      const operation = { target: { scope: "task" as const, taskId: "a", allocation: "work" as const, dimension: "tokens" as const }, value: 9000000, provenance: "human" as const };
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [operation] }))).toMatchObject({ error: { code: "group-budget-unavailable" } });
      expect(readBudgetProposal(h.store, "g")).toEqual(before);
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [operation], proposedGroupLimit: { ...before.groupLimit, tokens: before.groupLimit.tokens! + 6000000 } }))).toMatchObject({ result: { proposalVersion: 2 } });
      const group = JSON.parse(String(h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)); group.status = "running";
      h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(group));
      expect(service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [operation] }))).toMatchObject({ error: { code: "proposal-version-conflict" } });
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the confirmation is awaited and carries the
      // previewed selectionsHash; a stale proposal version is still refused before anything else.
      expect(await service.confirm(h.command("confirm", { ...(await h.confirmPayload()), proposalVersion: 1 }))).toMatchObject({ error: { code: "proposal-version-conflict" } });
    } finally { await h.dispose(); }
  });
  // Spec 2026-12-21-retire-estimate-history-forecast-design.md D1 (「这一轮批准改写所有必要的判据」; replaces "validates
  // explicit model field provenance again at confirmation"): no estimate's suggestion is applied any more. A `model` op --
  // with or without the estimateId naming its estimate -- and set-task-loop's `workProvenance` are schema refusals, and a
  // `model` provenance an older proposal stored is an ordinary value: confirm does not look for its estimate.
  it("refuses a model provenance op by schema, and confirms a stored model provenance as an ordinary value", async () => {
    const h = await webFixture(undefined, undefined, { modelVersion: null }); try {
      const service = new WebControlService(h.deps);
      const target = { scope: "task" as const, taskId: "a", allocation: "work" as const, dimension: "tokens" as const };
      // mutation: provenance enum back to include "model" (with its estimateId) -> the raw command parses, red
      for (const op of [{ target, value: 2_000_000, provenance: "model", estimateId: "estimate-1" }, { target, value: 2_000_000, provenance: "model" }]) {
        expect(proposalEditPayloadSchema.safeParse({ baseProposalVersion: 1, operations: [op] }).success).toBe(false);
        expect(rawAuthorityCommandSchema.safeParse(h.command("proposal-edit", { baseProposalVersion: 1, operations: [op] } as never)).success).toBe(false);
        expect(() => service.editProposal(h.command("proposal-edit", { baseProposalVersion: 1, operations: [op] } as never))).toThrow();
      }
      expect(proposalEditPayloadSchema.safeParse({ baseProposalVersion: 1, operations: [{ target, value: 2_000_000, provenance: "human", estimateId: null }] }).success).toBe(false);
      expect(setTaskLoopPayloadSchema.safeParse({ baseLoopVersion: 0, plan: "implement", inputs: {}, work: { tokens: 1, activeMs: 1, attempts: 1 },
        workProvenance: { tokens: { provenance: "model", estimateId: "estimate-1" } } }).success).toBe(false);
      // An older proposal's stored `model` provenance, naming an estimate that no longer exists.
      const proposal = readBudgetProposal(h.store, "g");
      const work = proposal.allocations.find(a => a.ownerKind === "task" && a.bucket === "work")!;
      work.fieldProvenance.tokens = { provenance: "model", estimateId: "estimate-gone" };
      h.store.db.prepare("UPDATE budget_proposals SET body=? WHERE group_id='g'").run(canonicalBytes(proposal).toString("utf8"));
      expect(readBudgetProposal(h.store, "g").allocations.find(a => a.ownerKind === "task" && a.bucket === "work")!.fieldProvenance.tokens).toEqual({ provenance: "model", estimateId: "estimate-gone" });
      // mutation: confirm re-verifies model fields against their estimate again -> refused, red
      expect(await service.confirm(h.command("confirm", await h.confirmPayload()))).toMatchObject({ result: { kind: "confirmed" } });
    } finally { await h.dispose(); }
  });
  it("serves closed mutation envelopes with exact durable statuses and replay lookup", async () => {
    const h = await webFixture(); const app = express(); app.use(express.json({ verify: verifyControlJsonBody }));
    // The Web channel's login middleware sets the principal (accounts spec §3.5); here, a logged-in owner.
    app.use((_req, res, next) => { res.locals.orcaPrincipal = { kind: "user", userId: "u-owner", name: "owner", roles: ["owner"] }; next(); });
    registerControlReadRoutes(app, { store: h.store, epoch: "epoch", config: { readView: async () => ({}) } as never, service: new WebControlService(h.deps) }, "web");
    const server = createServer(app); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("address");
    const base = `http://127.0.0.1:${address.port}/api/control`;
    try {
      // Spec 2026-12-21 D1 (「这一轮批准改写所有必要的判据」): the replayed command was `estimate` (202); that route is gone,
      // so a proposal edit (200) is the one replayed and looked up.
      const review = readBudgetProposal(h.store, "g").allocations.find((a) => a.ownerKind === "goal-review")!.amount;
      const body = { commandId: "http-first-edit", expectedRevision: 1, payload: { baseProposalVersion: 1, operations: [{ target: { scope: "goal-review", dimension: "activeMs" }, value: review.activeMs + 1_000, provenance: "human" }] } };
      const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await post("/groups/g/estimates", { commandId: "http-estimate", expectedRevision: 1, payload: { proposalVersion: 1, estimatorProfileId: "all", estimatorProfileHash: h.frozen.profileHash, estimateMode: "soft" } })).status).toBe(404);
      const first = await post("/groups/g/proposal/edit", body); expect(first.status).toBe(200); const result = await first.json();
      expect((await post("/groups/g/proposal/edit", body)).status).toBe(200);
      const lookup = await (await fetch(`${base}/groups/g/commands/http-first-edit`)).json();
      // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the lookup also
      // answering the booked request's argumentsHash (issue #149; its value is pinned in commandLedger.test.ts).
      expect(lookup).toEqual({ schema: "orca-command-lookup-v1", originalStatus: 200, body: result, argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(result.actorId).toMatch(/^operator-/);
      const duplicate = { target: { scope: "goal-review", dimension: "tokens" }, value: 1, provenance: "human" };
      const rejected = await post("/groups/g/proposal/edit", { commandId: "http-duplicate", expectedRevision: 2, payload: { baseProposalVersion: 2, operations: [duplicate, duplicate] } });
      expect(rejected.status).toBe(422); expect(await rejected.json()).toMatchObject({ error: { code: "duplicate-proposal-target", retryable: false } });
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the confirm envelope carries the previewed
      // selectionsHash; the panel operator was given the fixture operator's preferences, so the hash is the same one.
      expect((await post("/groups/g/confirm", { commandId: "http-confirm", expectedRevision: 2, payload: await h.confirmPayload() })).status).toBe(200);
      expect((await post("/groups/g/set-limit", { commandId: "http-limit", expectedRevision: 3, payload: { limit: { ...readBudgetProposal(h.store, "g").groupLimit, tokens: 9999999 } } })).status).toBe(200);
      expect((await post("/groups/import-plan", { commandId: "http-import", expectedRevision: 0, payload: { groupId: "other", repoId: "repo", planId: "plan" } })).status).toBe(201);
      expect((await post("/groups/g/proposal/edit", { ...body, actorId: "forged" })).status).toBe(400);
      for (const raw of ['{"commandId":"x","commandId":"y","expectedRevision":4,"payload":{}}', '{broken', '{"commandId":"x","expectedRevision":-0,"payload":{}}', '{"commandId":"\\ud800","expectedRevision":4,"payload":{}}']) {
        const response = await fetch(`${base}/groups/g/confirm`, { method: "POST", headers: { "content-type": "application/json" }, body: raw });
        expect(response.status).toBe(400); expect(await response.json()).toMatchObject({ error: { retryable: false } });
      }
      expect(h.accept).not.toHaveBeenCalled();
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); await h.dispose(); }
  });
});
