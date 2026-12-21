import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { withCommandContext } from "../../src/control/commandClient.js";
import { ControlError } from "../../src/control/errors.js";
import { applyPlanLibraryCommand, type PlanLibraryCommand } from "../../src/control/planLibrary/commands.js";
import { importControlPlanAsync, type ImportCommand } from "../../src/control/planImport.js";
import { readDraft } from "../../src/control/requirementRecords.js";
import { REQUIREMENT_LIMIT_DEFAULT } from "../../src/control/requirementSchemas.js";
import type { ControlStore } from "../../src/control/store.js";
import { commandSuccessSchema } from "../../src/control/webProtocol.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";

/**
 * Session 3cfc2e73 D3 (spec 2026-11-05 §3.3, §4 criteria 14-15) made an unlimited import -- by import-plan, a schedule's
 * fire, or a requirement's accept -- skip the automatic estimate. Spec 2026-12-21-retire-estimate-history-forecast-
 * design.md D1 (「这一轮批准改写所有必要的判据」) retires the step: no import queues one, limited or not, none probes the
 * estimator, and the result names no estimate at all (a stored older result with `estimateId` and `estimateState` still
 * parses, retired.ts). Mutation for every criterion here: put the import-time estimate back for a limited import ->
 * a limited case writes an estimate row, a wake or a probe, red.
 */
const estimates = (store: ControlStore, groupId: string) => Number(store.db.prepare("SELECT COUNT(*) AS n FROM estimates WHERE group_id=?").get(groupId)!.n);
const estimateWakes = (store: ControlStore, groupId: string) => Number(store.db.prepare("SELECT COUNT(*) AS n FROM scheduler_wakes WHERE group_id=? AND kind='budget-estimate'").get(groupId)!.n);
type Answer = { result?: { kind: string; estimateId?: string | null; estimateState?: string; entryId?: string; sha256?: string }; error?: { code: string } };
/** The result names the group only: no estimateId, estimateState or estimateReasonCode key. */
const noEstimateKeys = (result: Answer["result"]) => expect(Object.keys(result ?? {}).filter((key) => key.startsWith("estimate"))).toEqual([]);
const PERSON = { client: "web", principal: "web", attribution: { by: "ana", via: "web" } };

/** The fixture's group g saved to the plan library, and import-plan from that entry (the path a schedule's fire takes). */
async function libraryWorld() {
  const f = await webFixture(profileSnapshot(), [{ taskId: "a" }], { tokenPolicy: "optional-v1" });
  const repo = join(f.root, "repo");
  const deps = { store: f.store, resolveRepository: (repoId: string) => { if (repoId !== "repo") throw new ControlError("control-target-not-allowed"); return repo; } };
  const saved = withCommandContext("save-1", PERSON, () => applyPlanLibraryCommand(deps, { schema: "orca-raw-command-v1", commandId: "save-1", actorId: "human", expectedRevision: 0,
    verb: "plan-library-save", target: { kind: "plan-library" }, payload: { source: { kind: "group", groupId: "g" }, name: "weekly" } } as PlanLibraryCommand)) as Answer;
  const libraryEntry = { entryId: saved.result!.entryId!, sha256: saved.result!.sha256! };
  const importFrom = (groupId: string, extra: Record<string, unknown>, opts: Parameters<typeof importControlPlanAsync>[2] = {}, depsExtra: Record<string, unknown> = {}) =>
    importControlPlanAsync({ ...f.deps, resolveRepository: deps.resolveRepository, ...depsExtra } as never, {
      schema: "orca-raw-command-v1", commandId: `import-${groupId}`, actorId: "human", expectedRevision: 0, verb: "import-plan",
      target: { kind: "group", groupId }, payload: { groupId, repoId: "repo", libraryEntry, ...extra },
    } as ImportCommand, opts) as Promise<Answer>;
  return { f, importFrom };
}
const parses = (answer: unknown) => commandSuccessSchema.safeParse(answer).success;

