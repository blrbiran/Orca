// #777 Task 2: `run show` already carried failureCause and detail after Task 1; this pins the exact saved
// max_output_tokens evidence in both text and JSON and keeps old records and non-marker failures unchanged.
import { describe, expect, it } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";

useFakePanels();

const DETAIL = "Incomplete response returned, reason: max_output_tokens";
const RUN = {
  runId: "run-1", taskId: "t1", state: "settled-restartable", phase: "single-call", purpose: "requirement-review",
  failureCause: { cause: "unknown", phase: null, retries: 0, detail: DETAIL },
  used: { tokens: 0 },
};
const SUMMARY = { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 5, groups: [{ groupId: "g-alpha", state: "running", commandRevision: 5 }] } };

async function show(run: Record<string, unknown>): Promise<{ lines: string[]; body: Record<string, unknown> }> {
  const p = await fakePanel({
    "GET summary": SUMMARY,
    "GET groups/g-alpha": { status: 200, body: { schema: "orca-control-group-v1", summary: { groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 5 },
      workItems: [{ taskId: "t1", status: "active", currentRunId: "run-1" }], runs: [run] } },
    "GET runs/run-1/activity": { status: 200, body: { schema: "orca-run-activity-v1", runId: "run-1", entries: [] } },
    "GET runs/run-1/evidence": { status: 200, body: { schema: "orca-run-evidence-v1", runId: "run-1", entries: [] } },
  });
  const text = await cli(["run", "show", "run-1", "--group", "g-alpha"], p.dir);
  expect(text.code, text.stderr).toBe(0);
  const json = await cli(["run", "show", "run-1", "--group", "g-alpha", "--json"], p.dir);
  expect(json.code, json.stderr).toBe(0);
  return { lines: text.stdout.split("\n"), body: json.json().body as Record<string, unknown> };
}

describe("run show of requirement review failure evidence (#777)", () => {
  it("keeps the exact max_output_tokens failureCause and whole detail in text and JSON", async () => {
    const { lines, body } = await show(RUN);
    expect(lines).toContain("failureCause: unknown");
    expect(lines).toContain(`detail: ${DETAIL}`);
    // Mutation: cut failureCause.detail from the text or JSON view -> red.
    expect(body.run).toMatchObject({ runId: "run-1", failureCause: RUN.failureCause });
    // No new view key: the marker is read from the existing failureCause shape only.
    expect(Object.keys((body.run as { failureCause: object }).failureCause).sort()).toEqual(["cause", "detail", "phase", "retries"]);
  });

  it("keeps old records without failureCause working with no failureCause or detail lines", async () => {
    const { failureCause: _gone, ...old } = RUN;
    const { lines, body } = await show(old);
    expect(lines.join("\n")).not.toMatch(/failureCause:|detail:/);
    expect(body.run).not.toHaveProperty("failureCause");
  });

  it.each([
    ["old generic record", { cause: "unknown", phase: null, retries: 0, detail: null }],
    ["partial detail", { cause: "unknown", phase: null, retries: 0, detail: "max_output_tokens" }],
    ["different message", { cause: "unknown", phase: null, retries: 0, detail: `${DETAIL} in answer` }],
    ["wrong cause", { cause: "quota", phase: null, retries: 0, detail: DETAIL }],
    ["empty detail", { cause: "unknown", phase: null, retries: 0, detail: "" }],
  ])("keeps %s as the generic failureCause/detail output", async (_label, failureCause) => {
    const { lines, body } = await show({ ...RUN, failureCause });
    expect(lines).toContain(`failureCause: ${(failureCause as { cause: string }).cause}`);
    expect(body.run).toMatchObject({ failureCause });
  });
});
