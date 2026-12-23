import { writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { ControlError } from "../../src/control/errors.js";
import { readControlRecovery, readGroupSummary } from "../../src/panel/controlViews.js";
import { cli, fakePanel, useFakePanels } from "../commands/fixtures/fakePanel.js";
import { driverWait, DRIVER_WAIT_MS } from "../helpers/driverWait.js";
import { loadScaledMs } from "../helpers/loadScale.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { ROUND_ONE } from "./fixtures/requirementOutputs.js";

/**
 * Group dead ends spec 2026-12-23 D8: a run refused `control-config-hash-mismatch` was frozen with an installation whose
 * configDir, kind or kind settings a person has since edited. `orca recovery retry --run` alone blocks it again, for ever;
 * Orca never re-freezes it (configDir decides which account pays). So wherever the retry is offered, the step before it is.
 */
useFakePanels();
const NOTE = /restore that installation's previous record.*under another id.*then retry/;

describe("a run whose frozen installation was edited names its way out", { timeout: loadScaledMs(60_000) }, () => {
  it("refused before it started: the card's failure and recovery list both carry the step before the retry", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "refuse" }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "blocked");
      const next = `orca recovery retry --run ${runId}`;
      expect(readGroupSummary(t.h.store, "g").card?.firstFailure).toMatchObject({ cause: "accept-refused:2:control-config-hash-mismatch", next, note: expect.stringMatching(NOTE) });
      expect(readControlRecovery(t.h.store, "epoch").blockedRuns).toEqual([expect.objectContaining({ runId, next, note: expect.stringMatching(NOTE) })]);
    } finally { await t.h.dispose(); }
  });

  it("a requirement call refused the same way carries it in recovery list too", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] }); try {
      x.fake.refuseAccept(new ControlError("control-peer-exit", "2:control-config-hash-mismatch"));
      await x.until(() => x.runs().some((run) => run.state === "blocked"));
      const runId = x.runs()[0]!.runId;
      expect(readControlRecovery(x.store, "epoch").blockedCalls).toEqual([expect.objectContaining({ runId, next: `orca recovery retry --run ${runId}`, note: expect.stringMatching(NOTE) })]);
    } finally { await x.dispose(); }
  });

  it.each([["control-config-hash-mismatch", true], ["agent-installation-missing", false]])("a conflict resolution refused %s: advice %s", async (refusal, advised) => {
    const t = await driverHarness([{ taskId: "a", targetPaths: ["s.txt"] }, { taskId: "b", targetPaths: ["s.txt"] }], { files: (id) => ({ "s.txt": `${id}\n` }), tokenPolicy: "optional-v1", modelVersion: "followup-g" }); try {
      await writeFile(t.deps.agentsTablePath, JSON.stringify({ status: "succeeded", spent: 7, holdMs: 0, files: { "s.txt": "a\nb\n" }, refuse: refusal }));
      const ids = [await t.claim(), await t.claim()];
      const blocked = () => ids.find((id) => t.body(id).state === "blocked");
      await driverWait({ deadlineMs: DRIVER_WAIT_MS, order: "sleep-first" })(t.driver(), () => blocked() !== undefined);
      expect(t.body(blocked()!).drive.blockedReason).toBe(`reconcile-refused:${refusal}`);
      const row = readControlRecovery(t.h.store, "epoch").blockedRuns!.find((entry) => entry.runId === blocked())!;
      // mutation: advise every refusal -> the other code carries a note, red
      expect([row.note, readGroupSummary(t.h.store, "g").card?.firstFailure?.note].map((note) => note !== undefined && NOTE.test(note))).toEqual([advised, advised]);
    } finally { await t.h.dispose(); }
  });
});

describe("the CLI prints the whole step, not a cut row", () => {
  it("recovery list, group show and run show", async () => {
    const note = "restore the record first ".repeat(12).trim(), next = "orca recovery retry --run run-1";
    const row = { runId: "run-1", taskId: "a", state: "blocked", blockedAt: "B", blockedReason: "accept-refused:2:control-config-hash-mismatch" };
    const p = await fakePanel({
      "GET recovery": { status: 200, body: { schema: "orca-control-recovery-v1", epoch: "e", dispatchBlocked: false, blockers: [], blockedRuns: [{ groupId: "g-alpha", taskId: "a", runId: "run-1", blockedAt: "B", reason: row.blockedReason, next, note }] } },
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", groups: [{ groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 5 }] } },
      "GET groups/g-alpha": { status: 200, body: { schema: "orca-control-group-v1", summary: { groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 5 }, workItems: [{ taskId: "a", currentRunId: "run-1" }], runs: [row] } },
      "GET runs/run-1/activity": { status: 200, body: { schema: "orca-run-activity-v1", runId: "run-1", entries: [] } },
      "GET runs/run-1/evidence": { status: 200, body: { schema: "orca-run-evidence-v1", runId: "run-1", entries: [] } },
    });
    const listed = (await cli(["recovery", "list"], p.dir)).stdout.split("\n");
    // mutation: leave the note to the generic one-line row -> cut at 160 characters, red
    const at = listed.indexOf("run run-1: accept-refused:2:control-config-hash-mismatch");
    expect(at).toBeGreaterThan(-1);
    expect(listed.slice(at + 1, at + 3)).toEqual([`  ${note}`, `  next: ${next}`]);
    for (const argv of [["group", "show", "g-alpha"], ["run", "show", "run-1", "--group", "g-alpha"]]) {
      const shown = (await cli(argv, p.dir)).stdout.split("\n");
      const at = shown.findIndex((line) => line.startsWith("task a: run run-1's installation was edited"));
      expect(at, argv.join(" ")).toBeGreaterThan(-1);
      expect(shown[at + 1]).toMatch(NOTE);
      expect(shown[at + 2]).toBe(`  next: ${next}`);
    }
  });
});
