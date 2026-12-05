import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { sha256Canonical } from "../../src/control/canonicalJson.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { readProjectionState } from "../../src/control/projectionJournal.js";
import { classifyClarifyOutput } from "../../src/control/requirementClarify.js";
import { requirementDraftHash } from "../../src/control/requirementDraftHash.js";
import {
  newDraft, newRound, readDraft, readRequirementGroup, saveRequirementGroup, writeDraft, writeRound,
} from "../../src/control/requirementRecords.js";
import { expandSplitDraft } from "../../src/control/requirementSplit.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { commandSuccessSchema } from "../../src/control/webProtocol.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { CLASSIFICATION, ROUND_TWO, VALID_SPLIT } from "../control/fixtures/requirementOutputs.js";
import { command, createHarness, type Paths } from "./fixtures/controlPanel.js";

const harness = createHarness();
afterAll(() => harness.dispose());

const original = "req-original";
const successor = "req-successor";
const damaged = { id: "damaged", membership: "diagnostic" };
const open = { id: original, membership: "open" };
const idea = "Let people export their notes as Markdown.";
const feedback = "Keep both tasks, but revisit their ordering.";
const epoch = "requirement-membership";

const groupRow = (store: ControlStore, id: string) =>
  store.db.prepare("SELECT id, revision, projection_seq, body FROM groups WHERE id=?").get(id);
const dirty = (store: ControlStore) => store.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all();
const facts = (store: ControlStore) => store.db.prepare("SELECT id, membership FROM derived_group_membership ORDER BY id").all();
const receipt = (store: ControlStore, id: string) => store.db.prepare(
  "SELECT verb, expected_revision, original_status, command_revision, projection_seq, body_json FROM commands WHERE group_id=? AND id=?",
).get(original, id);

function committedEffects(store: ControlStore) {
  return {
    groups: store.db.prepare("SELECT * FROM groups ORDER BY id").all(),
    rounds: store.db.prepare("SELECT * FROM requirement_rounds ORDER BY group_id, step_key, exec_seq, round_no").all(),
    drafts: store.db.prepare("SELECT * FROM requirement_drafts ORDER BY group_id, draft_no").all(),
    work: store.db.prepare("SELECT * FROM work_items ORDER BY group_id, id").all(),
    wakes: store.db.prepare("SELECT * FROM scheduler_wakes ORDER BY id").all(),
    commands: store.db.prepare("SELECT * FROM commands ORDER BY group_id, id").all(),
    activity: store.db.prepare("SELECT * FROM activity ORDER BY seq").all(),
    changes: readProjectionState(store),
  };
}

function expectOpenParity(store: ControlStore, group: Record<string, unknown>) {
  let indexedReads = 0;
  const prepare = store.db.prepare.bind(store.db);
  const spy = vi.spyOn(store.db, "prepare").mockImplementation(sql => {
    const statement = prepare(sql);
    if (sql.includes("FROM main.derived_group_membership AS m")) {
      const all = statement.all.bind(statement);
      vi.spyOn(statement, "all").mockImplementation((...params) => {
        indexedReads += 1;
        return Reflect.apply(all, statement, params);
      });
    }
    return statement;
  });
  try {
    readOnlySnapshot(store, () => {
      const v1 = readOpenGroupSummary(store, epoch, null, new Map());
      expect(indexedReads, "V1 does not select indexed membership").toBe(0);
      const indexed = readOpenGroupSummary(store, epoch, null, new Map(), "verified-membership-snapshot");
      expect(indexedReads, "qualified reader selects indexed membership").toBe(1);
      expect(indexed).toEqual(v1);
      expect(indexed.groupIds).toEqual([damaged.id, group.groupId]);
      expect(indexed.summary.groups).toMatchObject([group]);
      expect(indexed.summary.unreadable).toMatchObject([{ groupId: damaged.id }]);
    });
  } finally { spy.mockRestore(); }
}

