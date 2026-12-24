import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ControlError } from "../../src/control/errors.js";
import { sha256Canonical } from "../../src/control/canonicalJson.js";
import { committedCheckpoint } from "../../src/control/committedCheckpoint.js";
import { INSPECT_UNKNOWN_LIMIT, createExecutionDriver, stepA1, stepA2 } from "../../src/control/executionDriver.js";
import { blockRun } from "../../src/control/driverCore.js";
import { HANDOFF_EXTRA_GRACE_MS } from "../../src/control/driverHandoff.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { exportResumeBundle } from "../../src/control/resumeBundle.js";
import { groupStopState, handoffRequestFromOutbox, readHandoffRequest, readStopIntent } from "../../src/control/stopIntent.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { landingPathOf } from "../../src/control/workspace.js";
import type { FakeBehaviour } from "./fixtures/driverPort.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { active, allocation, committedAndUsed, crashingAt, requestBody, requestOf, requestState, stop, work } from "./fixtures/handoffHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Handoff delivery spec §3 (with §11 C1-C4, I1-I5, I9; §12(2); §13.1 C-5; §13.2 C-1, I-1..I-3, I-10): the
// driver's step H against the synthetic ccloop. A stop always ends in a settled request (or outcome-unknown),
// a run's change is either landed whole or parked whole in a checkpoint, and nothing is landed half-way.

// Every scenario drives real git through many rounds; under a loaded machine the vitest default of 5 s is not a
// bound on correctness (the execution driver round saw the same, tests/control/driverSettle.test.ts).

describe("a running run under handoff-stop (spec §3 accepted row, §11 C2/C3, §13.2 C-1, I-1, I-10)", { timeout: loadScaledMs(60_000) }, () => {
  it("delivers one request rebuilt from the outbox, H-settles a partial checkpoint, parks the task held and lands nothing", async () => {
    const modes: Array<boolean | undefined> = [];
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable", wrapPort: (port) => ({
      ...port, readEvidence: async () => { throw new Error("unexpected standalone read"); },
      async collectWithEvidence(input, afterSeq, allowScoped) {
        modes.push(allowScoped);
        return { report: await port.collect(input, afterSeq), readEvidence: port.readEvidence };
      },
    }) }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const tip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const ledgerBefore = committedAndUsed(t);
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "settled-recoverable");
      expect(modes).toEqual([false]);
      expect(t.fake.calls.handoff).toEqual([handoffRequestFromOutbox(t.h.store, requestId!)]);
      expect(t.fake.calls.handoff[0]).toMatchObject({ reason: "human", deadlineAt: readStopIntent(t.h.store, "g")!.deadlineAt });
      const run = t.body(runId);
      expect(run).toMatchObject({ state: "settled-recoverable", recoverable: true });
      expect(active(t, runId)).toBe(0);
      // spec §11 C2: the commitment is parked, not released -- reserved + used is what it was before the stop.
      expect(work(t, "a")).toMatchObject({ status: "held", currentRunId: runId });
      expect(allocation(t, "a")).toMatchObject({ state: "held", amount: run.remaining.work });
      expect(committedAndUsed(t)).toEqual(ledgerBefore);
      const row = t.h.store.db.prepare("SELECT hash,body FROM checkpoints WHERE id=?").get(run.checkpointId)!;
      const checkpoint = JSON.parse(String(row.body));
      // Tester #717 (superseding spec §13.2 C-1's sha256Canonical): the identity is the stored bytes, as every reader checks.
      expect(committedCheckpoint(t.h.store, runId, run.checkpointId)).toMatchObject({ hash: String(row.hash), candidate: checkpoint });
      expect(checkpoint).toMatchObject({ result: "partial", missing: [], unresolvedRequestIds: [], terminalOutcome: "executing" });
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(tip);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-complete");
      // The re-amounted held allocation is the ledger's own settlement: the panel's read model still reads the group
      // (plan deviation D-SNAP; without it the whole group is refused as execution-snapshot-identity).
      expect(readControlGroup(t.h.store, "epoch-test", "g").runs.map((view) => view.state)).toEqual(["settled-recoverable"]);
    } finally { await t.h.dispose(); }
  });

  it("leaves a checkpoint both continuation readers accept: exportResumeBundle and resume-from-handoff (spec §13.2 C-1)", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "settled-recoverable");
      const checkpointId = t.body(runId).checkpointId as string;
      const exported = await exportResumeBundle(t.h.store, { predecessorRunId: runId, newSourceDir: join(t.h.root, "bundle-probe") });
      expect(exported.checkpointHash).toBe(String(t.h.store.db.prepare("SELECT hash FROM checkpoints WHERE id=?").get(checkpointId)!.hash));
      const resumed = await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [{ taskId: "a", predecessorRunId: runId, checkpointId }] }));
      expect("error" in resumed ? resumed.error : resumed.result.kind).toBe("resumed-from-handoff");
    } finally { await t.h.dispose(); }
  });

  it("settles unrecoverable, by name, a stop whose aborted phase never reported its usage (Web spec §6.2 usage-unsettled; §13.1 C-3)", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable-usage-unknown" }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "settled-unrecoverable");
      // A null usage is never read as zero: the checkpoint exists, but it is not one a continuation may start from.
      expect(requestBody(t, requestId!).failureCode).toBe("usage-unsettled");
      expect(t.body(runId)).toMatchObject({ state: "settled-unrecoverable", recoverable: false, failureCode: "usage-unsettled" });
      expect(t.h.store.db.prepare("SELECT id FROM checkpoints WHERE id=?").get(t.body(runId).checkpointId)).toBeDefined();
      expect(active(t, runId)).toBe(0);
      expect(work(t, "a").status).toBe("blocked");
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-partial");
    } finally { await t.h.dispose(); }
  });

  it("lands a run that finished before the stop took effect, instead of parking it (spec §3: a terminal goes back through C)", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const tip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "settled-recoverable" && t.body(runId).drive.cleanedUp === true);
      // The request did reach ccloop (the run was accepted), but the execution's own terminal came first.
      expect(t.fake.calls.handoff).toHaveLength(1);
      expect(t.body(runId).state).toBe("settled");
      expect(work(t, "a").status).toBe("done");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).not.toBe(tip);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-complete");
    } finally { await t.h.dispose(); }
  });
});

