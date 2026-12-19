// Issue #199: an agent polling a long run needs the group's state, completion, counts and blockers, not the ~100 KB
// full view. `group brief` reads the summary route itself; `group show` keeps its bytes.
import { createServer } from "node:http";
import express from "express";
import { describe, expect, it } from "vitest";
import { registerControlReadRoutes } from "../../src/panel/controlApi.js";
import { requirementHarness } from "../control/fixtures/requirementHarness.js";
import { ROUND_ONE } from "../control/fixtures/requirementOutputs.js";
import { cli, fakePanel } from "./fixtures/fakePanel.js";

const VIEW = {
  schema: "orca-control-group-v1", epoch: "e", changeSeq: 11,
  summary: { groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 7, projectionSeq: 4, stopMode: null, stopState: null,
    claimBlocked: false, recoveryBlockerCount: 0, completion: { done: 2, total: 6 }, goal: "ship", branch: "orca/g-alpha",
    counts: { idle: 2, running: 1, waiting: 0, blocked: 1, done: 2 }, updatedAt: 5, archived: false, executionPending: true, overGrant: true },
  proposal: {}, allocations: [], ledger: {}, workItems: [], runs: [], checkpoints: [],
};

const routes = { "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 11, resetRequired: false, groups: [{ groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 7 }] } }, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary } }, "GET groups/g-alpha": { status: 200, body: VIEW } };

describe("group brief (issue 199)", () => {
  it.each([false, true])("binds same-tree evidence to the delivered tip when a newer tip is recorded (bad source: %s)", async (badSource) => {
    const tip = "a".repeat(40), deliveredTip = "b".repeat(40), commit = "c".repeat(40);
    const acceptance = { tip, result: "passed", commands: [], at: 1, fullSuite: { command: "npm test", suggestion: null, exits: ["0"], flaky: false } };
    const deliveredAcceptance = { tip: deliveredTip, commit, result: "not-needed", why: "same-tree", commands: [], at: 2 };
    const brief = { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance, deliveredAcceptance };
    const tipEvidence = { state: "unverified", tip, at: 1, command: "npm test" };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 200, body: {
      schema: "orca-suite-count-evidence-v1", epoch: "e", groupId: "g-alpha", projectionSeq: 4,
      tip: tipEvidence, delivered: { state: "same-tree", tip: deliveredTip, commit, at: 2, source: badSource ? tipEvidence : { state: "not-recorded" } },
      brief, sampledAt: 1, checkoutObservation: { state: "omitted", observedAt: 1 },
    } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code).toBe(0);
    expect(out.stderr.includes("inconsistent")).toBe(badSource);
    expect(out.stdout.includes("Suite test-count completeness was not verified.")).toBe(!badSource);
  });

  it("uses the matched paired brief and displays the suite-count advisory", async () => {
    const tip = "a".repeat(40);
    const acceptance = { tip, result: "passed", commands: [], at: 1, fullSuite: { command: "npm test", suggestion: null, exits: ["0"], flaky: false } };
    const brief = { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 200, body: {
      schema: "orca-suite-count-evidence-v1", epoch: "e", groupId: "g-alpha", projectionSeq: 4,
      tip: { state: "unverified", tip, at: 1, command: "npm test" }, delivered: { state: "no-target" },
      brief, sampledAt: 1, checkoutObservation: { state: "omitted", observedAt: 1 },
    } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("Suite test-count completeness was not verified.");
  });

  it.each(["group", "sequence", "tip", "tip-at", "delivered-tip", "delivered-commit", "delivered-at", "source-at"] as const)(
    "rejects individually valid paired evidence with a mismatching %s", async (mismatch) => {
      const tip = "a".repeat(40), commit = "c".repeat(40);
      const acceptance = { tip, result: "passed", commands: [], at: 1, fullSuite: { command: "npm test", suggestion: null, exits: ["0"], flaky: false } };
      const deliveredAcceptance = { tip, commit, result: "not-needed", why: "same-tree", commands: [], at: 2 };
      const brief = { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance, deliveredAcceptance };
      const source = { state: "unverified", tip, at: mismatch === "source-at" ? 3 : 1, command: "npm test" };
      const pair = { schema: "orca-suite-count-evidence-v1", epoch: "e", groupId: mismatch === "group" ? "other" : "g-alpha", projectionSeq: mismatch === "sequence" ? 5 : 4,
        tip: { state: "unverified", tip: mismatch === "tip" ? "b".repeat(40) : tip, at: mismatch === "tip-at" ? 3 : 1, command: "npm test" },
        delivered: { state: "same-tree", tip: mismatch === "delivered-tip" ? "b".repeat(40) : tip, commit: mismatch === "delivered-commit" ? "d".repeat(40) : commit, at: mismatch === "delivered-at" ? 3 : 2, source: mismatch === "delivered-tip" ? { state: "not-recorded" } : source },
        brief, sampledAt: 1, checkoutObservation: { state: "omitted", observedAt: 1 } };
      const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 200, body: pair } });
      const out = await cli(["group", "brief", "g-alpha"], p.dir);
      expect(out.code).toBe(0);
      expect(out.stderr).toContain("inconsistent");
      expect(out.stdout).not.toContain("Suite test-count completeness was not verified.");
    });

  // #616 remainder: the panel leaves its brief out when it fails the brief's schema; the CLI says so by name and where,
  // and still prints the primary view, for brief and show alike.
  it.each(["brief", "show"] as const)("group %s names a brief the panel left out for its schema, and keeps the primary view", async (action) => {
    const p = await fakePanel({ ...routes, "GET groups/g-alpha": { status: 200, body: { ...VIEW, ledger: undefined } },
      "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 200, body: {
      schema: "orca-suite-count-evidence-v1", epoch: "e", groupId: "g-alpha", projectionSeq: 4, tip: { state: "not-recorded" }, delivered: { state: "no-target" },
      sampledAt: 1, briefOmitted: { reason: "brief-schema-mismatch", paths: ["brief.preexistingFailuresWaiting.0.explanations.0.runId"] },
    } } });
    const out = await cli(["group", action, "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("g-alpha");
    // mutation: drop the briefOmitted branch in readCountPair -> "invalid or inconsistent response", red
    expect(out.stderr).toBe("suite-count advisory unavailable: the panel's brief does not match its schema at brief.preexistingFailuresWaiting.0.explanations.0.runId (brief-schema-mismatch)\n");
  });

  it("rejects individually valid paired evidence for a different tip", async () => {
    const tip = "a".repeat(40);
    const acceptance = { tip, result: "passed", commands: [], at: 1, fullSuite: { command: "npm test", suggestion: null, exits: ["0"], flaky: false } };
    const brief = { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 200, body: {
      schema: "orca-suite-count-evidence-v1", epoch: "e", groupId: "g-alpha", projectionSeq: 4,
      tip: { state: "unverified", tip: "b".repeat(40), at: 1, command: "npm test" }, delivered: { state: "no-target" },
      brief, sampledAt: 1, checkoutObservation: { state: "omitted", observedAt: 1 },
    } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code).toBe(0);
    expect(out.stderr).toContain("inconsistent");
    expect(out.stdout).not.toContain("Suite test-count completeness was not verified.");
  });

  it("shows the advisory on a group view bound to the same epoch and record", async () => {
    const tip = "a".repeat(40);
    const acceptance = { tip, result: "passed", commands: [], at: 1, fullSuite: { command: "npm test", suggestion: null, exits: ["0"], flaky: false } };
    const brief = { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha": { status: 200, body: { ...VIEW, ledger: undefined, summary: { ...VIEW.summary, acceptance } } },
      "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 200, body: {
        schema: "orca-suite-count-evidence-v1", epoch: "e", groupId: "g-alpha", projectionSeq: 4,
        tip: { state: "unverified", tip, at: 1, command: "npm test" }, delivered: { state: "no-target" },
        brief, sampledAt: 1, checkoutObservation: { state: "omitted", observedAt: 1 },
      } } });
    const out = await cli(["group", "show", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("Suite test-count completeness was not verified.");
  });

  it("does not request advisory evidence after the primary brief fails", async () => {
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 404, body: { error: { code: "group-not-found", message: "missing" } } } });
    const out = await cli(["group", "brief", "g-alpha", "--json"], p.dir);
    expect(out.code).not.toBe(0);
    expect(p.requests.some((request) => request.path.includes("suite-count-evidence"))).toBe(false);
  });

  it("does not mistake a server error for an older panel just because its code says route-not-found", async () => {
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 500, body: { error: { code: "route-not-found", message: "server error" } } } });
    // #616: the advisory is read for the text view only (--json no longer reads it), so this runs without --json.
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code).toBe(0);
    expect(out.stderr).toContain("500");
    expect(out.stderr).not.toContain("unsupported panel");
  });

  it.each([
    [404, "route-not-found", "unsupported panel"],
    [404, "group-not-found", "group-not-found"],
    [403, "owner-required", "owner-required"],
    [500, "control-internal-error", "control-internal-error"],
  ])("preserves a primary brief when an optional read answers %i %s", async (status, code, expected) => {
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status, body: { error: { code, message: "refused" } } } });
    // #616: the advisory is read for the text view only, so the primary brief is checked as printed text.
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("g-alpha"); // #616
    expect(out.stderr).toContain(expected);
  });

  it("keeps a successful text brief when the separate advisory is unauthorized", async () => {
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 401, body: { error: { code: "login-required", message: "expired" } } } });
    // #616: the advisory is read for the text view only, so this runs without --json.
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("g-alpha"); // #616
    expect(out.stderr).toContain("login-required");
    expect(p.requests.some((request) => request.path.includes("suite-count-evidence"))).toBe(true);
  });

  // #616: under --json the advisory's result was discarded, yet its failure still printed "suite-count advisory
  // unavailable" on every poll. A JSON reader gets the primary body and no advisory read at all.
  it.each(["brief", "show"] as const)("group %s --json neither reads the advisory nor reports it unavailable", async (action) => {
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/suite-count-evidence?include=brief-v1": { status: 500, body: { error: { code: "control-internal-error", message: "boom" } } } });
    const out = await cli(["group", action, "g-alpha", "--json"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.json().body).toEqual(action === "brief" ? { schema: "orca-group-brief-v1", ...VIEW.summary } : VIEW);
    expect(out.stderr).not.toContain("suite-count advisory unavailable");
    expect(p.requests.some((request) => request.path.includes("suite-count-evidence"))).toBe(false);
  });
  it("returns only the group summary fields, not the full view", async () => {
    const p = await fakePanel(routes);
    const out = await cli(["group", "brief", "g-alpha", "--json"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    const body = out.json().body as Record<string, any>;
    expect(body.schema).toBe("orca-group-brief-v1");
    expect(body).toMatchObject({ groupId: "g-alpha", state: "running", completion: { done: 2, total: 6 }, counts: { blocked: 1 }, overGrant: true });
    expect(body).not.toHaveProperty("proposal");
    expect(body).not.toHaveProperty("workItems");
    expect(body).not.toHaveProperty("runs");
  });

  it("an older panel (no resolve-ids, #732) resolves a group prefix from group-ids, not the full summary (#497)", async () => {
    const p = await fakePanel({ ...routes, "GET group-ids": { status: 200, body: { groupIds: ["g-alpha"] } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(p.requests.some((request) => request.path === "group-ids")).toBe(true);
    // mutation: resolve the prefix from the summary again -> this request appears, red
    expect(p.requests.some((request) => request.path === "summary")).toBe(false);
  });

  it("explains that a passing acceptance and a not-passed requirement review are independent", async () => {
    const acceptance = { tip: "a".repeat(40), result: "passed", commands: [], at: 1,
      testChanges: { base: "b".repeat(40), paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64),
        disposition: { tip: "a".repeat(40), digest: "d".repeat(64), by: "user:owner", note: "approved" } } };
    const requirementReview = { state: "not-passed", why: "rounds-exhausted", rounds: [], autoFixRounds: 2,
      problem: "requirement-review-not-passed:rounds-exhausted" };
    const p = await fakePanel({
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 11, resetRequired: false, groups: [{ groupId: "g-alpha", repoId: "repo-1", state: "review", commandRevision: 7 }] } },
      // #668: the review's problem and answers are the server's groupProblems; the CLI renders them.
      "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance, requirementReview,
        groupProblems: [{ code: requirementReview.problem, why: "rounds-exhausted", next: ["orca group review-fix g-alpha --goal '<what to fix>'", "orca group review-rerun g-alpha --note '<what to look at>'"] }] } },
    });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("acceptance: passed");
    // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): the next action is the problem block's.
    expect(out.stdout).toContain("requirement review: not-passed; independent of acceptance, with its own problem and next action");
    expect(out.stdout).toContain("next: orca group review-fix g-alpha --goal '<what to fix>'");
    expect(out.stdout).toContain("test changes: accepted by user:owner on aaaaaaaaaaaa");
  });

  it("group brief prints acceptance comparison reasons and red retry evidence", async () => {
    const acceptance = { tip: "a".repeat(40), result: "failed", commands: [{ command: "npm test || npm test", exit: "0", ms: 1 }], at: 1,
      problem: "group-acceptance-failed:npm test || npm test",
      fullSuite: { command: "npm test || npm test", suggestion: null, exits: ["1", "0"], flaky: true,
        invocationTests: [79, 79], baselineCount: { state: "unavailable", tests: null, source: "base-suite" } },
      evidence: { cwd: null, head: "a".repeat(40), trackedFiles: 3, testFiles: 1, tests: 79, suiteTests: [79, 79], baselineTests: null,
        baselineCount: { state: "unavailable", tests: null, source: "base-suite" } },
      identityComparisons: [{ command: "npm test || npm test", base: "b".repeat(40), setupDigest: "s".repeat(64), reporter: "node-test-tap-v1", baselineSource: "unavailable",
        tipAttempts: [{ exit: "1", failureIdentityStatus: "ambiguous", failureIdentities: [], reportedFailures: 1, blockCount: 1, tests: 79, tail: "malformed TAP" },
          { exit: "0", reportedFailures: 0, blockCount: 1, tests: 79, tail: "green retry" }], baseIdentities: [], tipIdentities: [], reason: "non-comparable" }] };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary,
      acceptance, groupProblem: { code: acceptance.problem, why: "group-acceptance-failed", next: ["orca group recheck g-alpha"] } } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("comparison: npm test || npm test — non-comparable: red output from the tip or the base could not be used to compare failing tests");
    expect(out.stdout).toContain("npm test || npm test invocation exits: 1, 0; red branch reported 1 failure in 1 test summary");
    expect(out.stdout).toContain("full-suite count comparison unavailable at the base");
  });

  it("group brief retains delivered shortfall counts and offers a runnable recheck, not a waiver", async () => {
    const deliveredAcceptance = { tip: "a".repeat(40), commit: "c".repeat(40), result: "failed", commands: [{ command: "npm test", exit: "0", ms: 1 }], at: 1,
      problem: "delivered-acceptance-failed:npm test",
      evidence: { cwd: null, head: "c".repeat(40), trackedFiles: 4, testFiles: 2, tests: 79, suiteTests: [79], baselineTests: 552,
        baselineCount: { state: "counted", tests: 552, source: "base-suite" }, shortfall: { tests: 79, baselineTests: 552 } } };
    const receipt = { kind: "acceptance-recheck-requested", groupId: "g-alpha", tip: deliveredAcceptance.tip };
    const p = await fakePanel({
      ...routes,
      "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary,
        deliveredAcceptance, groupProblem: { code: deliveredAcceptance.problem, why: "delivered-acceptance-failed", next: ["orca group recheck g-alpha"] } } },
      "POST groups/g-alpha/acceptance/recheck": { status: 200, body: { commandId: "c", commandRevision: 8, result: receipt } },
    });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // Copy the whole command, not just its first three arguments: stray explanatory text also breaks it.
    const command = /^next: orca (.+)$/m.exec(out.stdout)?.[1];
    expect(command).toBeDefined();
    const recheck = await cli([...command!.split(/\s+/), "--json"], p.dir);
    expect(recheck.code, recheck.stderr || recheck.stdout).toBe(0);
    expect(recheck.json().body.result).toEqual(receipt);
    expect(out.stdout).toContain("  suite counts: delivered commit 79 tests, base 552 tests");
    expect(out.stdout).toContain("  the delivered commit's suite ran 79 tests; the base ran 552");
    expect(out.stdout.split("\n")).toContain("next: orca group recheck g-alpha");
    expect(out.stdout).not.toContain("waive-acceptance");
  });

  // Tester #552: an accepted requirement's group stays `draft` until its plan is confirmed; the brief named no next
  // step, so a CLI user who looked later did not know `group confirm` was what it waited for. Audit 2026-12-03: the line
  // said "waits for a person" for every draft, also one Orca confirms itself, which sent a person to do it by hand.
  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("a draft group's brief names the confirm step only when a person must take it; a running one says nothing", async () => {
    const briefOf = async (extra: Record<string, unknown>) => {
      const p = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, state: "draft", ...extra } } });
      const out = await cli(["group", "brief", "g-alpha"], p.dir);
      expect(out.code, out.stderr).toBe(0);
      return out.stdout;
    };
    // mutation: drop the draft line -> red
    expect(await briefOf({ awaitingConfirm: "limited" })).toContain("next: orca group confirm g-alpha   (g-alpha has a token limit, so Orca does not confirm it; orca proposal show g-alpha shows its budget first)");
    // #749 follow-up: the same words orca status prints for this wait (one source, confirmWait.ts).
    // mutation: give the brief its own wording again -> red
    // #551: the confirm this one needs carries --without-full-suite, as orca status prints it.
    expect(await briefOf({ awaitingConfirm: "full-suite-unset" })).toContain("next: orca group confirm g-alpha --without-full-suite   (");
    // mutation: print the person line whatever awaitingConfirm says (the line before the audit) -> red
    const auto = await briefOf({});
    expect(auto).not.toContain("orca group confirm");
    const running = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, awaitingConfirm: "limited" } } });
    // mutation: print it for every state -> red
    const runningOut = (await cli(["group", "brief", "g-alpha"], running.dir)).stdout;
    expect(runningOut).not.toContain("orca group confirm");
  });

  it("group brief shows a pending test change, its paths, and the person command", async () => {
    const acceptance = { tip: "a".repeat(40), result: "test-change-pending", commands: [], at: 1, problem: "test-change-pending",
      testChanges: { base: "b".repeat(40), paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64), pendingResult: "passed" } };
    const p = await fakePanel({
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 11, resetRequired: false, groups: [{ groupId: "g-alpha", repoId: "repo-1", state: "review", commandRevision: 7 }] } },
      "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, acceptance, groupProblem: {
        code: "test-change-pending", why: "test-change-pending", next: [`orca group accept-test-changes g-alpha --note '<why>' --tip ${"a".repeat(40)} --digest ${"d".repeat(64)} --as-person`],
      } } },
    });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): the record's facts head the acceptance
    // section; the problem line and its command are the server's groupProblem, rendered as sent.
    expect(out.stdout).toContain("acceptance: test-change-pending on orca/g-alpha at aaaaaaaaaaaa (approve these exact test paths and tip, or restore them)");
    expect(out.stdout.split("\n")).toContain("problem: test-change-pending");
    expect(out.stdout).toContain("  changed test paths: tests/a.test.ts");
    // Ruling (Orca session 2ccd35ef, 2026-12-17): bind #721 advice to the current assessed tip and digest. #668: the
    // server binds it (groupProblemAnswers.ts acceptanceTestChangeAnswers); the CLI no longer rebinds a panel's template.
    expect(out.stdout).toContain(`next: orca group accept-test-changes g-alpha --note '<why>' --tip ${acceptance.tip} --digest ${acceptance.testChanges.digest} --as-person`);
  });

  it("a blocked group brief labels the exhausted review-fix and offers its safe person exit", async () => {
    const groupId = "journal-dogfood-20261126-1";
    const next = `orca group review-accept ${groupId} --note '<why accept after the fix stopped>'`;
    const p = await fakePanel({
      "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 11, resetRequired: false, groups: [{ groupId, repoId: "repo-1", state: "blocked", commandRevision: 7 }] } },
      [`GET groups/${groupId}/brief`]: { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, groupId, state: "blocked",
        groupProblem: { code: "requirement-review-fix-exhausted", why: "attempt-accept-refused:criteria-modified:test/a.test.ts", next: [next] },
        card: { firstFailure: { taskId: "review-fix-2", cause: "terminal:exhausted", next } } } },
    });
    const out = await cli(["group", "brief", groupId], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain(`problem: terminal:exhausted — task review-fix-2`);
    expect(out.stdout).toContain("problem: requirement-review-fix-exhausted (attempt-accept-refused:criteria-modified:test/a.test.ts)");
    expect(out.stdout).toContain(`next: ${next}`);
  });

  // #557: the conflicts the person accepted with --despite-conflicts stay visible on the group, not only in the draft history.
  it("group brief warns about conflicts the person accepted, and says nothing without them", async () => {
    const acceptedConflicts = { draftNo: 1, acceptedAt: "2026-01-01T00:00:00.000Z", acceptedBy: "user:owner",
      entries: [{ criterion: "AC1", why: "exporter no longer runs beside images" }, { criterion: "\"a cli/ module\"", why: "no task writes cli/" }] };
    const withConflicts = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary,
      requirement: { roundNo: 1, acceptedConflicts } } } });
    const shown = await cli(["group", "brief", "g-alpha"], withConflicts.dir);
    expect(shown.code, shown.stderr).toBe(0);
    // mutation: drop the requirement projection or the warning line -> red
    expect(shown.stdout).toContain("accepted conflicts: 2 (draft 1, accepted by user:owner): AC1, \"a cli/ module\"");
    const clean = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary,
      requirement: { roundNo: 1 } } } });
    const plain = await cli(["group", "brief", "g-alpha"], clean.dir);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stdout).not.toContain("accepted conflicts");
  });

  // #542 A9 (spec 2026-12-02 edit-accepted-criterion-lite §2.5): an amended criterion shows both texts, the person and the
  // review round it followed, in group brief and requirement show; nothing without amendments.
  it("group brief and requirement show print each criterion amendment with both texts", async () => {
    const criterionAmendments = [{ n: 1, ac: "AC1", from: "rb-json runs after rb-report", text: "rb-json stays parallel", note: "my answer said so",
      by: "user:owner", at: "2026-12-02T01:02:03.000Z", afterRound: 2 }];
    const line = "AC1 amended #1 after review round 2 by user:owner at 2026-12-02T01:02:03.000Z: \"rb-json runs after rb-report\" -> \"rb-json stays parallel\" (my answer said so); the requirement document keeps the accepted text";
    const amended = await fakePanel({ ...routes,
      "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, requirement: { roundNo: 1, criterionAmendments } } },
      "GET groups/g-alpha/requirement": { status: 200, body: { schema: "orca-requirement-view-v1", requirement: { criterionAmendments }, drafts: [] } } });
    // mutation: drop the line from reads.ts (brief, or show) -> red
    const brief = await cli(["group", "brief", "g-alpha"], amended.dir);
    expect(brief.code, brief.stderr).toBe(0);
    expect(brief.stdout).toContain(line);
    const show = await cli(["requirement", "show", "g-alpha"], amended.dir);
    expect(show.code, show.stderr).toBe(0);
    expect(show.stdout).toContain(line);
    const clean = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, requirement: { roundNo: 1 } } } });
    expect((await cli(["group", "brief", "g-alpha"], clean.dir)).stdout).not.toContain("amended #");
  });

  it("keeps group show's full body unchanged", async () => {
    const p = await fakePanel(routes);
    const out = await cli(["group", "show", "g-alpha", "--json"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.json().body).toEqual(VIEW);
  });

  // Read-degrade spec 2026-12-19 (human-approved rule, criterion changed: #546 pinned a refusal with next commands): a group
  // still clarifying has no full view, so `group show` answers its requirement view -- exit 0, its state at .body.summary.
  it("answers a clarifying group's requirement view, exit 0; any other refusal stands", async () => {
    const requirementView = { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", state: "archived", storedState: "clarifying", archived: true },
      requirement: { idea: "count notes" }, rounds: [{ roundNo: 1, state: "interrupted", calls: [{ runId: "run-1" }] }], drafts: [] };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha": { status: 422, body: { error: { code: "requirement-not-split", message: "requirement-not-split" } } },
      "GET groups/g-alpha/requirement": { status: 200, body: requirementView } });
    // mutation: drop the requirement-not-split fallback in group show's compose -> exit 2, red
    const json = await cli(["group", "show", "g-al", "--json"], p.dir);
    expect(json.code, json.stderr).toBe(0);
    expect(json.json().body).toEqual(requirementView);
    const text = await cli(["group", "show", "g-al"], p.dir);
    expect(text.code, text.stderr).toBe(0);
    // mutation: format the requirement view as a group view (formatWithUnestimated) -> crash on .summary.groupId lines or no lead line, red
    expect(text.stdout).toContain("group g-alpha was archived while clarifying its requirement (never split into tasks)");
    expect(text.stdout).toContain("run-1");
    // mutation: fall back on any refusal -> group-not-found is answered with a requirement read, red
    const missing = await fakePanel({ ...routes, "GET groups/g-alpha": { status: 404, body: { error: { code: "group-not-found", message: "group-not-found" } } },
      "GET groups/g-alpha/requirement": { status: 200, body: requirementView } });
    const refused = await cli(["group", "show", "g-al", "--json"], missing.dir);
    expect(refused.code).toBe(2);
    expect(refused.json()).toMatchObject({ status: 404, body: { error: { code: "group-not-found" } } });
  });

  it("answers a clarifying group's brief while its full view is refused", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "clarify", output: ROUND_ONE }] });
    const app = express();
    app.use(express.json());
    registerControlReadRoutes(app, { store: x.store, epoch: "epoch", config: { readView: async () => ({}) } as never }, "web");
    const server = createServer(app);
    try {
      await x.until(() => x.round(1).state === "awaiting-answers");
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("address");
      const get = async (path: string) => {
        const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
        return { status: response.status, body: await response.json() as Record<string, unknown> };
      };
      expect(await get("/api/control/groups/r/brief")).toMatchObject({ status: 200, body: { schema: "orca-group-brief-v1", groupId: "r", state: "clarifying", requirement: { roundNo: 1 } } });
      // Tester #365(a): the brief names a done group's delivery only. A clarifying group has no integration copy yet, so
      // "keep" would be false there (batch D re-review Important 2).
      // Ruling (2026-11-18 tester batch D review): this assertion pinned "keep" for a clarifying group; that was the defect.
      expect((await get("/api/control/groups/r/brief")).body.delivery).toBeUndefined();
      expect(await get("/api/control/groups/r")).toMatchObject({ status: 422, body: { error: { code: "requirement-not-split" } } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await x.dispose();
    }
  });

  // Tester #500: the brief printed `card` through compact()'s 160-character cut, so a first failure's `next` command
  // arrived truncated and could not be pasted. The failure block carries the cause and the whole command on its own line.
  it("prints a first failure's cause and a next command longer than 160 characters in full (#500)", async () => {
    const groupId = "sprint-3layer-20261125-1";
    const next = `orca group set-limit ${groupId} --limit <a higher limit>  or  orca task accept-stopped-attempt ${groupId} task-with-a-rather-long-identifier-0001 --run run-0123456789abcdef`;
    expect(next.length).toBeGreaterThan(160);
    const card = { budget: { usedTokens: 1, limitTokens: null, reservedTokens: 0 }, firstFailure: { taskId: "t-7", cause: "group-cap-reached", next } };
    const summary = { status: 200, body: { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 11, resetRequired: false, groups: [{ groupId, repoId: "repo-1", state: "running", commandRevision: 7 }] } };
    const p = await fakePanel({ "GET summary": summary, [`GET groups/${groupId}/brief`]: { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, groupId, card } } });
    const out = await cli(["group", "brief", groupId], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("failure: group-cap-reached — task t-7");
    expect(out.stdout).toContain(`  next: ${next}`);
    // `card` stays in the output for whoever greps it; tester #731: laid out as a block, never cut at 160 characters.
    expect(out.stdout).toMatch(/^card:$/m);
    expect(out.stdout).not.toContain("…");
  });

  it("prints a first failure without a next command as its cause alone, never an empty next line (#500)", async () => {
    const card = { firstFailure: { taskId: "t-2", cause: "task-blocked" } };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, card } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("failure: task-blocked — task t-2");
    expect(out.stdout).not.toContain("next:");
  });

  // Tester #605: a settled required check carried a cause and no exit. The brief now names the retry and, on its own line,
  // the owner's second command (accept the attempt) so each can be copied.
  it("names the observed command on a line separate from the next action (#605)", async () => {
    const card = { firstFailure: { taskId: "t-3", cause: "required-check-failed", next: "orca task retry g-alpha t-3", failingCommand: "npm test" } };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, card } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("  Failed check: npm test\n  next: orca task retry g-alpha t-3");
  });

  it("prints both exits of a settled required check (#605)", async () => {
    const card = { firstFailure: { taskId: "t-3", cause: "required-check-failed", next: "orca task retry g-alpha t-3",
      alternatives: ["orca task accept-attempt g-alpha t-3 --run run-9 --note '<why its last attempt is acceptable>'"] } };
    const p = await fakePanel({ ...routes, "GET groups/g-alpha/brief": { status: 200, body: { schema: "orca-group-brief-v1", ...VIEW.summary, card } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("failure: required-check-failed — task t-3");
    expect(out.stdout).toContain("  next: orca task retry g-alpha t-3");
    expect(out.stdout).toContain("  or: orca task accept-attempt g-alpha t-3 --run run-9 --note '<why its last attempt is acceptable>'");
  });
});
