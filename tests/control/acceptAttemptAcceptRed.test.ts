import { describe, expect, it } from "vitest";
import { readRunActivity } from "../../src/control/activity.js";
import { readArtifact } from "../../src/control/archive.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import type { ExecutionDriver } from "../../src/control/executionDriver.js";
import { readWork } from "../../src/control/queries.js";
import { driverHarness, git, type HarnessOptions } from "./fixtures/driverHarness.js";
import type { WebFixtureTask } from "./fixtures/web.js";

/**
 * #539, spec 2026-12-01-flaky-required-check-design.md Revision 4 (human ruling: a per-run exit, not a persistent
 * declaration). A task blocked because a required check failed can be accepted by a person naming that check with
 * `--accept-red`: the re-run on the merged tree records the named red and goes on; any other red, and any red setup,
 * still refuses. Nothing is stored beyond this run's acceptance. Real git; fake agents only.
 */
type T = Awaited<ReturnType<typeof driverHarness>>;
const OWNER = { client: "web", principal: "user:owner" };
const NOTE = "the suite's flaky test, seen red twice in ccloop's verify";
const BRANCH = "refs/heads/orca/g";
const FLAKE = "echo 'not ok 1 - flaky ordering'; exit 1";
const REQUIRED_CHECK_FAILED = { failureCause: { cause: "required-check-failed", phase: "verify" as const, retries: 1, detail: null } };

async function blockedOnCheck(task: WebFixtureTask, options: HarnessOptions & { cause?: typeof REQUIRED_CHECK_FAILED | null }) {
  const cause = options.cause === undefined ? REQUIRED_CHECK_FAILED : options.cause;
  const t = await driverHarness([task], { behaviour: () => "failed", sealedOwnerProof: true, ...(cause === null ? {} : { failure: () => cause }), ...options });
  const runId = await t.claim(), driver = t.driver();
  await t.until(driver, () => t.body(runId).state === "blocked");
  const closed = t.service.closeRun(t.h.command("close-run", { runId }));
  if ("error" in closed) throw new Error(JSON.stringify(closed));
  await t.until(driver, () => t.body(runId).drive.cleanedUp === true);
  return { t, runId, driver };
}
const accept = async (t: T, runId: string, acceptRed: string[] | undefined) => {
  const command = t.h.command("accept-attempt", { taskId: "a", runId, note: NOTE, ...(acceptRed === undefined ? {} : { acceptRed }) }, "acc-1");
  return withCommandContext(command.commandId, OWNER, () => t.service.acceptAttempt(command));
};
async function untilDeadline(driver: ExecutionDriver, predicate: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (!predicate() && Date.now() < deadline) {
    await driver.round();
    if (!predicate()) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!predicate()) throw new Error("the driver did not reach the expected state before the deadline");
}
const settled = (t: T, runId: string) => () => ["landed", "refused"].includes(t.body(runId).operatorAcceptance?.state);