function stageReviewedSplit(store: ControlStore, paths: Paths): string {
  const group = readRequirementGroup(store, original);
  // Same answered consensus and deterministic output as requirementHarness's startAt: "split" fixture.
  // Stage the reviewed draft only. The panel's real accept route must freeze and import it.
  const classified = classifyClarifyOutput({ ...ROUND_TWO, slug: "markdown-export", classification: CLASSIFICATION },
    { roundNo: 1, requirementId: group.requirement.requirementId, earlierQuestionIds: [] });
  if (!classified.ok) throw new Error(`fixture clarification refused: ${classified.reason}`);
  const { result } = classified;
  const plan = { ...expandSplitDraft(VALID_SPLIT, { targetRepo: paths.repo, ccloopBin: paths.binary, runsDir: store.stateDir,
    groupId: original, statement: result.statement, acceptanceCriteria: result.acceptanceCriteria }) };
  const draftHash = requirementDraftHash(plan, VALID_SPLIT);
  const answeredAt = "2026-10-02T08:05:00.000Z";
  store.transaction(() => {
    writeRound(store, original, { ...newRound(1), state: "answered", result, answeredAt });
    group.requirement.slug = result.slug;
    group.requirement.consensus = { roundNo: 1, at: answeredAt, openBranches: [], openQuestions: [] };
    saveRequirementGroup(store, group);
    writeDraft(store, original, { ...newDraft(1, 0), state: "awaiting-review", output: VALID_SPLIT, plan, draftHash,
      layers: [["exporter"], ["images"]], implicitEdges: [] });
  });
  return draftHash;
}

