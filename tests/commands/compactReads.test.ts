// Tester #272: an agent polling a group paid for every run's whole entry (`group show --json`, ~150 KB of runs on 8 tasks
// / 29 runs). `--runs summary` keeps one compact entry per run; the default keeps the full view byte for byte.
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

/** A run entry shaped like the panel's (runViewSchema), with the bulky parts a real one carries (skills lock, settlement). */
function fullRun(n: number, taskId: string | null): Record<string, unknown> {
  const amount = { tokens: 1_000_000 + n, activeMs: 600_000, attempts: 1, sessions: 1 };
  return {
    runId: `run-${String(n).padStart(2, "0")}`, taskId, estimateId: null, generation: 1, state: n % 3 === 0 ? "blocked" : "landed", phase: "work",
    claimOrdinal: n, providerAttemptOrdinal: 1, profile: { profileId: "work-1", profileHash: "f".repeat(64) },
    agent: { installation: "codex-main", model: "gpt-5" }, used: amount, overGrant: [], grant: amount, tokenRemainingStatus: "known", remaining: amount,
    failureCode: null, blockedReason: n % 3 === 0 ? "empty-result" : null, stopReason: null, outcome: n % 3 === 0 ? "failed" : "succeeded", failureCause: null,
    continuable: false, evidenceIds: Array.from({ length: 8 }, (_, i) => `ev-${n}-${i}`),
    git: { workspaceMode: "worktree", base: "a".repeat(40), landedCommit: "b".repeat(40) },
    skills: { profile: "default", lock: Array.from({ length: 20 }, (_, i) => ({ name: `skill-${i}`, source: { name: "src", type: "git", url: "https://example.invalid/skills.git", branch: "main" }, resolved_commit: "c".repeat(40), content_md5: "d".repeat(32) })) },
    startedAt: 1_700_000_000_000 + n, endedAt: 1_700_000_100_000 + n, lastActivityAt: 1_700_000_100_000 + n, createdOrdinal: n,
  };
}

const RUNS = Array.from({ length: 29 }, (_, i) => fullRun(i + 1, `t${(i % 8) + 1}`));

describe("group show --runs summary (#272)", () => {
  it("replaces each run's whole entry with its compact one and leaves the rest of the view as it was", async () => {
    const w = await world();
    const view = { ...w.state.view, runs: RUNS };
    w.state.view = view as never;
    const full = await cli(["group", "show", "g-alpha", "--json"], w.dir);
    const summary = await cli(["group", "show", "g-alpha", "--runs", "summary", "--json"], w.dir);
    expect([full.code, summary.code], summary.stdout + summary.stderr).toEqual([0, 0]);
    // The default is the panel's body verbatim.
    expect(full.json().body).toEqual(view);
    const body = summary.json().body as Record<string, unknown> & { runs: Array<Record<string, unknown>> };
    expect(body.runs).toEqual(RUNS.map((run) => ({ runId: run.runId, taskId: run.taskId, phase: "work", state: run.state, outcome: run.outcome, blockedReason: run.blockedReason, used: run.used })));
    const { runs: _a, ...rest } = body;
    const { runs: _b, ...viewRest } = view;
    expect(rest).toEqual(viewRest);
    // Mutation "summary returns the whole entry" -> red here and above.
    expect(Buffer.byteLength(summary.stdout)).toBeLessThan(Buffer.byteLength(full.stdout) / 4);
  });

  it("a field the run does not carry stays absent, not null", async () => {
    const w = await world();
    const summary = await cli(["group", "show", "g-alpha", "--runs", "summary", "--json"], w.dir);
    expect(summary.json().body.runs).toEqual([{ runId: "run-1", taskId: "t1", state: "blocked" }]);
  });

  it("--runs full is the default; another value is refused naming the valid ones, before the panel is read", async () => {
    const w = await world();
    expect((await cli(["group", "show", "g-alpha", "--runs", "full", "--json"], w.dir)).json().body).toEqual((await cli(["group", "show", "g-alpha", "--json"], w.dir)).json().body);
    const before = w.requests.length;
    const out = await cli(["group", "show", "g-alpha", "--runs", "none", "--json"], w.dir);
    expect(out.code).toBe(1);
    expect(out.json().body.error).toMatchObject({ code: "control-cli-argument-invalid", message: '--runs wants full or summary, not "none"' });
    expect(w.requests.slice(before).map((r) => r.path)).not.toContain("groups/g-alpha");
  });
});