describe("a proved stop with no terminal and no request (spec §3, X1)", { timeout: loadScaledMs(60_000) }, () => {
  it("is blocked by name at C instead of being waited on forever", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "orphan-candidate" }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "blocked");
      expect(t.body(runId).drive).toMatchObject({ blockedAt: "C", blockedReason: "candidate-without-terminal", outcome: null });
    } finally { await t.h.dispose(); }
  });

  it("does not block a run whose stop arrived while C was collecting: the stop owns it, and H settles it", async () => {
    let armed = false;
    let requestId: string | null = null;
    const t = await driverHarness([{ taskId: "a" }], {
      behaviour: () => "orphan-candidate",
      duringCollect: async () => { if (armed && requestId === null) [requestId] = await stop(t); },
    }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      armed = true;
      await driver.round();
      expect(requestId).not.toBeNull();
      expect(t.body(runId).state).toBe("accepted");
      await t.until(driver, () => requestState(t, requestId!) === "settled-recoverable");
      expect(t.body(runId)).toMatchObject({ state: "settled-recoverable", recoverable: true });
    } finally { await t.h.dispose(); }
  });
});

describe("a run that provably never started (spec §11 C4, I9; §13.2 I-3; H4)", { timeout: loadScaledMs(60_000) }, () => {
  it("restarts a starting run: no provider call, the task is ready, and an empty resume claims it afresh", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      const runId = await t.claim();
      const [requestId] = await stop(t);
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-restartable");
      expect(t.fake.calls.accept).toHaveLength(0);
      expect(t.body(runId).state).toBe("settled-restartable");
      expect(work(t, "a").status).toBe("ready");
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-complete");
      const resumed = await t.service.resumeFromHandoff(t.h.command("resume-from-handoff", { selections: [] }));
      expect("error" in resumed ? resumed.error : resumed.result.kind).toBe("resumed-from-handoff");
      const claimed = await deliverScheduledStart(t.dispatch, "g");
      expect(claimed).toMatchObject({ kind: "claimed" });
      expect((claimed as { runId: string }).runId).not.toBe(runId);
      expect(t.body((claimed as { runId: string }).runId).state).toBe("starting");
    } finally { await t.h.dispose(); }
  });

  it("restarts a prepared run ccloop never saw (inspect absent) and removes the workspace A2 made", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      const runId = await t.claim();
      expect(stepA1(t.deps, runId)).toBe(true);
      expect(await stepA2(t.deps, runId)).toBe(true);
      const workspace = t.body(runId).drive.workspacePath as string;
      expect(existsSync(workspace)).toBe(true);
      const [requestId] = await stop(t);
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-restartable");
      expect(t.fake.calls.accept).toHaveLength(0);
      expect(t.fake.calls.inspect).toBeGreaterThan(0);
      expect(existsSync(workspace)).toBe(false);
      expect(work(t, "a").status).toBe("ready");
    } finally { await t.h.dispose(); }
  });

  it("restarts a run ccloop refused before writing anything (B accept-refused, Minor h), without asking ccloop again", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "refuse" }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "blocked");
      const [requestId] = await stop(t);
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-restartable");
      expect(work(t, "a").status).toBe("ready");
      // A deterministic refusal (exit 2) is already the proof: whether ccloop answers an inspect now is irrelevant.
      expect(t.fake.calls.inspect).toBe(0);
    } finally { await t.h.dispose(); }
  });

  it("does not restart a prepared run whose accept reached ccloop before a death (B-after-accept under stop): it is stopped and parked", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      const runId = await t.claim();
      const crashing = crashingAt(t, "B-after-accept");
      await t.until(crashing, () => crashing.crashed !== null);
      expect(t.body(runId)).toMatchObject({ state: "start-pending", executionId: null });
      const [requestId] = await stop(t);
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-recoverable");
      expect(t.fake.calls.accept).toHaveLength(1);
      expect(work(t, "a").status).toBe("held");
    } finally { await t.h.dispose(); }
  });
});

