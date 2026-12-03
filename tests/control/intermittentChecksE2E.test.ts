/**
 * Test outcomes spec 2026-12-02-test-outcomes-across-runners-and-flaky-design.md §8.C (V1-c), Orca side: a loop task's
 * contract (plan version 5) carries `verification.intermittentChecks: "rerun-v1"`, and the pinned ccloop both accepts it
 * and acts on it. The task's one required check is red on its first run and green after (a first-run-only flake); with
 * the field ccloop re-runs it whole inside the same verify phase and approves the first attempt, so the agent executes
 * once. Without the field ccloop rejects that attempt and spends a second one on the flake -- the cost the spec's table
 * in §4 names for "ccloop in-run required check (V1-c not done)".
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readConfirmedTaskExecution } from "../../src/control/executionSnapshot.js";
import { ccloopWorlds, realBinary, startGroup, until, workRuns } from "./fixtures/ccloopWorld.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const { world, removeRoots, relocateHome } = ccloopWorlds({ rootPrefix: "orca-intermittent-e2e-", epochPrefix: "epoch-intermittent-e2e-" });
afterAll(removeRoots);

/** Every `<name>` file under `dir`, depth first. */
function filesNamed(dir: string, name: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) found.push(...filesNamed(path, name));
    else if (entry === name) found.push(path);
  }
  return found;
}

describe.skipIf(!realBinary)("intermittent required checks through the pinned ccloop binary", { timeout: loadScaledMs(420_000) }, () => {
  relocateHome("orca-intermittent-e2e-home-");

  it("a first-run-only red check is re-run whole by ccloop and the first attempt is approved", async () => {
    // The flag lives outside the repository, so the change ccloop reads from git is shared.txt alone (no test file).
    const flagDir = realpathSync(mkdtempSync(join(tmpdir(), "orca-intermittent-flag-")));
    const flag = join(flagDir, "flaky-flag");
    const check = `test -e '${flag}' || { touch '${flag}'; exit 1; }`;
    const v = await world([{ taskId: "a", targetPaths: ["shared.txt"], loop: { plan: "standard", goal: "write shared.txt", successCondition: "shared.txt holds A", targetPaths: ["shared.txt"], checks: [check] } }],
      { a: { files: { "shared.txt": "A\n" } } });
    const runtime = await v.boot();
    try {
      await startGroup(runtime, v.repoId, 1_000_000);
      // The contract Orca archived and sends: plan version 5 sets the field (mutation: drop the emit in expandRecipe -> red).
      expect(readConfirmedTaskExecution(runtime.store, "g", "a").contract.verification).toMatchObject({ intermittentChecks: "rerun-v1" });
      runtime.startPump(50);
      await until(() => workRuns(runtime)[0]?.body.state === "settled" || workRuns(runtime)[0]?.body.state === "blocked", 240_000, "the run to settle");
      expect(workRuns(runtime)[0]!.body.drive.outcome).toBe("succeeded");
      // One execute: the flake cost no agent attempt.
      expect(v.calls().filter((phase) => phase === "execute")).toHaveLength(1);
      // ccloop's own record of the judgment: the run base it persisted and the judged check in verify.json.
      expect(filesNamed(v.root, "intermittent-check-base.json")).toHaveLength(1);
      const verifies = filesNamed(v.root, "verify.json").map((path) => JSON.parse(readFileSync(path, "utf8")) as { checkOutcomes?: unknown });
      expect(verifies.flatMap((verify) => (verify.checkOutcomes === undefined ? [] : [verify.checkOutcomes]))).toEqual([
        [expect.objectContaining({ command: check, exits: ["1", "0"], verdict: "pass" })],
      ]);
      expect(existsSync(flag)).toBe(true);
      expect(v.show("shared.txt")).toBe("A");
    } finally { await v.teardown(); rmSync(flagDir, { recursive: true, force: true }); }
  });
});
