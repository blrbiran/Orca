import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

describe("orca group list goal summaries (#688)", () => {
  it.each([
    { label: "multiline", goal: " \tPlan\r\n\t the next\u0085release now  ", suffix: "  Plan the next release now" },
    { label: "long multibyte", goal: "🚀".repeat(40), suffix: `  ${"🚀".repeat(29)}…` },
    { label: "exactly 120 bytes", goal: "界".repeat(40), suffix: `  ${"界".repeat(40)}` },
    { label: "whitespace only", goal: " \t\n \u0085  ", suffix: "" },
  ])("keeps a $label goal on one row and preserves it in JSON", async ({ goal, suffix }) => {
    const summary = { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: false, groups: [
      { groupId: "g-alpha", repoId: "repo-1", state: "ready", commandRevision: 9, goal },
      { groupId: "g-beta", repoId: "repo-1", state: "ready", commandRevision: 2 },
    ] };
    const w = await world({}, { "GET summary": { status: 200, body: summary } });
    // The goal reaches JSON verbatim (one-build spec D5: `--full` is gone; --fields is the shaped JSON read).
    const json = await cli(["group", "list", "--json", "--fields", "goal"], w.dir);
    expect(json.code, json.stderr).toBe(0);
    expect(json.json().body.groups[0]).toEqual({ groupId: "g-alpha", goal });

    const out = await cli(["group", "list"], w.dir);
    expect(out.code, out.stderr).toBe(0);
    // A raw goal adds lines, an unbounded goal overruns the row, and a blank goal leaves a dangling separator.
    expect(out.stdout).toBe(`g-alpha  repo-1  ready  rev 9${suffix}\ng-beta  repo-1  ready  rev 2\n`);
  });
});

describe("orca group list shows what the state word hides (tester #166)", () => {
  it("names paused, over-grant, blocked and completion on the row", async () => {
    const w = await world({}, {
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: true, groups: [
        { groupId: "g-alpha", repoId: "repo-1", state: "review", commandRevision: 9, goal: "ship",
          stopState: "paused", overGrant: true, completion: { done: 0, total: 1 }, counts: { running: 0, blocked: 1, done: 0, idle: 0, waiting: 0 } },
        { groupId: "g-beta", repoId: "repo-1", state: "ready", commandRevision: 2, goal: "other", counts: { running: 1, blocked: 0, done: 0, idle: 0, waiting: 0 } },
      ] } },
    });
    const out = await cli(["group", "list"], w.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("g-alpha  repo-1  review · paused, over grant, blocked 1  done 0/1  rev 9  ship");
    expect(out.stdout).toContain("g-beta  repo-1  ready · running 1 task  rev 2  other");
  });

  // #361 review (M1): the panel derives `running` (storedState beside it) and counts a landed task waiting for its settle
  // as settling (groupStateDerived.test.ts); the row says how many tasks are under way and how many of them settle.
  it("a derived running group: running · N tasks (M settling)", async () => {
    const w = await world({}, {
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: true, groups: [
        { groupId: "g-run", repoId: "repo-1", state: "running", storedState: "ready", commandRevision: 3, goal: "go", counts: { running: 2, blocked: 0, done: 0, idle: 1, waiting: 0, settling: 1 } },
        { groupId: "g-one", repoId: "repo-1", state: "running", storedState: "review", commandRevision: 4, goal: "one", counts: { running: 1, blocked: 0, done: 1, idle: 0, waiting: 0 } },
      ] } },
    });
    const out = await cli(["group", "list"], w.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: drop the derived-running branch of groupList -> the bare state word "running", red here
    expect(out.stdout).toContain("g-run  repo-1  running · 3 tasks (1 settling)  rev 3  go");
    expect(out.stdout).toContain("g-one  repo-1  running · 1 task  rev 4  one");
  });

  // #361 review (I4): an archived group reads its stored state, never a derived `running` (as a panel derived it for an
  // archived group with a queued start before I4).
  it("an archived group reads archived (was <storedState>)", async () => {
    const w = await world({}, {
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: true, groups: [
        { groupId: "g-old", repoId: "repo-1", state: "running", storedState: "ready", archived: true, commandRevision: 3, goal: "old", counts: { running: 1, blocked: 0, done: 0, idle: 0, waiting: 0 } },
      ] } },
    });
    const out = await cli(["group", "list"], w.dir);
    // mutation: archived (was ${g.state}) -> "archived (was running)", red here
    expect(out.stdout).toBe("g-old  repo-1  archived (was ready)  rev 3  old\n");
  });
  // Tester #355: a closed group is done by definition; it reads `closed`, listed after the live ones with the archived.
  it("a closed group reads closed, after the live groups", async () => {
    const w = await world({}, {
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 9, resetRequired: true, groups: [
        { groupId: "g-shut", repoId: "repo-1", state: "done", archived: true, archiveKind: "closed", commandRevision: 5, goal: "shut", completion: { done: 1, total: 1 } },
        { groupId: "g-old", repoId: "repo-1", state: "ready", archived: true, archiveKind: "archived", commandRevision: 3, goal: "old" },
        { groupId: "g-live", repoId: "repo-1", state: "done", commandRevision: 2, goal: "live", completion: { done: 1, total: 1 } },
      ] } },
    });
    const out = await cli(["group", "list"], w.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: drop the closed branch of groupList -> "archived (was done)", red here
    expect(out.stdout).toBe("g-live  repo-1  done  done 1/1  rev 2  live\ng-old  repo-1  archived (was ready)  rev 3  old\ng-shut  repo-1  closed  done 1/1  rev 5  shut\n");
  });
});