describe("a run whose start ccloop cannot confirm under a stop (plan deviation D-STOPINSPECT)", { timeout: loadScaledMs(60_000) }, () => {
  it("counts unknown inspections as B' does and, at the limit, turns the request outcome-unknown and leaves the run alone", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "unknown" }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "unknown");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "outcome-unknown");
      expect(requestBody(t, requestId!).failureCode).toBe("inspect-unknown");
      expect(t.fake.calls.inspect).toBe(INSPECT_UNKNOWN_LIMIT);
      // Blocking the run (what B' does at the limit) means nothing under a stop; the request is what must close.
      expect(t.body(runId)).toMatchObject({ state: "unknown", drive: { blockedAt: null, inspectUnknown: INSPECT_UNKNOWN_LIMIT } });
      expect(active(t, runId)).toBe(1);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-unresolved");
    } finally { await t.h.dispose(); }
  });
});

describe("a run already landing is not interrupted (spec §3, §11 C1; H5)", { timeout: loadScaledMs(60_000) }, () => {
  it("lands and settles as usual, then its request settles on its own; the task is done, not held", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "collected");
      const tip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "settled-recoverable" && t.body(runId).drive.cleanedUp === true);
      expect(t.fake.calls.handoff).toHaveLength(0);
      expect(t.body(runId).state).toBe("settled");
      expect(work(t, "a").status).toBe("done");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).not.toBe(tip);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-complete");
    } finally { await t.h.dispose(); }
  });

  it("settles the request after a death between the run's settle and the request's (R-H H-between-commit-and-settle)", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "collected");
      const [requestId] = await stop(t);
      const crashing = crashingAt(t, "H-between-commit-and-settle");
      await t.until(crashing, () => crashing.crashed !== null);
      expect(t.body(runId).state).toBe("settled");
      expect(requestState(t, requestId!)).toBe("request-pending");
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-recoverable");
      expect(work(t, "a").status).toBe("done");
    } finally { await t.h.dispose(); }
  });
});

