// Tester #374 (c): `orca run show <run>` of a requirement call refused with requirement-not-split while the group was
// still clarifying (the group view it read is refused for such a group), and without --group it scanned every group's
// view before giving up with run-not-found. It now reads the run's entry by its id (GET runs/:runId): the clarifying
// group's call shows its phase and purpose, with or without --group, and no group view is read.
import { describe, expect, it } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";

useFakePanels();

const RUN = "run-e55c";
const SUMMARY = { status: 200, body: { schema: "orca-control-summary-v1", groups: [{ groupId: "pc-1", state: "clarifying", commandRevision: 2 }, { groupId: "other", state: "running", commandRevision: 1 }] } };
const REFUSED = { status: 422, body: { error: { code: "requirement-not-split", message: "requirement-not-split", retryable: false } } };
const ENTRY = { status: 200, body: { schema: "orca-run-entry-v1", groupId: "pc-1", run: { runId: RUN, taskId: null, phase: "single-call", purpose: "clarify", state: "settled-restartable", agent: { installation: "codex", model: "group/never-stuck" } } } };
const routes = {
  "GET summary": SUMMARY, "GET groups/pc-1": REFUSED, "GET groups/other": { status: 200, body: { summary: { groupId: "other" }, runs: [] } },
  [`GET runs/${RUN}`]: ENTRY,
  [`GET runs/${RUN}/activity`]: { status: 200, body: { schema: "orca-run-activity-v1", runId: RUN, entries: [{ kind: "run-started", at: 1, body: {} }] } },
  [`GET runs/${RUN}/evidence`]: { status: 200, body: { schema: "orca-run-evidence-v1", runId: RUN, entries: [] } },
};

