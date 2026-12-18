import { readFile, writeFile } from "node:fs/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import { flagDecision } from "../../src/control/flaggedDecisions.js";
import { readOnlySnapshot } from "../../src/control/store.js";
import type { ControlSummaryV1, GroupSummaryV1 } from "../../src/control/webProtocol.js";
import { parseHistoryQuery, readGroupHistory } from "../../src/panel/controlHistory.js";
import { readControlOverview } from "../../src/panel/controlOverview.js";
import { readControlSummary, readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { command, createHarness, get, type Panel } from "./fixtures/controlPanel.js";

const harness = createHarness();
const { seedZeroQuestion } = createOverviewFixtures(harness);
const at = "2026-12-06T00:00:00.000Z";
const epoch = "history-facts";
const tasks = { kind: "terminal", surface: "tasks" } as const;
const requirements = { kind: "terminal", surface: "requirements" } as const;
type Overview = ReturnType<typeof readControlOverview>;
type History = ReturnType<typeof readGroupHistory>;
let panel: Panel;

afterAll(() => harness.dispose());

async function readRoute<T>(path: string): Promise<T> {
  const response = await get(panel, `/api/control/${path}`);
  const body: unknown = await response.json();
  expect(response.status, `${path}: ${JSON.stringify(body)}`).toBe(200);
  return body as T;
}

function readHistory(query: Record<string, string> = tasks) {
  return readRoute<History>(`group-history?${new URLSearchParams(query)}`);
}

function facts({ groups, unreadable = [] }: Pick<ControlSummaryV1, "groups" | "unreadable">) {
  return {
    groups: groups.map(({ groupId, repoId, archiveKind, requirement }) => [groupId, repoId, archiveKind ?? null, requirement !== undefined]),
    unreadable,
  };
}

function issue(groupId: string, reason: string, requirement: boolean | null) {
  return { groupId, reason, requirement };
}

function cardFor(groups: GroupSummaryV1[], groupId: string) {
  return groups.find(group => group.groupId === groupId);
}

beforeAll(async () => {
  const paths = await harness.workspace();
  panel = await harness.boot(epoch, paths);
  const { store } = panel;
  async function importGroup(groupId: string) {
    const result = await command(panel, "/api/control/groups/import-plan", {
      commandId: `import-${groupId}`, expectedRevision: 0, payload: { groupId, repoId: "repo", planId: "plan" },
    });
    expect(result.body).toMatchObject({ result: { groupId } });
  }
  for (const id of ["Z-plan", "bad-proposal", "open-run", "repo-mismatch"]) await importGroup(id);
  // Use distinct plan and original-contract hashes to keep these damage cases independent.
  const plan = JSON.parse(await readFile(paths.planPath, "utf8"));
  plan.goal = "Only this archived plan row will be damaged";
  await writeFile(paths.planPath, JSON.stringify(plan));
  await importGroup("bad-entry");
  const contractPath = plan.tasks[0].contract as string;
  const contract = JSON.parse(await readFile(contractPath, "utf8"));
  contract.objective.goal = "Only this contract will lose its canonical bytes";
  await writeFile(contractPath, JSON.stringify(contract));
  await importGroup("bad-plan");

  for (const id of ["a-req", "bad-json", "bad-mark", "bad-run-owner", "flow-child", "flow-parent", "open-integration", "open-req"]) {
    seedZeroQuestion(panel, id);
  }
  const groupField = store.db.prepare("UPDATE groups SET body=json_set(body,?,json(?)) WHERE id=?");
  const set = (id: string, field: string, value: unknown) => groupField.run(`$.${field}`, JSON.stringify(value), id);
  const archived = { actor: "fixture", at: 1 };
  store.transaction(() => {
    for (const id of ["Z-plan", "bad-entry", "bad-json", "bad-mark", "bad-plan", "bad-proposal", "bad-run-owner", "flow-child", "repo-mismatch"]) set(id, "archived", archived);
    set("a-req", "archived", { ...archived, kind: "closed" });
    set("a-req", "requirement.repoId", "other");
    store.db.prepare(`UPDATE groups SET body=json_set(body,'$.requirement',json((SELECT json_extract(body,'$.requirement')
      FROM groups WHERE id='open-req'))) WHERE id='repo-mismatch'`).run();
    set("flow-child", "flow", { role: "child" });
    set("flow-parent", "flow", { role: "parent" });
    store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('misowned-run','bad-run-owner','clarify',1,0,'{}')").run();
    store.db.prepare(`INSERT INTO recovery_blockers(id,group_id,run_id,scope,code,body) VALUES
      ('run-blocker','bad-run-owner','misowned-run','run','fixture-blocked','{"evidenceIds":[]}'),
      ('global-blocker',NULL,NULL,'global','fixture-global','{"evidenceIds":[]}')`).run();
    flagDecision(store, { decisionId: "cross-group-finding", groupId: "open-req", runId: null, source: "model-review",
      involvedGroupIds: ["open-req", "Z-plan"], reason: "fixture finding", evidence: [], by: "fixture", at });
  });
  const healthy = await readHistory();
  expect(healthy.groups.map(group => group.groupId)).toEqual(["Z-plan", "a-req", "bad-entry", "bad-json", "bad-mark", "bad-plan", "bad-proposal", "bad-run-owner", "repo-mismatch"]);
  expect(healthy.unreadable).toEqual([]);

  // Each fault has its own owner row. Only the JSON and mark faults destroy terminal candidacy.
  store.transaction(() => {
    store.db.prepare("UPDATE groups SET body='{' WHERE id='bad-json'").run();
    set("bad-mark", "archived", 42);
    set("repo-mismatch", "requirement.repoId", "other");
    set("open-integration", "integration", 42);
    store.db.prepare(`UPDATE execution_snapshots SET body='{' WHERE hash=(SELECT json_extract(body,'$.planHash')
      FROM groups WHERE id='bad-entry')`).run();
    store.db.prepare(`UPDATE execution_snapshots SET body=body||' ' WHERE hash=(SELECT json_extract(s.body,'$.tasks[0].originalContractHash')
      FROM execution_snapshots s JOIN groups g ON s.hash=json_extract(g.body,'$.planHash') WHERE g.id='bad-plan')`).run();
    store.db.prepare("UPDATE budget_proposals SET body=body||' ' WHERE group_id='bad-proposal'").run();
    store.db.prepare("UPDATE runs SET group_id='flow-child' WHERE id='misowned-run'").run();
    // Plain plan cards contain this row. Overview strictly checks run JSON on an open group.
    const insertRun = store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,'a',1,0,'{')");
    insertRun.run("historical-run", "Z-plan");
    insertRun.run("open-bad-run", "open-run");
  });
});