// Tester #272 (2): `group list --json` answered every group's whole summary; --fields keeps the named fields of each.
describe("group list --fields (#272)", () => {
  const groups = [
    { groupId: "g-alpha", repoId: "repo-1", state: "review", commandRevision: 9, goal: "ship", completion: { done: 0, total: 1 }, counts: { running: 0, blocked: 1, done: 0, idle: 0, waiting: 0 } },
    { groupId: "g-beta", repoId: "repo-2", state: "ready", commandRevision: 2, goal: "other" },
  ];
  const summary = { "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: false, groups } } };

  it("keeps groupId and the named fields of each group, and the list's own fields", async () => {
    const w = await world({}, summary);
    const out = await cli(["group", "list", "--json", "--fields", "state, completion"], w.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(out.json().body).toEqual({ schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: false, dispatchBlocked: false,
      groups: [{ groupId: "g-alpha", state: "review", completion: { done: 0, total: 1 } }, { groupId: "g-beta", state: "ready" }] });
    // One-build spec D5: `--full` (the complete legacy summary) is gone; `group show` is a group's whole view.
    expect((await cli(["group", "list", "--json", "--full"], w.dir)).code).not.toBe(0);
  });

  it("applies after --project picks the project's groups", async () => {
    const w = await world({}, summary);
    const out = await cli(["group", "list", "--project", "proj", "--json", "--fields", "repoId"], w.dir);
    expect(out.json().body.groups).toEqual([{ groupId: "g-alpha", repoId: "repo-1" }]);
  });

  it("an unknown field, an empty list, or no --json is refused before the panel is read; the refusal names the valid fields", async () => {
    const w = await world({}, summary);
    const before = w.requests.length;
    const unknown = await cli(["group", "list", "--json", "--fields", "state,id,colour"], w.dir);
    expect(unknown.code).toBe(1);
    expect(unknown.json().body.error.code).toBe("control-cli-argument-invalid");
    expect(unknown.json().body.error.message).toMatch(/^--fields: unknown fields id, colour; a group has groupId, repoId, state, .*completion/);
    const empty = await cli(["group", "list", "--json", "--fields", " , "], w.dir);
    expect(empty.json().body.error.message).toMatch(/^--fields names no field; a group has groupId/);
    const human = await cli(["group", "list", "--fields", "state"], w.dir);
    expect([human.code, human.stderr]).toEqual([1, "orca: control-cli-argument-invalid: --fields shapes the --json items: pass --json\n"]);
    expect(w.requests.slice(before).map((r) => r.path)).not.toContain("summary");
  });
});

// Tester #272 (2) rest: the default is kept (agents and the Web read the full shape); a person reading a large full view
// in text is told, in one last line, which smaller reads exist. --json and --runs summary never carry it.
describe("a large group show names the smaller reads (#272)", () => {
  const TIP = "poll with orca group brief g-alpha, and read runs with orca group show g-alpha --runs summary";
  const lastLine = (stdout: string) => stdout.trimEnd().split("\n").at(-1)!;

  it("a full view over 50 KB ends its text with the tip; the same view under --json is unchanged", async () => {
    const w = await world();
    const view = { ...w.state.view, runs: RUNS };
    w.state.view = view as never;
    expect(Buffer.byteLength(JSON.stringify(view))).toBeGreaterThan(50_000);
    const full = await cli(["group", "show", "g-alpha"], w.dir);
    expect(full.code).toBe(0);
    expect(lastLine(full.stdout)).toMatch(/^tip: this full view is \d+ KB; /);
    expect(lastLine(full.stdout).endsWith(TIP)).toBe(true);
    expect(full.stdout.split("\n").filter((line) => line.startsWith("tip: this full view"))).toHaveLength(1);
    expect((await cli(["group", "show", "g-alpha", "--json"], w.dir)).json().body).toEqual(view);
  });

  it("a small full view and a --runs summary read carry no tip", async () => {
    const small = await world();
    expect((await cli(["group", "show", "g-alpha"], small.dir)).stdout).not.toContain(TIP);
    // A view that stays over 50 KB after its runs are summarised: --runs summary is already the smaller read, so no tip.
    // mutation: the tip is armed on a summary read too -> red here
    const w = await world();
    w.state.view = { ...w.state.view, runs: RUNS, checkpoints: Array.from({ length: 400 }, (_, i) => ({ checkpointId: `cp-${i}`, runId: "run-01", state: "complete", note: "x".repeat(200) })) } as never;
    const summary = await cli(["group", "show", "g-alpha", "--runs", "summary"], w.dir);
    expect(Buffer.byteLength(summary.stdout)).toBeGreaterThan(50_000);
    expect(summary.stdout).not.toContain(TIP);
  });
});