describe("nothing arrives (spec §3 grace, §11 I3)", { timeout: loadScaledMs(60_000) }, () => {
  it("turns the request outcome-unknown past deadline + grace, keeps collecting without killing, and H-settles a late candidate", async () => {
    let behaviour: FakeBehaviour = "stoppable-silent";
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => behaviour }); try {
      const runId = await t.claim();
      let now = Date.now();
      const driver = createExecutionDriver({ ...t.deps, now: () => new Date(now) });
      await t.until(driver, () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "collecting");
      await driver.round();
      expect(requestState(t, requestId!)).toBe("collecting");
      // The deadline alone is not the bound: ccloop is given its kill grace plus the extra minute to answer.
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the bound is the run's frozen
      // killGraceMs (ccloop's answer at confirmation, 5 000 in this fixture) plus the extra minute, not the minute alone.
      const deadline = Date.parse(readHandoffRequest(t.h.store, "g", requestId!).request.deadlineAt);
      const killGraceMs = t.body(runId).killGraceMs as number;
      expect(killGraceMs).toBeGreaterThan(0);
      // Rewritten (ccloop consolidation step 1, controller ruling under the human's standing instruction of 2026-10-01, Orca session be653b22): the grace now waits the frozen recovery window + PARTIAL_FLUSH_MARGIN_MS when that is longer than killGraceMs.
      // This harness freezes a recovery window of 30_000, so the grace is max(5_000, 30_000 + 5_000) + 60_000 = 95_000.
      now = deadline + 95_000;
      await driver.round();
      expect(requestState(t, requestId!)).toBe("collecting");
      now = deadline + 95_001;
      await t.until(driver, () => requestState(t, requestId!) === "outcome-unknown");
      expect(t.body(runId).state).toBe("accepted");
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-unresolved");
      behaviour = "stoppable";
      await t.until(driver, () => requestState(t, requestId!) === "settled-recoverable");
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-complete");
    } finally { await t.h.dispose(); }
  });
});

describe("the grace is the run's own agent killGraceMs plus the fixed minute (spec §3; agent selection spec §6.6)", { timeout: loadScaledMs(60_000) }, () => {
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the killGraceMs is the one frozen at
  // confirmation (7 000 here, unlike the fixture's default 5 000 and the driver port's own answer 0, plan P23 m2), so
  // a grace taken from the port at run time, or from the default, would call the request unknown too early or too late.
  it("does not call a request outcome-unknown before the killGraceMs ccloop answers for the run's selection has passed", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable-silent", killGraceMs: 50_000 }); try {
      const runId = await t.claim();
      let now = Date.now();
      const driver = createExecutionDriver({ ...t.deps, now: () => new Date(now) });
      await t.until(driver, () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) === "collecting");
      const deadline = Date.parse(readHandoffRequest(t.h.store, "g", requestId!).request.deadlineAt);
      now = deadline + HANDOFF_EXTRA_GRACE_MS + 1;
      await driver.round();
      expect(requestState(t, requestId!)).toBe("collecting");
      // Rewritten (ccloop consolidation step 1, controller ruling under the human's standing instruction of 2026-10-01, Orca session be653b22): the grace now waits the frozen recovery window + PARTIAL_FLUSH_MARGIN_MS when that is longer than killGraceMs.
      // The frozen killGraceMs here is 50_000 (not the 7 000 named above), above this harness's frozen window + margin
      // (30_000 + 5_000), so it is still the run's frozen killGraceMs that decides the bound: max(50_000, 35_000) + 60_000;
      // a grace taken from the port (0) or the default (5 000) would give 95_000 and turn unknown too early.
      now = deadline + HANDOFF_EXTRA_GRACE_MS + 50_000;
      await driver.round();
      expect(requestState(t, requestId!)).toBe("collecting");
      now = deadline + HANDOFF_EXTRA_GRACE_MS + 50_001;
      await t.until(driver, () => requestState(t, requestId!) === "outcome-unknown");
    } finally { await t.h.dispose(); }
  });
});