const jsonIssue = issue("bad-json", "group-body-invalid", null);
const markIssue = issue("bad-mark", "group-archived-invalid", true);
const entryIssue = issue("bad-entry", "recovery-blocked", false);
const planIssue = issue("bad-plan", "recovery-blocked", false);
const proposalIssue = issue("bad-proposal", "proposal-noncanonical", false);
const runOwnerIssue = issue("bad-run-owner", "recovery-blocker-run-owner", true);
const mismatchIssue = issue("repo-mismatch", "group-summary:repository-mismatch", true);
const terminalDiagnostics = [entryIssue, planIssue, proposalIssue, runOwnerIssue, mismatchIssue];
const planFact = ["Z-plan", "repo", "archived", false];
const requirementFact = ["a-req", "other", "closed", true];

it("matches V1 and history on a single frozen store while keeping open and Flow membership distinct", async () => {
  const { store } = panel;
  const defaults = panel.service.deps.defaults();
  const snapshot = readOnlySnapshot(store, () => {
    const cache = new Map();
    const summary = readControlSummary(store, epoch, null, false, cache);
    const open = readOpenGroupSummary(store, epoch, null, new Map());
    const overview = readControlOverview(store, epoch, null, undefined, defaults);
    const history = readGroupHistory(store, epoch, parseHistoryQuery(tasks));
    return { summary, open: open.summary, overview, history };
  });
  const summary = await readRoute<ControlSummaryV1>("summary");
  const groups = await readRoute<ControlSummaryV1>("groups");
  const open = await readRoute<ControlSummaryV1>("open-groups");
  const history = await readHistory();
  const overview = await readRoute<Overview>("overview");
  expect([summary, groups, open, history, overview].map(view => view.changeSeq)).toEqual(Array(5).fill(snapshot.summary.changeSeq));
  const live = [["open-integration", "repo", null, true], ["open-req", "repo", null, true], ["open-run", "repo", null, false]];
  const allFacts = { groups: [planFact, requirementFact, ...live], unreadable: [entryIssue, jsonIssue, markIssue, planIssue, proposalIssue, runOwnerIssue, mismatchIssue] };
  expect(facts(snapshot.summary)).toEqual(allFacts);
  expect(facts(summary)).toEqual(allFacts);
  expect(facts(groups)).toEqual(allFacts);
  const openFacts = { groups: live, unreadable: [jsonIssue, markIssue] };
  expect(facts(snapshot.open)).toEqual(openFacts);
  expect(facts(open)).toEqual(openFacts);
  expect(facts(snapshot.history)).toEqual({ groups: [planFact, requirementFact], unreadable: terminalDiagnostics });
  expect(history).toEqual(snapshot.history);
  expect(history).toMatchObject({ nextCursor: null, resetRequired: false });
  expect(overview).toEqual(snapshot.overview);
  expect(overview.groups.map(group => group.groupId)).toEqual(["open-req"]);
  expect(overview.issues).toEqual([
    { groupId: "bad-json", repoId: null, reason: "group-body-invalid" },
    { groupId: "bad-mark", repoId: null, reason: "group-archived-invalid" },
    { groupId: "open-integration", repoId: "repo", reason: "group-integration-invalid" },
    { groupId: "open-run", repoId: null, reason: "run-invalid:open-bad-run" },
  ]);
  expect(overview.steps.filter(step => step.groupId === null)).toMatchObject([
    { kind: "recovery-review", groupId: null, repoId: null, reason: "fixture-global" },
  ]);
});

