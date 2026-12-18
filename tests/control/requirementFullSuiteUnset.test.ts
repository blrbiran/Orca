import { describe, expect, it } from "vitest";
import { autoConfirmBlocker, awaitingPersonConfirm } from "../../src/control/autoConfirm.js";
import { resolveGroupSelections } from "../../src/control/agentFreeze.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import type { ChecksLayer } from "../../src/control/checks/settingsSchema.js";
import { unsetNamedSuite } from "../../src/control/fullSuite.js";
import { readArchivedPlan, readBudgetProposal } from "../../src/control/queries.js";
import { readDraft, readRequirementGroup } from "../../src/control/requirementRecords.js";
import { writeRepositorySettingsBody } from "../../src/control/repositorySettingsRecord.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";

/**
 * Tester #551 (2026-12-02 round 54): a requirement can name a full suite ("npm test must pass") that no task's checks run.
 * With the project's full-suite command set, acceptance runs it; with none set, the `missing-full-suite` hint was only
 * printed by `requirement show`, acceptance ran nothing more, and an automatic confirm could start the group before a
 * person ever saw the hint. Now that case needs a person: accept and confirm are refused `requirement-full-suite-unset`
 * unless the person says `withoutFullSuite`, and Orca's automatic confirm waits (`full-suite-unset`). Orca still runs no
 * suite a person did not set (human ruling: the suite is used only once a person adopts it).
 */
const NAMES_SUITE = { statement: "Export notes.", acceptanceCriteria: [{ id: "AC1", text: "Export works." }, { id: "AC2", text: "npm test must pass." }] };
const NAMES_NOTHING = { statement: "Export notes.", acceptanceCriteria: [{ id: "AC1", text: "Export works." }, { id: "AC2", text: "Images are links." }] };
type X = Awaited<ReturnType<typeof requirementHarness>>;

async function reviewed(consensus = NAMES_SUITE): Promise<X> {
  const x = await requirementHarness({ answers: [{ purpose: "split", output: VALID_SPLIT }], startAt: "split", consensus });
  await x.until(() => readDraft(x.store, "r", 1).state === "awaiting-review");
  return x;
}
const PERSON = { client: "web", principal: "user:owner", personAuthority: true };
const accept = (x: X, extra: Record<string, unknown> = {}) => {
  const command = x.command("requirement-draft-accept", { draftNo: 1, draftHash: readDraft(x.store, "r", 1).draftHash!, ...extra }) as { commandId: string };
  return withCommandContext(command.commandId, PERSON, () => x.service.acceptRequirementDraft(command as never));
};
const setSuite = (x: X, command: string | null) => x.store.transaction(() => writeRepositorySettingsBody(x.store, "repo",
  { workspaceMode: "worktree", revision: 1, checks: { integrationCheck: { command } } satisfies ChecksLayer }));
const bodyOf = (x: X) => JSON.parse(String(x.store.db.prepare("SELECT body FROM groups WHERE id='r'").get()!.body)) as Record<string, unknown>;
/**
 * The automatic confirm's predicate reads the body it is given: this harness's group has a token limit (condition 2,
 * `limited`, would answer first), so the predicate is asked about the same draft without one -- the unlimited group a person
 * accepted that Orca would otherwise confirm and start on its own.
 */
const unlimitedBody = (x: X) => { const body = bodyOf(x); return { ...body, limit: { ...(body.limit as object), tokens: null } }; };
async function confirm(x: X, extra: Record<string, unknown> = {}) {
  const hash = x.profile.profileHash;
  const selections = await resolveGroupSelections({ store: x.store, port: x.fake.port }, "r", "human");
  return x.service.confirm(x.command("confirm", { planHash: readArchivedPlan(x.store, "r").planHash, proposalVersion: readBudgetProposal(x.store, "r").proposalVersion,
    budgetMode: "soft", profileIds: { estimator: "all", worker: "all", handoff: "all", goalReview: "all" }, profileHashes: { estimator: hash, worker: hash, handoff: hash, goalReview: hash },
    contextPolicy: { handoffAtContextTokens: null }, selectionsHash: selections.selectionsHash, ...extra }));
}