describe("an unreadable start envelope under a stop (ccloop consolidation step 1, spec §6, §11)", { timeout: loadScaledMs(60_000) }, () => {
  // Controller ruling M1 (Task 4 fix round 1, Orca session be653b22): a frozen envelope that cannot be read is a corrupt
  // state; its recovery window counts as unusable -- the request still reaches outcome-unknown, instead of the window
  // read throwing and keeping it open for good. Final review I1 (controller ruling, same session): an unusable window
  // counts as Orca's default window, 60_000, so with this harness's killGraceMs 5_000 the grace is
  // max(5_000, 60_000 + 5_000) + 60_000 = 125_000 -- no shorter than a default run's (the earlier fixed 120_000 was).
  it("waits the default run's grace and then turns an undeliverable request outcome-unknown", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable-silent" }); try {
      const runId = await t.claim();
      let now = Date.now();
      const driver = createExecutionDriver({ ...t.deps, now: () => new Date(now) });
      await t.until(driver, () => t.body(runId).state === "accepted");
      const envelopeHash = t.body(runId).drive.envelopeHash as string;
      t.h.store.db.prepare("UPDATE execution_snapshots SET body=? WHERE hash=?").run("{}", envelopeHash);
      const [requestId] = await stop(t);
      const deadline = Date.parse(readHandoffRequest(t.h.store, "g", requestId!).request.deadlineAt);
      now = deadline + 125_000;
      await driver.round();
      expect(requestState(t, requestId!)).toBe("request-pending");
      now = deadline + 125_001;
      await t.until(driver, () => requestState(t, requestId!) === "outcome-unknown");
    } finally { await t.h.dispose(); }
  });
});

describe("blocked runs under a stop (spec §11 I1, §13.1 C-5, §13.2 I-3; H8)", { timeout: loadScaledMs(60_000) }, () => {
  it("closes a run blocked after its execution ended from its collected result, beside a running run", async () => {
    const t = await driverHarness([{ taskId: "a" }, { taskId: "b" }], { behaviour: (id) => id === "a" ? "exhausted" : "stoppable" }); try {
      const [a, b] = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await t.until(driver, () => t.body(a!).state === "blocked" && t.body(b!).state === "accepted");
      expect(t.body(a!).drive).toMatchObject({ blockedAt: "C", outcome: "exhausted" });
      await stop(t);
      await t.until(driver, () => [a!, b!].every((runId) => requestState(t, requestOf(t, runId)) === "settled-recoverable"));
      expect([t.body(a!).state, t.body(b!).state]).toEqual(["settled-recoverable", "settled-recoverable"]);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-complete");
    } finally { await t.h.dispose(); }
  });

  it("parks a run whose conflict the group cannot afford as held with a partial checkpoint (human ruling §13.1 C-5)", async () => {
    const t = await driverHarness([{ taskId: "a", targetPaths: ["shared.txt"] }, { taskId: "b", targetPaths: ["shared.txt"] }],
      { files: (id) => ({ "shared.txt": id === "a" ? "A\n" : "B\n" }) }); try {
      const ids = [await t.claim(), await t.claim()];
      const driver = t.driver();
      await t.until(driver, () => ids.some((id) => t.body(id).drive?.blockedReason === "reconcile-budget"), 120);
      const parked = ids.find((id) => t.body(id).drive?.blockedReason === "reconcile-budget")!;
      await stop(t);
      await t.until(driver, () => requestState(t, requestOf(t, parked)) === "settled-recoverable", 120);
      expect(t.body(parked)).toMatchObject({ state: "settled-recoverable", recoverable: true });
      expect(active(t, parked)).toBe(0);
      expect(work(t, t.body(parked).taskId).status).toBe("held");
      expect(JSON.parse(String(t.h.store.db.prepare("SELECT body FROM checkpoints WHERE id=?").get(t.body(parked).checkpointId)!.body)).result).toBe("partial");
    } finally { await t.h.dispose(); }
  });

  it("leaves a blocked run whose change already landed to a person: its request stays open (plan deviation D-LANDED)", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "landed");
      const landedCommit = t.body(runId).drive.landedCommit as string;
      expect(landedCommit).not.toBeNull();
      // E's own block (a settle that did not complete) leaves the landed change on orca/g.
      blockRun(t.deps, runId, "E", "settle-incomplete");
      const [requestId] = await stop(t);
      for (let i = 0; i < 5; i += 1) await driver.round();
      // Parking it held would have a continuation land the same change a second time (spec §3's one principle).
      expect(requestState(t, requestId!)).toBe("request-pending");
      expect(t.body(runId)).toMatchObject({ state: "blocked", drive: { blockedAt: "E", landedCommit } });
      expect(t.fake.calls.handoff).toHaveLength(0);
      expect(Number(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(runId)!.n)).toBe(0);
      // Tester #289 path A (follow-up J): nothing moves that request but a person's recovery-retry, so the stop is not
      // pending on it -- it is unresolved; the request itself is left open, never settled on the person's behalf.
      // mutation: drop the blocked-and-landed branch in deriveFrozenStopState -> handoff-pending, red
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-unresolved");
      expect(groupStopState(t.h.store, "g")).toBe("handoff-unresolved");
    } finally { await t.h.dispose(); }
  });
});

