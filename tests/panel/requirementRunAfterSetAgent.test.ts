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
import { loadScaledMs } from "../helpers/loadScale.js";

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
      // Tester #766: the group keeps no list of replaced slots, so a group whose agent was changed before #604 reads the same.
      expect(readRequirementGroup(x.store, "r").requirement).not.toHaveProperty("priorAgentSlots");
      // Still a guard (criterion changed with #766, human-approved 2026-12-23): an ACTIVE call must hold the current slot.
      // mutation: drop the active check -> the entry reads, red
      const row = x.store.db.prepare("SELECT body FROM runs WHERE id=?").get(runId) as { body: string };
      x.store.db.prepare("UPDATE runs SET active=1, body=json_set(body,'$.state','accepted') WHERE id=?").run(runId);
      expect(readRunEntry(x.store, "e", runId)).toMatchObject({ unreadable: { runId, reason: `run-requirement-agent:${runId}` } });
      x.store.db.prepare("UPDATE runs SET active=0, body=? WHERE id=?").run(row.body, runId);
      expect(readRunEntry(x.store, "e", runId)).toHaveProperty("run");
      // And a settled call bound to another profile is not this requirement's, whatever its agent.
      const body = JSON.parse(row.body);
      body.executionProfile = { ...body.executionProfile, profileId: "never-bound" };
      x.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(body), runId);
      expect(readRunEntry(x.store, "e", runId)).toMatchObject({ unreadable: { runId, reason: `run-requirement-agent:${runId}` } });
    } finally { await x.dispose(); }
  }, loadScaledMs(30_000));
});