describe("run show reads a clarifying group's requirement call (#374 c)", () => {
  it("with --group: the call's entry, phase and purpose; no group view read", async () => {
    const p = await fakePanel(routes);
    const out = await cli(["run", "show", RUN, "--group", "pc-1"], p.dir);
    // mutation: read the run's entry from the group view again -> requirement-not-split, exit 2, red
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("group pc-1");
    expect(out.stdout).toContain('"phase":"single-call"');
    expect(out.stdout).toContain('"purpose":"clarify"');
    expect(p.requests.map((r) => r.path)).not.toContain("groups/pc-1");
  });

  it("without --group: found by its id alone, no scan of the groups", async () => {
    const p = await fakePanel(routes);
    const out = await cli(["run", "show", RUN, "--json"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.json().body).toMatchObject({ schema: "orca-run-show-v1", groupId: "pc-1", run: { runId: RUN, phase: "single-call", purpose: "clarify" } });
    // mutation: keep the scan (groupOfRun) -> groups/... read, red
    expect(p.requests.map((r) => r.path).filter((path) => path.startsWith("groups/"))).toEqual([]);
  });

  it("a run the panel does not know: its run-not-found stands; only a missing route falls back to the group scan", async () => {
    const p = await fakePanel({ ...routes, "GET runs/run-gone": { status: 404, body: { error: { code: "run-not-found", message: "No control run was found.", retryable: false } } } });
    const out = await cli(["run", "show", "run-gone"], p.dir);
    // The panel's refusal (exit 2); the scan's own run-not-found was a CLI rejection (exit 1).
    expect(out.code).toBe(2);
    expect(out.stderr).toContain("run-not-found");
    // mutation: fall back on any read failure -> the groups are scanned, red
    expect(p.requests.map((r) => r.path).filter((path) => path.startsWith("groups/"))).toEqual([]);
  });

  it("--group naming another group: run-not-found, as before (#242)", async () => {
    const p = await fakePanel(routes);
    const out = await cli(["run", "show", RUN, "--group", "other"], p.dir);
    // mutation: drop the membership check on the entry's group -> exit 0, red
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("run-not-found");
    expect(out.stderr).toContain(`run ${RUN} is not in group other`);
  });
});

// Fix wave (review I1, session 3ba26002): the MCP server runs tool calls concurrently in one process, so what `run show`
// located in its paths step must stay with its own call. Two concurrent run show calls each print their own run.
describe("two run show calls at once in one process (review I1)", () => {
  it("each composes its own run's entry, activity and evidence", async () => {
    const entry = (runId: string, groupId: string) => ({ status: 200, body: { schema: "orca-run-entry-v1", groupId, run: { runId, taskId: "t1", phase: "work", state: "running" } } });
    const reads = (runId: string) => ({
      [`GET runs/${runId}/activity`]: { status: 200, body: { schema: "orca-run-activity-v1", runId, entries: [{ kind: `act-${runId}`, at: 1, body: {} }] } },
      [`GET runs/${runId}/evidence`]: { status: 200, body: { schema: "orca-run-evidence-v1", runId, entries: [] } },
    });
    const p = await fakePanel({ ...routes, "GET runs/run-a": entry("run-a", "g-a"), "GET runs/run-b": entry("run-b", "g-b"), ...reads("run-a"), ...reads("run-b") });
    const [a, b] = await Promise.all([cli(["run", "show", "run-a", "--json"], p.dir), cli(["run", "show", "run-b", "--json"], p.dir)]);
    // mutation: keep the located entry in a module variable -> one call crashes or takes the other's entry, red
    expect([a.code, b.code], a.stderr + b.stderr).toEqual([0, 0]);
    expect(a.json().body).toMatchObject({ groupId: "g-a", run: { runId: "run-a" }, activity: { entries: [{ kind: "act-run-a" }] } });
    expect(b.json().body).toMatchObject({ groupId: "g-b", run: { runId: "run-b" }, activity: { entries: [{ kind: "act-run-b" }] } });
  });
});

// Read-degrade spec 2026-12-19 (#723 follow-up): a run that fails its own checks is answered as its entry's `unreadable`
// (the panel no longer refuses). run show prints why, exits 0, and does not read the evidence its manifest would refuse.
describe("run show of a run the panel names unreadable (read-degrade)", () => {
  const BAD = "run-9de5";
  const unreadable = { runId: BAD, workItemId: "round-1", taskId: null, reason: `run-requirement-agent:${BAD}` };
  const badRoutes = {
    ...routes,
    [`GET runs/${BAD}`]: { status: 200, body: { schema: "orca-run-entry-v1", groupId: "pc-1", unreadable } },
    [`GET runs/${BAD}/activity`]: { status: 200, body: { schema: "orca-run-activity-v1", runId: BAD, entries: [{ kind: "run-started", at: 1, body: {} }] } },
    [`GET runs/${BAD}/evidence`]: { status: 423, body: { error: { code: "recovery-blocked", message: `recovery-blocked:${unreadable.reason}`, retryable: false } } },
  };

  it("--json: the entry's unreadable, its activity, no run and no evidence; exit 0", async () => {
    const p = await fakePanel(badRoutes);
    const out = await cli(["run", "show", BAD, "--json"], p.dir);
    // mutation: keep reading runs/:id/evidence for an unreadable entry -> its 423 fails the read, exit 2, red
    expect(out.code, out.stderr).toBe(0);
    const body = out.json().body;
    expect(body).toMatchObject({ schema: "orca-run-show-v1", groupId: "pc-1", unreadable, activity: { entries: [{ kind: "run-started" }] } });
    // mutation: always set `run` and `evidence` in compose -> keys present, red
    expect(body).not.toHaveProperty("run");
    expect(body).not.toHaveProperty("evidence");
    expect(p.requests.map((r) => r.path)).not.toContain(`runs/${BAD}/evidence`);
  });

  it("text: names the run, its reason and that its evidence is not listed", async () => {
    const p = await fakePanel(badRoutes);
    const out = await cli(["run", "show", BAD], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: print `run <compact(undefined)>` instead of the unreadable line -> no reason line, red
    expect(out.stdout).toContain(`run ${BAD} (no task) is unreadable: run-requirement-agent:${BAD}`);
    expect(out.stdout).toContain("evidence: not listed (the run is unreadable)");
  });
});