// Tester #289 path B (follow-up J): a blocked run under a stop whose collect keeps failing (its workspace's .git was gone,
// every collect a control-peer-exit) went to recordStepFailure each round: the request stayed `collecting` for good, the
// stop `handoff-pending`, and the same error was logged every ~2 s. The failure is now named once and the grace decides.
describe("a blocked run whose collect keeps failing under a stop (tester #289 path B)", { timeout: loadScaledMs(120_000) }, () => {
  it("names the failure once and turns the request outcome-unknown past deadline + grace", async () => {
    let peerGone = false;
    // "stoppable": once the request is latched every collect reaches duringCollect (a silent run answers before it).
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable",
      duringCollect: async () => { if (peerGone) throw new ControlError("control-peer-exit", "128:fatal: not a git repository"); } }); try {
      const runId = await t.claim();
      let now = Date.now();
      const driver = createExecutionDriver({ ...t.deps, now: () => new Date(now) });
      await t.until(driver, () => t.body(runId).state === "accepted");
      blockRun(t.deps, runId, "C", "control-peer-exit");
      peerGone = true;
      const [requestId] = await stop(t);
      const lines: string[] = [];
      const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { lines.push(String(chunk)); return true; });
      try {
        for (let i = 0; i < 6; i += 1) await driver.round();
        expect(requestState(t, requestId!)).toBe("collecting");
        // mutation: drop the once-per-message guard -> one line per round, red
        // Ruling (session 5d3d0c09): since #439 blockRun writes its own line, so the later error recorded once after the
        // original reason ("blocked at C: … | then: …") is a second, distinct line. The intent is unchanged -- nothing
        // repeats per round: each distinct line at most once, and the collect failure named exactly once.
        // mutation: drop the reason-changed guard before blockRun -> the "then:" line repeats, red
        const ours = lines.filter((line) => line.includes(runId));
        expect(ours.filter((line) => line.includes("handoff collect under stop")).length).toBe(1);
        expect(new Set(ours).size).toBe(ours.length);
        // This harness's grace is max(5_000, 30_000 + 5_000) + 60_000 (see "nothing arrives" above).
        now = Date.parse(readHandoffRequest(t.h.store, "g", requestId!).request.deadlineAt) + 95_001;
        // mutation: rethrow the collect failure instead of checking the grace -> stays collecting, red
        await t.until(driver, () => requestState(t, requestId!) === "outcome-unknown");
      } finally { spy.mockRestore(); }
      expect(t.body(runId)).toMatchObject({ state: "blocked", drive: { blockedAt: "C" } });
      expect(groupStopState(t.h.store, "g")).toBe("handoff-unresolved");
    } finally { await t.h.dispose(); }
  });
});

describe("deaths inside H (spec §9.2 R-H)", { timeout: loadScaledMs(60_000) }, () => {
  it("re-delivers the identical request after a death between delivery and its record (H-after-deliver); ccloop runs it once", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      const crashing = crashingAt(t, "H-after-deliver");
      await t.until(crashing, () => crashing.crashed !== null);
      expect(requestState(t, requestId!)).toBe("request-pending");
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-recoverable");
      expect(t.fake.calls.handoff).toHaveLength(2);
      expect(t.fake.calls.handoff[1]).toEqual(t.fake.calls.handoff[0]);
      expect(t.fake.calls.accept).toHaveLength(1);
    } finally { await t.h.dispose(); }
  });

  it("settles once after a death between reading the candidate and settling (H-after-candidate)", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable" }); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      const crashing = crashingAt(t, "H-after-candidate");
      await t.until(crashing, () => crashing.crashed !== null);
      expect(requestState(t, requestId!)).toBe("collecting");
      await t.until(t.driver(), () => requestState(t, requestId!) === "settled-recoverable");
      expect(Number(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(runId)!.n)).toBe(1);
    } finally { await t.h.dispose(); }
  });
});