it("qualifies requirement open, in-place acceptance and successor resplit over authenticated HTTP (#644/#646)", async () => {
  const paths = await harness.workspace();
  const stateDir = join(paths.repo, "..", "state");
  async function withOwner<T>(run: (store: ControlStore) => T): Promise<T> {
    const store = await openControlStore({ stateDir });
    try { return run(store); } finally { store.close(); }
  }
  async function qualify(step: {
    path: string; verb: string; revision: number; payload: Record<string, unknown>; status: number;
    result: Record<string, unknown>; keys: string[]; repaired: Array<{ id: string; membership: string }>;
    summary: Record<string, unknown>; inspect: (store: ControlStore) => void;
  }) {
    const request = { commandId: step.verb, expectedRevision: step.revision, payload: step.payload };
    async function post() {
      const panel = await harness.boot(epoch, paths);
      try { return await command(panel, step.path, request); } finally { await panel.close(); }
    }
    const reply = await post();
    expect(reply, JSON.stringify(reply)).toMatchObject({ status: step.status, body: {
      commandId: request.commandId, verb: step.verb, target: { kind: "group", groupId: original },
      commandRevision: step.revision + 1, result: step.result,
    } });
    const body = commandSuccessSchema.parse(reply.body);
    // Observe committed rows with a newly acquired owner before a maintenance turn can hide the dirty set.
    const committed = await withOwner(store => {
      expect(groupRow(store, original)).toMatchObject({ revision: body.commandRevision, projection_seq: body.projectionSeq });
      const booked = receipt(store, request.commandId);
      expect(booked).toMatchObject({ verb: step.verb, expected_revision: step.revision, original_status: step.status,
        command_revision: body.commandRevision, projection_seq: body.projectionSeq });
      expect(JSON.parse(String(booked?.body_json))).toEqual(reply.body);
      step.inspect(store);
      // Insert and revision/body UPDATE can both enqueue, so this qualifies the committed command as a whole.
      expect(dirty(store), `${step.verb} dirties exactly its committed targets`).toEqual(step.keys.map(id => ({ id })));
      expect(facts(store)).toEqual([damaged]);
      const effects = committedEffects(store);
      expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: step.keys.length });
      expect(dirty(store)).toEqual([]);
      expect(facts(store)).toEqual(step.repaired);
      expect(committedEffects(store)).toEqual(effects);
      expectOpenParity(store, step.summary);
      return effects;
    });
    expect(await post()).toEqual(reply);
    await withOwner(store => {
      expect(dirty(store), `${step.verb} replay leaves membership clean`).toEqual([]);
      expect(facts(store)).toEqual(step.repaired);
      expect(committedEffects(store)).toEqual(committed);
    });
  }

  await withOwner(store => {
    store.db.prepare("INSERT INTO groups(id, revision, graph_version, body) VALUES (?,0,1,?)").run(damaged.id, "{invalid");
    expect(advanceGroupMembership(store).kind).toBe("pending");
    expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: 1 });
    expect(dirty(store)).toEqual([]);
    expect(facts(store)).toEqual([damaged]);
    expect(groupRow(store, original)).toBeUndefined();
  });
  const requirementId = sha256Canonical({ groupId: original, commandId: "requirement-open" }).slice(0, 32);
  await qualify({ path: "/api/control/requirements", verb: "requirement-open", revision: 0, status: 201,
    payload: { groupId: original, repoId: "repo", idea }, result: { kind: "requirement-opened", groupId: original, requirementId, roundNo: 1 },
    keys: [original], repaired: [damaged, open],
    summary: { groupId: original, state: "clarifying", requirement: { roundNo: 1, roundState: "drafting" } },
    inspect(store) {
      expect(readRequirementGroup(store, original)).toMatchObject({ status: "clarifying", projectKey: "repo",
        requirement: { requirementId, idea, acceptedDraftNo: null } });
    },
  });

  const draftHash = await withOwner(store => {
    const hash = stageReviewedSplit(store, paths);
    expect(advanceGroupMembership(store)).toEqual({ kind: "ready", visited: 1 });
    expect(dirty(store)).toEqual([]);
    expect(facts(store)).toEqual([damaged, open]);
    expectOpenParity(store, { groupId: original, state: "clarifying", requirement: { draftNo: 1, draftState: "awaiting-review" } });
    return hash;
  });
  const path = `/api/control/groups/${original}/requirement`;
  await qualify({ path: `${path}/accept`, verb: "requirement-draft-accept", revision: 1, status: 200,
    payload: { draftNo: 1, draftHash }, result: { kind: "requirement-draft-accepted", draftNo: 1, documentSha256: expect.any(String) },
    keys: [original], repaired: [damaged, open],
    summary: { groupId: original, state: "draft", requirement: { draftNo: 1, draftState: "accepted", exportState: "pending" } },
    inspect(store) {
      const booked = JSON.parse(String(receipt(store, "requirement-draft-accept")?.body_json));
      expect(readRequirementGroup(store, original)).toMatchObject({ status: "draft", plan: { planId: "requirement-draft-1" },
        requirement: { requirementId, acceptedDraftNo: 1, document: { sha256: booked.result.documentSha256 } } });
      expect(groupRow(store, successor)).toBeUndefined();
    },
  });

  await qualify({ path: `${path}/resplit`, verb: "requirement-resplit", revision: 2, status: 200,
    payload: { newGroupId: successor, feedback }, result: { kind: "requirement-resplit", groupId: original, newGroupId: successor, draftNo: 2 },
    keys: [original, successor], repaired: [damaged, { id: original, membership: "archived" }, { id: successor, membership: "open" }],
    summary: { groupId: successor, state: "clarifying", requirement: { draftNo: 2, draftState: "drafting" } },
    inspect(store) {
      expect(readRequirementGroup(store, original)).toMatchObject({ status: "draft", archived: { at: expect.any(Number) },
        requirement: { requirementId, acceptedDraftNo: 1, resplitAs: { groupId: successor } } });
      const newRequirementId = sha256Canonical({ groupId: successor, commandId: "requirement-resplit" }).slice(0, 32);
      expect(groupRow(store, successor)).toMatchObject({ revision: 1 });
      expect(readRequirementGroup(store, successor)).toMatchObject({ status: "clarifying", projectKey: "repo",
        requirement: { requirementId: newRequirementId, idea, acceptedDraftNo: null, resplitOf: { groupId: original, draftNo: 1 } } });
      expect(readDraft(store, successor, 1)).toMatchObject({ state: "rejected", draftHash, feedback });
    },
  });
});