describe("criterion 14: import-plan", () => {
  it("importing into an unlimited group queues no estimate, and the result names none", async () => {
    const w = await libraryWorld(); try {
      // The fixture's own planId import (no token limit) already went this way.
      expect(w.f.imported).toMatchObject({ result: { kind: "imported" } });
      noEstimateKeys((w.f.imported as Answer).result);
      expect(estimates(w.f.store, "g")).toBe(0);
      const answer = await w.importFrom("g2", {});
      expect(answer.result).toMatchObject({ kind: "imported", groupId: "g2" });
      noEstimateKeys(answer.result);
      expect(parses(answer)).toBe(true);
      expect(estimates(w.f.store, "g2")).toBe(0);
      expect(estimateWakes(w.f.store, "g2")).toBe(0);
    } finally { await w.f.dispose(); }
  });

  it("a limited group gets none either", async () => {
    const w = await libraryWorld(); try {
      const answer = await w.importFrom("g3", { tokenLimit: 50_000_000 });
      expect(answer.result).toMatchObject({ kind: "imported", groupId: "g3" });
      noEstimateKeys(answer.result);
      expect(parses(answer)).toBe(true);
      expect(estimates(w.f.store, "g3")).toBe(0);
      expect(estimateWakes(w.f.store, "g3")).toBe(0);
    } finally { await w.f.dispose(); }
  });
});

describe("no import probes the estimator", () => {
  // Session 3cfc2e73 (R3 ledger note 3): the probe resolved a capability only the import-time estimate used.
  it("neither an unlimited nor a limited import makes an estimator probe", async () => {
    const w = await libraryWorld(); try {
      // The fixture's router is frozen: count its probes through a child object that overrides only probe.
      const router = w.f.deps.profileRouter;
      const probe = vi.fn((...args: Parameters<typeof router.probe>) => router.probe(...args));
      const profileRouter = Object.defineProperty(Object.create(router), "probe", { value: probe });
      expect((await w.importFrom("p1", {}, {}, { profileRouter })).result).toMatchObject({ kind: "imported" });
      expect((await w.importFrom("p2", { tokenLimit: 50_000_000 }, {}, { profileRouter })).result).toMatchObject({ kind: "imported" });
      expect(probe).toHaveBeenCalledTimes(0);
    } finally { await w.f.dispose(); }
  });
});

describe("criterion 15: requirement-accept and a schedule's fire", () => {
  it("a schedule-fired import queues none, limited or not", async () => {
    const w = await libraryWorld(); try {
      const origin = { origin: { kind: "schedule" as const, scheduleId: "sch-x", slot: 1234 } };
      noEstimateKeys((await w.importFrom("s1", {}, origin)).result);
      expect(estimates(w.f.store, "s1")).toBe(0);
      noEstimateKeys((await w.importFrom("s2", { tokenLimit: 50_000_000 }, origin)).result);
      expect(estimates(w.f.store, "s2")).toBe(0);
    } finally { await w.f.dispose(); }
  });

  for (const [name, tokens] of [["an unlimited requirement's accept queues none", null], ["a limited requirement's accept queues none either", 10_000_000]] as const) {
    it(name, async () => {
      const x = await requirementHarness({ answers: [{ purpose: "split", output: VALID_SPLIT }], startAt: "split", limit: { ...REQUIREMENT_LIMIT_DEFAULT, tokens } as never });
      try {
        await x.until(() => readDraft(x.store, "r", 1).state === "awaiting-review");
        // The harness seeds the historical finite-legacy authority; a requirement opened today carries an optional policy.
        x.store.db.prepare("UPDATE token_policies SET mode='optional-v1' WHERE group_id='r'").run();
        const answer = await x.service.acceptRequirementDraft(x.command("requirement-draft-accept", { draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash! }));
        expect(parses(answer)).toBe(true);
        expect((answer as Answer).result).toMatchObject({ kind: "requirement-draft-accepted" });
        noEstimateKeys((answer as Answer).result);
        expect(estimates(x.store, "r")).toBe(0);
        expect(estimateWakes(x.store, "r")).toBe(0);
      } finally { await x.dispose(); }
    });
  }
});
