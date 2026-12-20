// CLI v2 plan Task 4 (spec §4 "arguments instead of payloads", §6.2, §14 R1, R2): the CLI fills every pin from a read made
// in the same invocation, sends the revision it read unless --if-revision says otherwise, and on an uncertain outcome its
// --json envelope carries the exact request it sent.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { H, world } from "./fixtures/world.js";

useFakePanels();

const loopFile = (() => {
  const dir = mkdtempSync(join(tmpdir(), "loop-"));
  const file = join(dir, "loop.json");
  writeFileSync(file, JSON.stringify({ plan: "standard", inputs: { goal: "g", successCondition: "s", targetPaths: ["src"], checks: ["npm test"], nonGoals: [], relevantDocs: [], protectedPaths: [], maxFilesTouched: null }, work: { tokens: 500, activeMs: 600, attempts: 3 } }));
  return file;
})();
const PROFILES = { estimator: "est-1", worker: "est-1", handoff: "est-1", goalReview: "est-1" };
const HASHES = { estimator: H.est, worker: H.est, handoff: H.est, goalReview: H.est };
const CONFIRM = { planHash: H.plan, proposalVersion: 3, budgetMode: "soft", profileIds: PROFILES, profileHashes: HASHES, contextPolicy: { handoffAtContextTokens: null }, selectionsHash: H.sel };

