// Tester #604 (round 45): after `orca requirement set-agent`, every earlier clarify/split call was checked against the
// requirement's *current* agent slot, so a call that ran (and was paid) on the previous agent made `run show` refuse it
// (`recovery-blocked: run-requirement-agent:<run>`) -- and, because the run view throws for the whole group, the group's
// every run read failed with it. A settled call keeps the agent it was frozen with; that is its history, not a mismatch.
import { describe, expect, it } from "vitest";
import type { AgentModelsView } from "../../src/control/executionPort.js";
import { readRequirementGroup } from "../../src/control/requirementRecords.js";
import { readRunEntry } from "../../src/panel/controlViews.js";
import { requirementHarness } from "../control/fixtures/requirementHarness.js";
import { ROUND_ONE } from "../control/fixtures/requirementOutputs.js";

const RENAMED = "tokenswitch/fixture-model";
const catalog = (...names: string[]): AgentModelsView => ({ installation: "codex", kind: "codex", source: "cache", observedAt: null,
  models: names.map((model) => ({ model, contextWindowTokens: 1_000_000, maxOutputTokens: 64_000, singleCallExecution: "v1-soft" as const })) });

describe("a requirement call settled before set-agent stays readable (#604)", () => {
  it("run show of the round-1 call reads its own (previous) agent after the slot was re-frozen", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    try {
      x.fake.setModels(catalog("fixture-model", RENAMED));
      await x.until(() => x.round(1).state === "awaiting-answers");
      const runId = x.runs()[0]!.runId;
      expect(await x.service.requirementSetAgent(x.command("requirement-set-agent", { agent: { agent: "codex", model: RENAMED } })))
        .toMatchObject({ result: { kind: "requirement-agent-set", restarted: null } });
      expect(readRequirementGroup(x.store, "r").requirement.agentSlot.selection.model).toBe(RENAMED);
      // mutation: compare a settled call with the current slot only -> recovery-blocked run-requirement-agent, red
      const entry = readRunEntry(x.store, "e", runId);
      expect(entry.run).toMatchObject({ runId, phase: "single-call", purpose: "clarify", agent: { model: "fixture-model" } });
      // mutation: skip recording the replaced slot -> the read above refuses, red
      expect(readRequirementGroup(x.store, "r").requirement.priorAgentSlots?.map((slot) => slot.selection.model)).toEqual(["fixture-model"]);
      // Still a guard: a settled call on an agent the requirement never had is named by its reason. Read-degrade spec
      // 2026-12-19 (human-approved rule, criterion changed): a read names it as the run's unreadable entry, no longer a 423.
      const row = x.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId) as { body: string };
      const body = JSON.parse(row.body);
      body.agent = { ...body.agent, model: "never-frozen" };
      x.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(body), runId);
      expect(readRunEntry(x.store, "e", runId)).toMatchObject({ unreadable: { runId, reason: `run-requirement-agent:${runId}` } });
    } finally { await x.dispose(); }
  }, 30_000);
});