describe("accept-attempt --accept-red (#539 revision 4)", { timeout: 120_000 }, () => {
  it("lands with the named red recorded in the proof, and the next check still runs", async () => {
    const { t, runId, driver } = await blockedOnCheck({ taskId: "a", targetPaths: ["a"] }, { requiredChecks: [FLAKE, "test -f a"] });
    try {
      expect(await accept(t, runId, [FLAKE])).toMatchObject({ result: { kind: "attempt-accept-requested", runId } });
      await untilDeadline(driver, settled(t, runId));
      const intent = t.body(runId).operatorAcceptance;
      // mutation: drop the named-red branch in runAcceptChecks -> refused check-failed, red
      expect(intent).toMatchObject({ state: "landed", acceptRed: [FLAKE] });
      expect(readWork(t.h.store, "g", "a").status).toBe("done");
      const row = t.h.store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='acceptance'").get(`acceptance:${runId}`)!;
      const proof = JSON.parse((await readArtifact(t.h.store, JSON.parse(String(row.body)).source)).toString());
      // mutation: keep checksPassed hard-coded true -> red
      expect(proof.checksPassed).toBe(false);
      expect(proof.acceptedRed).toEqual([expect.objectContaining({ command: FLAKE, exit: "1" })]);
      // The check after the named red ran (it is in the proof's checks with its own exit).
      expect(proof.checks.map((c: { command: string; exit: string }) => [c.command, c.exit])).toEqual([[FLAKE, "1"], ["test -f a", "0"]]);
      const ledger = git(t.repo, "show", `${git(t.repo, "rev-parse", BRANCH)}:.decisions/${runId}.jsonl`).split("\n").map((line) => JSON.parse(line));
      expect(ledger[0].evidence).toEqual(expect.arrayContaining([`accepted red: ${FLAKE}`]));
      expect(readRunActivity(t.h.store, runId, 50).find((entry) => entry.kind === "attempt-accepted")?.body).toMatchObject({ acceptedRed: [{ command: FLAKE, exit: "1" }] });
    } finally { await t.h.dispose(); }
  });

  it("an unnamed red after the named one still refuses (the sequence does not stop at the named red)", async () => {
    const { t, runId, driver } = await blockedOnCheck({ taskId: "a", targetPaths: ["a"] }, { requiredChecks: [FLAKE, "echo real; exit 2"] });
    try {
      await accept(t, runId, [FLAKE]);
      await untilDeadline(driver, settled(t, runId));
      // mutation: treat the named red as the end of the sequence -> lands, red
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "refused", reason: "check-failed:echo real; exit 2" });
    } finally { await t.h.dispose(); }
  });

  it("without --accept-red the same red refuses exactly as before (the undeclared control)", async () => {
    const { t, runId, driver } = await blockedOnCheck({ taskId: "a", targetPaths: ["a"] }, { requiredChecks: [FLAKE] });
    try {
      await accept(t, runId, undefined);
      await untilDeadline(driver, settled(t, runId));
      const intent = t.body(runId).operatorAcceptance;
      expect(intent).toMatchObject({ state: "refused", reason: `check-failed:${FLAKE}` });
      expect(intent.acceptRed).toBeUndefined();
    } finally { await t.h.dispose(); }
  });

  it("a red setup command refuses even when named", async () => {
    const { t, runId, driver } = await blockedOnCheck({ taskId: "a", targetPaths: ["a"], contextExtra: { setupCommands: ["exit 3"] } }, { requiredChecks: [FLAKE] });
    try {
      await accept(t, runId, [FLAKE]);
      await untilDeadline(driver, settled(t, runId));
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "refused", reason: "check-failed:setup: exit 3" });
    } finally { await t.h.dispose(); }
  });

  it("refuses at the command a name that is not a required check, and a run that did not fail a required check", async () => {
    const one = await blockedOnCheck({ taskId: "a", targetPaths: ["a"] }, { requiredChecks: [FLAKE] });
    try {
      // mutation: skip the requiredChecks membership test -> attempt-accept-requested, red
      expect(await accept(one.t, one.runId, ["npm test"])).toMatchObject({ error: { code: "accept-red-not-required" } });
    } finally { await one.t.h.dispose(); }
    const two = await blockedOnCheck({ taskId: "a", targetPaths: ["a"] }, { requiredChecks: [FLAKE], cause: null });
    try {
      // mutation: skip the required-check-failed binding -> attempt-accept-requested, red
      expect(await accept(two.t, two.runId, [FLAKE])).toMatchObject({ error: { code: "accept-red-unbound" } });
    } finally { await two.t.h.dispose(); }
  });

  // Spec 2026-12-02 (V1-b): accept-attempt's checks are judged against the task's own diff. A check red on its first run
  // and green on the re-run, whose failing test is not in the task's diff, is a pass: no --accept-red is needed.
  it("a check red once and green on the re-run lands without --accept-red, and the proof says it passed", async () => {
    const counter = `${process.env.TMPDIR ?? "/tmp"}/orca-accept-flaky-${process.pid}-${Date.now()}`;
    const flaky = `n=$(( $(cat '${counter}' 2>/dev/null || echo 0) + 1 )); echo $n > '${counter}'; test $n -ge 2`;
    const { t, runId, driver } = await blockedOnCheck({ taskId: "a", targetPaths: ["a"] }, { requiredChecks: [flaky] });
    try {
      await accept(t, runId, undefined);
      await untilDeadline(driver, settled(t, runId));
      expect(t.body(runId).operatorAcceptance).toMatchObject({ state: "landed" });
      const row = t.h.store.db.prepare("SELECT body FROM outbox WHERE id=? AND kind='acceptance'").get(`acceptance:${runId}`)!;
      const proof = JSON.parse((await readArtifact(t.h.store, JSON.parse(String(row.body)).source)).toString());
      expect(proof.checksPassed).toBe(true);
      expect(proof.acceptedRed).toBeUndefined();
      expect(proof.checks[0]).toMatchObject({ command: flaky, exit: "1", verdict: "pass", judgment: { classification: "intermittent-unidentified", exits: ["1", "0"] } });
    } finally { await t.h.dispose(); }
  });
});