/** argv → the one POST it must make: route, expectedRevision, payload (spec §4 table, plan "Control verbs → commands"). */
const MAPPINGS: Array<[string[], string, number, unknown]> = [
  [["group", "start", "g-alpha"], "groups/g-alpha/start", 5, {}],
  [["group", "pause", "g-al"], "groups/g-alpha/pause-dispatch", 5, {}],
  [["group", "resume", "g-alpha"], "groups/g-alpha/resume-dispatch", 5, {}],
  [["group", "stop-handoff", "g-alpha"], "groups/g-alpha/handoff-stop", 5, {}],
  [["group", "stop-handoff", "g-alpha", "--deadline", "2026-10-22T10:00:00.000Z"], "groups/g-alpha/handoff-stop", 5, { handoffDeadlineAt: "2026-10-22T10:00:00.000Z" }],
  [["group", "resume-handoff", "g-alpha"], "groups/g-alpha/resume-from-handoff", 5, { selections: [] }],
  [["group", "resume-handoff", "g-alpha", "--continue", "t1"], "groups/g-alpha/resume-from-handoff", 5, { selections: [{ taskId: "t1", predecessorRunId: "run-1", checkpointId: "cp-1" }] }],
  [["group", "archive", "g-alpha"], "groups/g-alpha/archive", 5, {}],
  [["group", "unarchive", "g-alpha"], "groups/g-alpha/unarchive", 5, {}],
  [["group", "estimate", "g-alpha"], "groups/g-alpha/estimates", 5, { proposalVersion: 3, estimatorProfileId: "est-1", estimatorProfileHash: H.est, estimateMode: "soft" }],
  [["group", "confirm", "g-alpha"], "groups/g-alpha/confirm", 5, CONFIRM],
  [["group", "confirm", "g-alpha", "--hold"], "groups/g-alpha/confirm", 5, { ...CONFIRM, hold: true }],
  // Tester #479: a person accepts a limit below the goal-review and handoff allocations.
  [["group", "confirm", "g-alpha", "--accept-shortfall"], "groups/g-alpha/confirm", 5, { ...CONFIRM, acceptShortfall: true }],
  [["group", "confirm", "g-alpha", "--worker-profile", "work-1", "--handoff-at-context-tokens", "90000"], "groups/g-alpha/confirm", 5,
    { ...CONFIRM, profileIds: { ...PROFILES, worker: "work-1" }, profileHashes: { ...HASHES, worker: H.work }, contextPolicy: { handoffAtContextTokens: 90000 } }],
  [["group", "set-limit", "g-alpha", "--limit", "{\"tokens\":9,\"activeMs\":1,\"attempts\":1,\"sessions\":1}"], "groups/g-alpha/set-limit", 5, { limit: { tokens: 9, activeMs: 1, attempts: 1, sessions: 1 } }],
  [["group", "set-integration", "g-alpha", "--delivery", "keep"], "groups/g-alpha/integration", 5, { integration: { delivery: "keep" } }],
  [["group", "set-integration", "g-alpha", "--delivery", "local", "--trigger", "group", "--method", "merge", "--target", "main"], "groups/g-alpha/integration", 5,
    { integration: { delivery: "local", trigger: "group", method: "merge", target: "main" } }],
  [["group", "retry-integration", "g-alpha"], "groups/g-alpha/integration/retry", 5, {}],
  [["group", "resolve-integration", "g-alpha"], "groups/g-alpha/integration/resolve", 5, {}],
  [["group", "depend", "g-alpha", "--on", "g-beta"], "groups/g-alpha/dependencies/add", 5, { dependsOn: "g-beta" }],
  [["group", "undepend", "g-alpha", "--on", "g-be"], "groups/g-alpha/dependencies/remove", 5, { dependsOn: "g-beta" }],
  [["group", "import", "plan-a", "--group", "g-new"], "groups/import-plan", 0, { groupId: "g-new", repoId: "repo-1", planId: "plan-a" }],
  [["requirement", "open", "--idea", "build a thing", "--group", "g-new"], "requirements", 0, { groupId: "g-new", repoId: "repo-1", idea: "build a thing" }],
  [["requirement", "answer", "g-alpha", "--answer", "R2.Q1", "--answer", "R2.Q2=my answer", "--glossary", "G1=accept", "--adr", "A1=reject"], "groups/g-alpha/requirement/answer", 5,
    { roundNo: 2, answers: [{ id: "R2.Q1", kind: "recommended" }, { id: "R2.Q2", kind: "text", text: "my answer" }], glossaryDecisions: [{ id: "G1", accept: true }], adrDecisions: [{ id: "A1", accept: false }] }],
  [["requirement", "consensus", "g-alpha"], "groups/g-alpha/requirement/consensus", 5, { roundNo: 2 }],
  [["requirement", "continue", "g-alpha"], "groups/g-alpha/requirement/clarify-more", 5, { roundNo: 2 }],
  [["requirement", "feedback", "g-alpha", "--text", "split it"], "groups/g-alpha/requirement/feedback", 5, { draftNo: 1, feedback: "split it" }],
  [["requirement", "accept", "g-alpha"], "groups/g-alpha/requirement/accept", 5, { draftNo: 1, draftHash: H.draft }],
  // Tester follow-up K: the two draft hints a person applies, against the latest draft's hash.
  // mutation: send the edit without draftHash -> red
  [["requirement", "apply-parallel", "g-alpha"], "groups/g-alpha/requirement/edit", 5, { draftNo: 1, draftHash: H.draft, edit: { kind: "apply-parallel-candidates" } }],
  [["requirement", "add-implied-path", "g-alpha", "--task", "cli", "--path", "README.md"], "groups/g-alpha/requirement/edit", 5,
    { draftNo: 1, draftHash: H.draft, edit: { kind: "add-implied-path", taskId: "cli", path: "README.md" } }],
  // Tester #380: drop one target path of one task, against the latest draft's hash.
  // mutation: send --task as the path -> red
  [["requirement", "drop-path", "g-alpha", "--task", "cli", "--path", "src/other.js"], "groups/g-alpha/requirement/edit", 5,
    { draftNo: 1, draftHash: H.draft, edit: { kind: "drop-target-path", taskId: "cli", path: "src/other.js" } }],
  [["requirement", "classify", "g-alpha", "--scope", "medium", "--clarity", "fair"], "groups/g-alpha/requirement/classify", 5, { scope: "medium", clarity: "fair" }],
  [["task", "retry", "g-alpha", "t1"], "groups/g-alpha/retry-task", 5, { taskId: "t1", runId: "run-1" }],
  [["task", "retry", "g-alpha", "t1", "--allow-observed-paths"], "groups/g-alpha/retry-task", 5, { taskId: "t1", runId: "run-1", allowObservedPaths: true }],
  // Off-plan writes W4 (#346, plan Task 6): the retry a parallel-claim stop names.
  [["task", "retry", "g-alpha", "t1", "--after", "t2"], "groups/g-alpha/retry-task", 5, { taskId: "t1", runId: "run-1", after: "t2" }],
  [["task", "continue", "g-alpha", "t1"], "groups/g-alpha/tasks/t1/continue", 5, { predecessorRunId: "run-1", checkpointId: "cp-1" }],
  // #226 (ii): a note for the continued run; scope next-attempt unless --note-scope says otherwise.
  [["task", "continue", "g-alpha", "t1", "--note", "use the fixture in test/data"], "groups/g-alpha/tasks/t1/continue", 5,
    { predecessorRunId: "run-1", checkpointId: "cp-1", operatorNote: { text: "use the fixture in test/data", scope: "next-attempt" } }],
  [["group", "resume-handoff", "g-alpha", "--continue", "t1", "--note", "n", "--note-scope", "remaining-attempts"], "groups/g-alpha/resume-from-handoff", 5,
    { selections: [{ taskId: "t1", predecessorRunId: "run-1", checkpointId: "cp-1", operatorNote: { text: "n", scope: "remaining-attempts" } }] }],
  [["task", "set-loop", "g-alpha", "t1", "--file", loopFile], "groups/g-alpha/tasks/t1/loop", 5,
    { baseLoopVersion: 4, plan: "standard", inputs: { goal: "g", successCondition: "s", targetPaths: ["src"], checks: ["npm test"], nonGoals: [], relevantDocs: [], protectedPaths: [], maxFilesTouched: null }, work: { tokens: 500, activeMs: 600, attempts: 3 } }],
  [["task", "set-labels", "g-alpha", "t1", "--label", "area:cli", "--label", "kind:bug"], "groups/g-alpha/tasks/t1/labels", 5, { labels: ["area:cli", "kind:bug"], baseLabelsVersion: 2 }],
  [["task", "set-labels", "g-alpha", "t1", "--clear"], "groups/g-alpha/tasks/t1/labels", 5, { labels: null, baseLabelsVersion: 2 }],
  [["task", "verify-saved-result", "g-alpha", "t1"], "groups/g-alpha/tasks/t1/verify-saved-result", 5, { sourceRunId: "run-0", sourceAttempt: 1, capsuleHash: H.capsule }],
  [["task", "verify-saved-result", "g-alpha", "t1", "--work", '{"tokens":50000,"attempts":1}'], "groups/g-alpha/tasks/t1/verify-saved-result", 5,
    { sourceRunId: "run-0", sourceAttempt: 1, capsuleHash: H.capsule, work: { tokens: 50000, attempts: 1 } }],
  [["task", "settle-usage", "g-alpha", "t1", "--acknowledge", "charge-remaining-grant"], "groups/g-alpha/settle-unknown-usage", 5,
    { taskId: "t1", runId: "run-1", generation: 3, acknowledge: "charge-remaining-grant" }],
  // Tester follow-up F §2 (#116): the observed-floor form passes through unchanged.
  [["task", "settle-usage", "g-alpha", "t1", "--acknowledge", "charge-observed-floor"], "groups/g-alpha/settle-unknown-usage", 5,
    { taskId: "t1", runId: "run-1", generation: 3, acknowledge: "charge-observed-floor" }],
  // Stuck-runs spec 2026-11-17 S2: a person abandons a running attempt; the group is resolved, the run and note pass through.
  [["run", "abandon", "g-al", "--run", "run-1", "--note", "cannot succeed"], "groups/g-alpha/abandon-run", 5, { runId: "run-1", note: "cannot succeed" }],
  // Pre-existing failures spec L2 (#341): a person's answer to a problem row; the command and the answer pass through.
  [["group", "preexisting-failure", "g-al", "--command", "npm test", "--answer", "relative"], "groups/g-alpha/preexisting-failure", 5, { command: "npm test", answer: "relative" }],
];

