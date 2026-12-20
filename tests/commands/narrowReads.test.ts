/**
 * Issue #646: a CLI write reads one group's revision, and a run-scoped write one run's group, from bounded routes -- never
 * the full `/summary` (about 1 MB at 200 archived groups) and never a walk of every group's view. One-build spec
 * 2026-12-20 D4': a panel without the route runs another build; its route-not-found is the answer, with the mismatch named.
 */
import { describe, expect, it } from "vitest";
import { readGroupIds, readGroupRevision, readRunGroup } from "../../src/commands/narrowReads.js";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const refused = (code: string) => Object.assign(new Error(code), { response: { status: 404, body: { error: { code } } } });
function recordingRead(answers: Record<string, unknown>) {
  const paths: string[] = [];
  const read = async (path: string) => {
    paths.push(path);
    const answer = answers[path] ?? refused("route-not-found");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { read, paths };
}

describe("a group-scoped write reads its revision without the summary (#646)", () => {
  it("sends the group's revision, read from groups/<g>/revision; summary is never requested", async () => {
    const w = await world({ revision: 11 });
    const out = await cli(["group", "start", "g-alpha", "--json"], w.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(w.posts().map((p) => [p.path, p.expectedRevision])).toEqual([["groups/g-alpha/start", 11]]);
    expect(w.requests.map((r) => r.path)).toContain("groups/g-alpha/revision");
    expect(w.requests.map((r) => r.path)).not.toContain("summary");
  });

  it("a group not yet created is revision 0 (group-not-found), with no summary read", async () => {
    const { read, paths } = recordingRead({ "groups/g-new/revision": refused("group-not-found") });
    expect(await readGroupRevision(read, "g-new")).toBe(0);
    expect(paths).toEqual(["groups/g-new/revision"]);
  });

  // Mutation: restore the summary fallback in readGroupRevision -> `summary` is read, red.
  it("a panel without the route is refused by name, never read from the summary", async () => {
    const { read, paths } = recordingRead({ summary: { groups: [{ groupId: "g-old", commandRevision: 4 }] } });
    await expect(readGroupRevision(read, "g-old")).rejects.toThrow("route-not-found");
    expect(paths).toEqual(["groups/g-old/revision"]);
  });

  // A4: through the CLI the panel's 404 stays (exit 2) and says why. Mutation: drop withBuildHint -> red.
  it("names the build mismatch when the panel has no route this command needs", async () => {
    const w = await world({}, { "GET groups/g-alpha/revision": { status: 404, body: { error: { code: "route-not-found", message: "No control route matches this request.", commandRevision: null, evidenceIds: [], retryable: false } } } });
    const out = await cli(["group", "start", "g-alpha"], w.dir);
    expect(out.code).toBe(2);
    expect(out.stdout + out.stderr).toContain("the panel runs a different Orca build than this command -- orca status names both");
    expect(w.requests.map((r) => r.path)).not.toContain("summary");
    expect(w.posts()).toEqual([]);
  });

  it("any other refusal is not read as revision 0", async () => {
    const { read } = recordingRead({ "groups/g-x/revision": refused("store-unavailable") });
    await expect(readGroupRevision(read, "g-x")).rejects.toThrow("store-unavailable");
  });

  it("group ids come from group-ids alone", async () => {
    expect(await readGroupIds(recordingRead({ "group-ids": { groupIds: ["a", "b"] } }).read)).toEqual(["a", "b"]);
    const old = recordingRead({ summary: { groups: [{ groupId: "a" }] } });
    await expect(readGroupIds(old.read)).rejects.toThrow("route-not-found");
    expect(old.paths).toEqual(["group-ids"]);
  });
});

describe("a run's group is one request (#646)", () => {
  it("recovery retry --run reads runs/<run>/group once: no summary, no recovery list, no group views", async () => {
    const w = await world({}, { "GET runs/run-7/group": { status: 200, body: { runId: "run-7", groupId: "g-alpha" } } });
    const out = await cli(["recovery", "retry", "--run", "run-7", "--json"], w.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(w.posts().map(({ path, expectedRevision, payload }) => ({ path, expectedRevision, payload })))
      .toEqual([{ path: "recovery/retry", expectedRevision: 5, payload: { scope: "run", runId: "run-7" } }]);
    const reads = w.requests.filter((r) => r.method === "GET").map((r) => r.path);
    expect(reads.filter((path) => path === "runs/run-7/group")).toHaveLength(1);
    expect(reads.filter((path) => path === "summary" || path === "recovery" || path === "group-ids" || path === "groups/g-alpha")).toEqual([]);
  });

  it("an unknown run is run-not-found from that one request", async () => {
    const { read, paths } = recordingRead({ "runs/r-none/group": refused("run-not-found") });
    await expect(readRunGroup(read, "r-none")).rejects.toMatchObject({ code: "run-not-found" });
    expect(paths).toEqual(["runs/r-none/group"]);
  });

  it("a panel without the route is refused by name, not walked group by group", async () => {
    const { read, paths } = recordingRead({
      recovery: { blockers: [] }, "group-ids": { groupIds: ["g-a", "g-b"] },
      "groups/g-a": { runs: [{ runId: "r-0" }] }, "groups/g-b": { runs: [{ runId: "r-1" }] },
    });
    await expect(readRunGroup(read, "r-1")).rejects.toThrow("route-not-found");
    expect(paths).toEqual(["runs/r-1/group"]);
  });
});