// Task 4 fix round 1 (controller ruling T4-I1, 2026-09-25): D and R land through `landOnTip`, whose own worktree removal
// runs in a `finally` after the swap. When it throws, the change is on orca/g but the run is blocked with no
// `landedCommit`. Parking that run held would have a continuation land the same change a second time (spec §3).
const checkpointsOf = (t: Awaited<ReturnType<typeof driverHarness>>, runId: string): number =>
  Number(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM checkpoints WHERE run_id=?").get(runId)!.n);

describe("a landing whose worktree removal failed after the swap (controller ruling T4-I1)", { timeout: loadScaledMs(60_000) }, () => {
  it("leaves a run blocked at D whose change is already on orca/g to a person, as D-LANDED does: its request stays open", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "collected");
      const tip = git(t.repo, "rev-parse", "refs/heads/orca/g");
      // A locked worktree refuses `worktree remove --force`, so landOnTip's `finally` throws after the swap.
      const locking = createExecutionDriver({ ...t.deps, beforeCas: async () => { git(t.repo, "worktree", "lock", landingPathOf(t.deps.roots, runId)); } });
      await t.until(locking, () => t.body(runId).state === "blocked");
      const landed = git(t.repo, "rev-parse", "refs/heads/orca/g");
      expect(landed).not.toBe(tip);
      expect(git(t.repo, "log", "-1", "--format=%b", landed)).toContain(`Orca-Run: ${runId}`); // #720: the landing names its run
      expect(t.body(runId).drive).toMatchObject({ blockedAt: "D", landedCommit: null });
      const [requestId] = await stop(t);
      const driver = t.driver();
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(requestState(t, requestId!)).toBe("request-pending");
      expect(t.body(runId)).toMatchObject({ state: "blocked", drive: { blockedAt: "D", landedCommit: null } });
      expect(checkpointsOf(t, runId)).toBe(0);
      expect(work(t, "a").status).not.toBe("held");
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(landed);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-pending");
    } finally { await t.h.dispose(); }
  });

  it("leaves a run blocked at R whose reconciled merge is already on orca/g to a person: its request stays open", async () => {
    const t = await driverHarness([{ taskId: "a", targetPaths: ["shared.txt"] }, { taskId: "b", targetPaths: ["shared.txt"] }],
      { files: (id) => ({ "shared.txt": id === "a" ? "A\n" : "B\n" }) }); try {
      // As tests/control/driverReconcile.test.ts's `twoConflicting`: a reconciliation that succeeds, and a group that can afford it.
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
      await writeFile(t.deps.agentsTablePath, JSON.stringify({ status: "succeeded", spent: 7, holdMs: 0, files: { "shared.txt": "A\nB\n" } }));
      const limit = readControlGroup(t.h.store, "epoch-test", "g").ledger.groupLimit;
      const raised = t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: limit.tokens! + 10_000_000 } }));
      if ("error" in raised) throw new Error(`set-limit refused: ${JSON.stringify(raised.error)}`);
      const ids = [await t.claim(), await t.claim()];
      const reconciling = () => ids.filter((id) => t.body(id).state === "reconciling");
      const locking = createExecutionDriver({ ...t.deps, beforeCas: async () => {
        for (const id of reconciling()) git(t.repo, "worktree", "lock", landingPathOf(t.deps.roots, id));
      } });
      const deadline = Date.now() + loadScaledMs(30_000);
      const blockedAtR = () => ids.find((id) => t.body(id).state === "blocked" && t.body(id).drive.blockedAt === "R");
      while (Date.now() < deadline && !(blockedAtR() !== undefined && ids.some((id) => t.body(id).state === "settled"))) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        await locking.round();
      }
      const runId = blockedAtR()!;
      expect(runId).toBeDefined();
      const landed = git(t.repo, "rev-parse", "refs/heads/orca/g");
      expect(git(t.repo, "log", "-1", "--format=%b", landed)).toContain(`Orca-Run: ${runId}`); // #720: the landing names its run
      expect(t.body(runId).drive.landedCommit).toBeNull();
      const [requestId] = await stop(t);
      const driver = t.driver();
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(requestState(t, requestId!)).toBe("request-pending");
      expect(t.body(runId)).toMatchObject({ state: "blocked", drive: { blockedAt: "R", landedCommit: null } });
      expect(checkpointsOf(t, runId)).toBe(0);
      expect(git(t.repo, "rev-parse", "refs/heads/orca/g")).toBe(landed);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-pending");
    } finally { await t.h.dispose(); }
  });

  it("does not park a run blocked at D when the branch cannot be read to prove its change absent", async () => {
    const t = await driverHarness([{ taskId: "a" }]); try {
      const runId = await t.claim();
      await t.until(t.driver(), () => t.body(runId).state === "collected");
      const blind = createExecutionDriver({ ...t.deps, resolveRepository: () => { throw new Error("repository gone"); } });
      await t.until(blind, () => t.body(runId).state === "blocked");
      expect(t.body(runId).drive).toMatchObject({ blockedAt: "D", blockedReason: "repository-path", landedCommit: null });
      const [requestId] = await stop(t);
      for (let i = 0; i < 5; i += 1) await blind.round();
      expect(requestState(t, requestId!)).toBe("request-pending");
      expect(checkpointsOf(t, runId)).toBe(0);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-pending");
    } finally { await t.h.dispose(); }
  });
});

