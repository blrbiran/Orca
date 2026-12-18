// Panel id resolution spec 2026-12-19 (#732): the CLI turns a typed group/task id into a stored one only by asking the
// panel (GET resolve-ids); the panel's miss or ambiguity is its answer (exit 2), and only an older panel is resolved here.
import { describe, expect, it } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";
import { boot, useSocketPanels, workspace } from "../panel/fixtures/socketPanel.js";
import { runRegistered } from "../../src/commands/run.js";

useFakePanels();
useSocketPanels();

const resolved = (body: Record<string, string>) => ({ status: 200, body: { schema: "orca-resolved-ids-v1", ...body } });
const refused = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, commandRevision: null, evidenceIds: [], retryable: false } } });
const HANDOFF = { schema: "orca-task-handoff-v1", groupId: "g-alpha", taskId: "t1", runId: "r-1", record: {}, handoff: null, summary: null };

describe("the CLI asks the panel to resolve ids (#732)", () => {
  it("a group and a task positional are one resolve-ids read; neither the id list nor the group view is read", async () => {
    const p = await fakePanel({
      "GET resolve-ids?group=g-al&task=t": resolved({ groupId: "g-alpha", taskId: "t1" }),
      "GET groups/g-alpha/handoffs/t1/r-1": { status: 200, body: HANDOFF },
    });
    const out = await cli(["task", "handoff", "g-al", "t", "--run", "r-1", "--json"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: resolveIds drops the task from its question -> the task is read as typed ("t"), red
    // mutation: resolvePanelIds always takes the old-panel path -> group-ids and groups/g-alpha are read, red
    expect(p.requests.map((r) => r.path)).toEqual(["resolve-ids?group=g-al&task=t", "groups/g-alpha/handoffs/t1/r-1"]);
  });

  it("a flag naming a group goes through the same read", async () => {
    const p = await fakePanel({
      "GET resolve-ids?group=g-al": resolved({ groupId: "g-alpha" }),
      "GET command-results/g-alpha/c-1": { status: 200, body: { commandId: "c-1" } },
    });
    const out = await cli(["command", "show", "c-1", "--group", "g-al", "--json"], p.dir);
    expect(p.requests[0]?.path).toBe("resolve-ids?group=g-al");
    expect(p.requests.map((r) => r.path)).not.toContain("group-ids");
    expect(out.stdout + out.stderr).not.toContain("id-not-found");
  });

  it("the panel's not-found and ambiguity are its answers: status 404/409, exit 2, the message naming kind and id", async () => {
    const p = await fakePanel({
      "GET resolve-ids?group=nope": refused(404, "group-not-found", 'no group "nope"'),
      "GET resolve-ids?group=g-alpha&task=T99": refused(404, "task-not-found", 'no task "T99" in group g-alpha'),
      "GET resolve-ids?group=g": refused(409, "id-ambiguous", 'group "g" matches 2: g-alpha, g-beta'),
    });
    const group = await cli(["group", "brief", "nope", "--json"], p.dir);
    expect([group.code, group.json().status, group.json().body.error.code]).toEqual([2, 404, "group-not-found"]);
    const task = await cli(["task", "show", "g-alpha", "T99", "--json"], p.dir);
    expect([task.code, task.json().status, task.json().body.error.code]).toEqual([2, 404, "task-not-found"]);
    const text = await cli(["requirement", "show", "g"], p.dir);
    expect([text.code, text.stderr]).toEqual([2, 'orca: id-ambiguous: group "g" matches 2: g-alpha, g-beta\n']);
  });

  it("an older panel (no resolve-ids route) is resolved from its id list and group view, with its old refusals", async () => {
    const p = await fakePanel({
      "GET group-ids": { status: 200, body: { groupIds: ["g-alpha", "g-beta"] } },
      "GET groups/g-alpha": { status: 200, body: { workItems: [{ taskId: "t1" }] } },
      "GET groups/g-alpha/handoffs/t1/r-1": { status: 200, body: HANDOFF },
    });
    const out = await cli(["task", "handoff", "g-al", "t", "--run", "r-1", "--json"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: resolvePanelIds rethrows route-not-found -> exit 2 route-not-found, red
    expect(p.requests.map((r) => r.path)).toEqual(["resolve-ids?group=g-al&task=t", "group-ids", "groups/g-alpha", "groups/g-alpha/handoffs/t1/r-1"]);
    const miss = await cli(["group", "brief", "nope", "--json"], p.dir);
    expect([miss.code, miss.json().status, miss.json().body.error.code]).toEqual([1, 0, "id-not-found"]);
  });
});

describe("not found over a real panel socket (#732)", () => {
  it("group show and group brief of an unknown group exit 2 with the panel's group-not-found naming the id", async () => {
    const w = await workspace(); await boot(w);
    const run = async (argv: string[]) => {
      const out: string[] = [], err: string[] = [];
      const code = await runRegistered([...argv, "--control-state-dir", w.state], { stdout: (t) => { out.push(t); }, stderr: (t) => { err.push(t); }, env: w.env, cwd: w.root, stdinIsTTY: false });
      return { code, stdout: out.join(""), stderr: err.join("") };
    };
    const shown = await run(["group", "show", "no-such", "--json"]);
    expect([shown.code, JSON.parse(shown.stdout).status, JSON.parse(shown.stdout).body.error]).toEqual([2, 404, expect.objectContaining({ code: "group-not-found", message: 'no group "no-such"' })]);
    const brief = await run(["group", "brief", "no-such"]);
    expect([brief.code, brief.stderr.split("\n")[0]]).toEqual([2, 'orca: group-not-found: no group "no-such"']);
  });
});