// Ruling (2026-12-18 session, #716; human 「这一轮批准改写所有必要的判据」): a project filter now skips another project's
// terminal group before deriving it, by the owner Tasks' history uses (taskHistoryOwner). So an unreadable group whose
// body names its project (bad-entry, bad-plan, bad-proposal, bad-run-owner: "repo") is reported in that project only;
// only one whose owner cannot be established (repo-mismatch: plan and requirement disagree) stays in every project.
// Before, every diagnostic was listed under every project filter, and every project's groups were derived to find them.
it("filters readable cards by kind, surface and project, and attributes a diagnostic to the project its body names", async () => {
  expect(facts(await readHistory({ ...tasks, kind: "archived", repoId: "repo" }))).toEqual({ groups: [planFact], unreadable: terminalDiagnostics });
  expect(facts(await readHistory({ ...tasks, kind: "closed", repoId: "repo" }))).toEqual({ groups: [], unreadable: [] });
  expect(facts(await readHistory({ ...tasks, repoId: "other" }))).toEqual({ groups: [requirementFact], unreadable: [mismatchIssue] });
  expect(facts(await readHistory({ ...requirements, repoId: "other" }))).toEqual({ groups: [requirementFact], unreadable: [mismatchIssue] });
  expect(facts(await readHistory({ ...requirements, repoId: "repo" }))).toEqual({ groups: [], unreadable: [runOwnerIssue, mismatchIssue] });
});

it("observes a real ratification on a terminal card with no logical reset of facts or diagnostics", async () => {
  const scopes = [tasks, { ...tasks, repoId: "repo" }, { ...tasks, repoId: "other" }, requirements];
  const read = async () => ({
    summary: await readRoute<ControlSummaryV1>("summary"),
    open: await readRoute<ControlSummaryV1>("open-groups"),
    overview: await readRoute<Overview>("overview"),
    history: await Promise.all(scopes.map(query => readHistory(query))),
  });
  const stable = ({ summary, open, overview, history }: Awaited<ReturnType<typeof read>>) => ({
    summary: facts(summary), open: facts(open), overview: { ...facts(overview), issues: overview.issues }, history: history.map(facts),
  });
  const before = await read();
  expect(cardFor(before.history[0]!.groups, "Z-plan")?.card?.reviewFindings).toEqual({ major: 1, minor: 0 });
  const result = await command(panel, "/api/control/groups/open-req/decisions/ratify", {
    commandId: "ratify-history-finding", expectedRevision: 1, payload: { decisionId: "cross-group-finding" },
  });
  expect(result).toMatchObject({ status: 200, body: { result: { kind: "flagged-decision-ratified" } } });
  const after = await read();
  expect(cardFor(after.history[0]!.groups, "Z-plan")?.card).toBeDefined();
  expect(cardFor(after.history[0]!.groups, "Z-plan")?.card?.reviewFindings).toBeUndefined();
  // The panel command journals the flag's open owner. The indirectly affected terminal card is absent from the delta.
  expect(after.summary.changeSeq).toBe(before.summary.changeSeq + 1);
  const delta = await readRoute<ControlSummaryV1>(`summary?sinceChangeSeq=${before.summary.changeSeq}`);
  expect(delta.groups.map(group => group.groupId)).toEqual(["open-req"]);
  expect(delta.unreadable ?? []).toEqual([]);
  // The logical oracle compares the facts a future token would protect. No continuation is used here.
  expect(stable(after)).toEqual(stable(before));
});