describe("requirement, group and task commands: route and payload (spec §4)", () => {
  it.each(MAPPINGS)("orca %j sends one POST %s at revision %i", async (argv, path, revision, payload) => {
    const w = await world();
    const out = await cli([...argv, "--json"], w.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    const posts = w.posts();
    expect(posts).toHaveLength(1);
    expect({ path: posts[0]!.path, expectedRevision: posts[0]!.expectedRevision, payload: posts[0]!.payload }).toEqual({ path, expectedRevision: revision, payload });
    expect(posts[0]!.commandId).toMatch(/^cli-[0-9a-f-]{36}$/);
    expect(out.json()).toMatchObject({ status: 200, commandId: posts[0]!.commandId });
  });
});

// Review M4 (session b37f7ce9): the MCP server runs the CLI in-process as client mcp[:<name>]; its command ids say so.
describe("the command id's prefix names the entry", () => {
  it("mcp- under client mcp:<name> and mcp, cli- under the CLI's own client", async () => {
    const ids: string[] = [];
    for (const client of ["mcp:orca-test", "mcp", "cli"]) {
      const w = await world();
      expect((await cli(["group", "start", "g-alpha", "--json"], w.dir, { client })).code).toBe(0);
      ids.push(w.posts()[0]!.commandId);
    }
    // Mutation "always cli-" -> red.
    expect(ids.map((id) => id.replace(/-[0-9a-f-]{36}$/, ""))).toEqual(["mcp", "mcp", "cli"]);
  });
});

describe("the revision (spec §6.2)", () => {
  it("group start sends the revision it just read", async () => {
    const w = await world({ revision: 11 });
    expect((await cli(["group", "start", "g-alpha"], w.dir)).code).toBe(0);
    expect(w.posts()[0]!.expectedRevision).toBe(11);
  });

  it("--if-revision 3 against revision 5: sent as 3, the panel answers revision-conflict, exit 2, the body names currentRevision", async () => {
    const w = await world({ revision: 5 });
    const out = await cli(["group", "start", "g-alpha", "--if-revision", "3", "--json"], w.dir);
    expect(w.posts()[0]!.expectedRevision).toBe(3);
    expect(out.code).toBe(2);
    expect(out.json().body).toMatchObject({ error: { code: "revision-conflict" }, currentRevision: 5 });
  });

  it("--command-id is used for the new request", async () => {
    const w = await world();
    await cli(["group", "start", "g-alpha", "--command-id", "mine-1"], w.dir);
    expect(w.posts()[0]!.commandId).toBe("mine-1");
  });
});

describe("pins come from a read made in this invocation (spec §4)", () => {
  it("a change between two invocations reaches the second one's pins (no cache across invocations)", async () => {
    const w = await world();
    await cli(["task", "retry", "g-alpha", "t1"], w.dir);
    await cli(["task", "set-loop", "g-alpha", "t1", "--file", loopFile], w.dir);
    w.state.view = (await import("./fixtures/world.js")).groupView({ revision: 6, currentRunId: "run-2", loopVersion: 5 });
    await cli(["task", "retry", "g-alpha", "t1"], w.dir);
    await cli(["task", "set-loop", "g-alpha", "t1", "--file", loopFile], w.dir);
    const posts = w.posts();
    expect(posts.map((p) => [p.expectedRevision, (p.payload as { runId?: string }).runId ?? (p.payload as { baseLoopVersion: number }).baseLoopVersion]))
      .toEqual([[5, "run-1"], [5, 4], [6, "run-2"], [6, 5]]);
  });
});

describe("an uncertain outcome (spec §14 R1)", () => {
  it("a dropped connection after send: retried once with the same bytes, then the envelope carries the exact request", async () => {
    const w = await world({}, { "POST groups/g-alpha/pause-dispatch": "drop" });
    const out = await cli(["group", "pause", "g-alpha", "--json"], w.dir);
    expect(out.code).toBe(1);
    const sent = w.requests.filter((r) => r.method === "POST");
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toBe(sent[0]!.text);
    const envelope = out.json();
    expect(envelope.body.error).toMatchObject({ code: "control-socket-error", retryable: true });
    expect(envelope.request).toEqual({ route: "groups/g-alpha/pause-dispatch", expectedRevision: 5, payload: {}, commandId: envelope.commandId });
    const { route: _route, ...bytes } = envelope.request;
    expect(JSON.stringify({ commandId: bytes.commandId, expectedRevision: bytes.expectedRevision, payload: bytes.payload })).toBe(sent[0]!.text);
  });

  it("a definite answer carries no request", async () => {
    const w = await world();
    expect((await cli(["group", "start", "g-alpha", "--json"], w.dir)).json().request).toBeUndefined();
  });
});

describe("refusals made here", () => {
  it("a confirm with no resolvable selections is refused before sending", async () => {
    const w = await world({}, { "GET groups/g-alpha/agent-preview": { status: 200, body: { groupId: "g-alpha", proposalVersion: 3, selectionsHash: null } } });
    const out = await cli(["group", "confirm", "g-alpha", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "agent-selection-unresolved"]);
    expect(w.posts()).toEqual([]);
  });

  // Tester #144(b): a confirmed group got the CLI's own agent-selection-unresolved instead of the panel's no-op-command.
  it("a confirm of an already confirmed group is sent, so the panel answers it, even when the selections no longer resolve", async () => {
    const w = await world({}, {
      "GET groups/g-alpha/agent-preview": { status: 200, body: { groupId: "g-alpha", proposalVersion: 3, selectionsHash: null } },
      "POST groups/g-alpha/confirm": { status: 409, body: { error: { code: "no-op-command", message: "The command changes nothing.", retryable: false } } },
    });
    const binding = { profileId: "work-1", profileHash: H.work };
    Object.assign(w.state.view.proposal, { state: "confirmed", budgetMode: "soft", profiles: { estimator: { profileId: "est-1", profileHash: H.est }, worker: binding, handoff: binding, goalReview: binding } });
    const out = await cli(["group", "confirm", "g-alpha", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([2, "no-op-command"]);
    expect(w.posts().map((p) => p.path)).toEqual(["groups/g-alpha/confirm"]);
    // The panel's confirm payload schema takes a hash, never null; this fake panel does not check that, so it is asserted here.
    expect((w.posts()[0]!.payload as { selectionsHash: unknown }).selectionsHash).toMatch(/^[0-9a-f]{64}$/);
  });

  // Tester #344: the CLI resumes from the checkpoint the run records (a handoff checkpoint is `partial`); the fixture's
  // MAPPINGS rows above send it. A run that records none is refused here, before anything is sent.
  it("task continue refuses a run that records no checkpoint, naming it, and sends nothing", async () => {
    const w = await world({ checkpointId: null });
    const out = await cli(["task", "continue", "g-alpha", "t1", "--json"], w.dir);
    // mutation: fall back to the newest checkpoint of the run -> cp-1 posted, red
    expect([out.code, out.json().body.error.code]).toEqual([1, "checkpoint-not-found"]);
    expect(w.posts()).toEqual([]);
  });

  // Off-plan writes W4 (#346, Task 6 fix round 1, minor 7): --after is resolved as <task> is (exact id or unique prefix).
  it("task retry --after naming no task of the group is refused before sending", async () => {
    const w = await world();
    const out = await cli(["task", "retry", "g-alpha", "t1", "--after", "nope", "--json"], w.dir);
    // mutation: --after sent as given -> one POST with after "nope", red. The panel resolves the id (#732): its 404.
    expect([out.code, out.json().body.error?.code]).toEqual([2, "task-not-found"]);
    expect(w.posts()).toEqual([]);
  });

  // Stuck-runs spec 2026-11-17 S2: run abandon needs a run and a reason; neither missing nor blank is sent.
  it("run abandon with a blank note, or with no --run, is refused before sending", async () => {
    const w = await world();
    const blank = await cli(["run", "abandon", "g-alpha", "--run", "run-1", "--note", "   ", "--json"], w.dir);
    // mutation: drop the blank-note check from the abandon row's payload -> one POST, red
    expect(blank.code).toBe(1);
    const missing = await cli(["run", "abandon", "g-alpha", "--note", "why", "--json"], w.dir);
    expect(missing.code).not.toBe(0);
    expect(w.posts()).toEqual([]);
  });

  it("a task with no current run cannot be retried by the CLI's read", async () => {
    const w = await world();
    const out = await cli(["task", "retry", "g-alpha", "t2", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "task-has-no-run"]);
    expect(w.posts()).toEqual([]);
  });
});

// Issue 141 (session 3cfc2e73): group import took --project and ignored it -- the plan's (or library entry's) own
// repository decided where the group landed, and the person who named another project was not told.
describe("group import --project (issue 141)", () => {
  const TWO_PROJECTS = { "GET projects": { status: 200, body: { source: "command-line", projects: [
    { projectKey: "proj", name: "proj", path: "/repos/proj", controlRepoId: "repo-1" },
    { projectKey: "other", name: "other", path: "/repos/other", controlRepoId: "repo-2" },
  ] } }, "GET plan-library/pl-1": { status: 200, body: { entryId: "pl-1", projectId: "repo-1", head: { sha256: H.plan }, versions: [{ sha256: H.plan }] } } };

  it.each([[["plan-a"], "plan plan-a"], [["--library", "pl-1"], "library entry pl-1"]])("%j with --project naming another project is refused naming both, nothing sent", async (source, what) => {
    const w = await world({}, TWO_PROJECTS);
    const out = await cli(["group", "import", ...source, "--group", "g-new", "--project", "other", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "import-project-mismatch"]);
    for (const name of ["other", "repo-2", "repo-1", what]) expect(out.json().body.error.message).toContain(name);
    expect(w.posts()).toEqual([]);
  });

  it("--project naming the plan's own project imports as before", async () => {
    const w = await world({}, TWO_PROJECTS);
    const out = await cli(["group", "import", "plan-a", "--group", "g-new", "--project", "proj", "--json"], w.dir);
    expect(out.code, out.stdout).toBe(0);
    expect(w.posts().map((p) => p.payload)).toEqual([{ groupId: "g-new", repoId: "repo-1", planId: "plan-a" }]);
  });
});

describe("group preexisting-failure (pre-existing failures spec L2, #341)", () => {
  it("an answer other than the three is refused before sending", async () => {
    const w = await world();
    const out = await cli(["group", "preexisting-failure", "g-alpha", "--command", "npm test", "--answer", "ignore", "--json"], w.dir);
    // mutation: drop the --answer check -> one POST, red
    expect(out.code).toBe(1);
    expect(out.stdout + out.stderr).toContain("--answer wants allow-fix, relative or edit-requirement");
    expect(w.posts()).toEqual([]);
  });

  it("edit-requirement is recorded, and the next line names where the requirement is changed", async () => {
    const answered = (answer: string) => ({ status: 200, body: { schema: "orca-command-success-v1", commandId: "c", actorId: "a", verb: "answer-preexisting-failure",
      target: { kind: "group", groupId: "g-alpha" }, commandRevision: 6, projectionSeq: 1, effectivePayloadHash: "e", authorityCommandHash: "h",
      result: { kind: "preexisting-failure-answered", groupId: "g-alpha", command: "npm test", answer } } });
    const edit = await world({}, { "POST groups/g-alpha/preexisting-failure": answered("edit-requirement") });
    const out = await cli(["group", "preexisting-failure", "g-alpha", "--command", "npm test", "--answer", "edit-requirement"], edit.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    // mutation: drop the next line from the row's format -> red
    // Fix round 1 (Task 2 review I-3): the line no longer promises a change Orca cannot make to an accepted requirement.
    expect(out.stdout).toContain("next: recorded for the requirement review, which judges the work against the requirement as written; Orca cannot change an accepted requirement yet (read it: orca requirement show g-alpha)");
    const relative = await world({}, { "POST groups/g-alpha/preexisting-failure": answered("relative") });
    expect((await cli(["group", "preexisting-failure", "g-alpha", "--command", "npm test", "--answer", "relative"], relative.dir)).stdout).not.toContain("next:");
  });
});

describe("an operator note the CLI refuses before sending (#226 ii)", () => {
  it.each([
    [["task", "continue", "g-alpha", "t1", "--note-scope", "remaining-attempts"], "--note-scope goes with --note"],
    [["task", "continue", "g-alpha", "t1", "--note", "x", "--note-scope", "forever"], "--note-scope wants"],
    [["task", "continue", "g-alpha", "t1", "--note", "   "], "--note is empty"],
    [["group", "resume-handoff", "g-alpha", "--note", "x"], "--note goes with --continue"],
  ])("orca %j sends nothing", async (argv, message) => {
    const w = await world();
    const out = await cli([...argv, "--json"], w.dir);
    expect(out.code).not.toBe(0);
    expect(out.stdout + out.stderr).toContain(message);
    expect(w.posts()).toHaveLength(0);
  });
});