// Task 4 fix round 1 (review finding 2): each of Web spec §6.2's hard conditions, alone, makes the H-settled
// checkpoint one a continuation may not start from, and names itself -- a condition that stopped being checked
// would hand a continuation a checkpoint with an open question, a hole in its evidence or unbooked usage.
describe("a stop whose checkpoint fails one hard condition is settled unrecoverable by name (Web spec §6.2)", { timeout: loadScaledMs(60_000) }, () => {
  const settlesUnrecoverable = async (behaviour: FakeBehaviour, failureCode: string): Promise<void> => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => behaviour }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      await t.until(driver, () => requestState(t, requestId!) !== "request-pending" && requestState(t, requestId!) !== "collecting");
      expect(requestBody(t, requestId!)).toMatchObject({ state: "settled-unrecoverable", failureCode });
      expect(t.body(runId)).toMatchObject({ state: "settled-unrecoverable", recoverable: false, failureCode });
      expect(checkpointsOf(t, runId)).toBe(1);
      expect(readStopIntent(t.h.store, "g")!.state).toBe("handoff-partial");
    } finally { await t.h.dispose(); }
  };

  it("an open request id in the candidate: unresolved-requests", () => settlesUnrecoverable("stoppable-unresolved", "unresolved-requests"));
  it("evidence the candidate names as missing: missing:<what>", () => settlesUnrecoverable("stoppable-missing", "missing:evidence-lost"));
  it("a usage event past a gap that was never booked: usage-unsettled", () => settlesUnrecoverable("stoppable-usage-gap", "usage-unsettled"));
  it("a handoff usage that turned unknown after it was observed: usage-unsettled", () => settlesUnrecoverable("stoppable-handoff-usage-unknown", "usage-unsettled"));
});

describe("delivery and inspection under a stop (Task 4 fix round 1, review finding 2)", { timeout: loadScaledMs(60_000) }, () => {
  it("does not take an acknowledgement of some other request as delivery of this one: the request stays request-pending", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "stoppable-wrong-ack" }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "accepted");
      const [requestId] = await stop(t);
      for (let i = 0; i < 5; i += 1) await driver.round();
      expect(t.fake.calls.handoff.length).toBeGreaterThan(1);
      expect(requestState(t, requestId!)).toBe("request-pending");
      expect(t.body(runId).state).toBe("accepted");
      expect(checkpointsOf(t, runId)).toBe(0);
    } finally { await t.h.dispose(); }
  });

  it("takes an inspection that proves the execution stopped as its identity, and settles the request from there", async () => {
    const t = await driverHarness([{ taskId: "a" }], { behaviour: () => "lost-accept" }); try {
      const runId = await t.claim();
      const driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "unknown");
      const [requestId] = await stop(t);
      await t.until(driver, () => !["request-pending", "collecting"].includes(requestState(t, requestId!)));
      expect(t.fake.calls.inspect).toBe(1);
      expect(requestState(t, requestId!)).toBe("settled-recoverable");
      expect(t.body(runId)).toMatchObject({ executionId: `execution-${runId}` });
    } finally { await t.h.dispose(); }
  });
});