describe("a requirement naming a full suite this project has not set (#551)", () => {
  it("accept is refused requirement-full-suite-unset naming the suite; the draft stays in review", async () => {
    const x = await reviewed();
    try {
      // mutation: drop the refusal in applyRequirementDraftAccept -> accepted, red
      expect(await accept(x)).toMatchObject({ error: { code: "requirement-full-suite-unset", message: "requirement-full-suite-unset:npm test" } });
      expect(readDraft(x.store, "r", 1).state).toBe("awaiting-review");
    } finally { await x.dispose(); }
  });

  it("accepted withoutFullSuite: who said so is recorded, and Orca's automatic confirm is not held by it", async () => {
    const x = await reviewed();
    try {
      expect(await accept(x, { withoutFullSuite: true })).toMatchObject({ result: { kind: "requirement-draft-accepted" } });
      // mutation: drop the acknowledgement from the record -> no withoutFullSuite, red
      expect(readRequirementGroup(x.store, "r").requirement.namedSuite).toEqual({ command: "npm test", withoutFullSuite: { by: "human", at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) } });
      expect(unsetNamedSuite(x.store, bodyOf(x))).toBeNull();
      // The person's say-so is the decision: nothing else blocks this draft, so Orca would confirm it.
      expect(autoConfirmBlocker(x.store, unlimitedBody(x), x.service.deps.defaults())).toBeNull();
    } finally { await x.dispose(); }
  });

  it("with the project's suite set, accept and the automatic confirm are unaffected; unset later, the draft waits for a person", async () => {
    const x = await reviewed();
    try {
      setSuite(x, "npm test");
      expect(await accept(x)).toMatchObject({ result: { kind: "requirement-draft-accepted" } });
      expect(readRequirementGroup(x.store, "r").requirement.namedSuite).toEqual({ command: "npm test" });
      expect(unsetNamedSuite(x.store, bodyOf(x))).toBeNull();
      expect(autoConfirmBlocker(x.store, unlimitedBody(x), x.service.deps.defaults())).toBeNull();
      setSuite(x, null);
      expect(unsetNamedSuite(x.store, bodyOf(x))).toBe("npm test");
      // mutation: drop condition 12 from autoConfirm CHECKS -> null, red
      expect(autoConfirmBlocker(x.store, unlimitedBody(x), x.service.deps.defaults())).toEqual({ condition: 12, code: "full-suite-unset" });
      // mutation: leave full-suite-unset out of the person-confirm codes -> null, red
      expect(awaitingPersonConfirm(x.store, unlimitedBody(x), x.service.deps.defaults())).toBe("full-suite-unset");
    } finally { await x.dispose(); }
  });

  it("a person's confirm is refused requirement-full-suite-unset unless withoutFullSuite; with it, the group is confirmed", async () => {
    const x = await reviewed();
    try {
      setSuite(x, "npm test");
      await accept(x);
      setSuite(x, null);
      // mutation: drop the refusal in confirm -> confirmed, red
      expect(await confirm(x)).toMatchObject({ error: { code: "requirement-full-suite-unset", message: "requirement-full-suite-unset:npm test" } });
      expect(readBudgetProposal(x.store, "r").state).toBe("editable");
      expect(await confirm(x, { withoutFullSuite: true })).toMatchObject({ result: { kind: "confirmed" } });
      expect(readBudgetProposal(x.store, "r").state).toBe("confirmed");
    } finally { await x.dispose(); }
  });

  it("a requirement that names no suite is accepted and confirmed as before, and records nothing", async () => {
    const x = await reviewed(NAMES_NOTHING);
    try {
      expect(await accept(x)).toMatchObject({ result: { kind: "requirement-draft-accepted" } });
      // mutation: record namedSuite for every accepted draft -> key present, red
      expect(Object.hasOwn(readRequirementGroup(x.store, "r").requirement, "namedSuite")).toBe(false);
      expect(await confirm(x)).toMatchObject({ result: { kind: "confirmed" } });
    } finally { await x.dispose(); }
  });
});
