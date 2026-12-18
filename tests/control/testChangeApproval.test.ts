/**
 * #721 (spec 2026-12-19 review-accepts-test-changes, Revision 2): the one rule that lets the requirement review's round
 * accept a group's changes to pre-existing tests, read from crafted records (no driver), and the delivered carry's
 * settle-time check. The driver paths are in reviewAcceptsTestChanges.test.ts.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testChangeTexts } from "../../src/control/requirementReview.js";
import { carriedTipDisposition, classifyDeliveredAcceptance } from "../../src/control/deliveredAcceptance.js";
import { reviewTestChangeDecision } from "../../src/control/testChangeApproval.js";
import type { RequirementReview, ReviewRound } from "../../src/control/requirementReviewRecord.js";

const TIP = "a".repeat(40), DIGEST = "d".repeat(64), PATH = "tests/snap.test.ts";
const pending = (changes: Record<string, unknown> = {}) => ({ tip: TIP, result: "test-change-pending",
  testChanges: { paths: [PATH], weakeningSignals: [], digest: DIGEST, pendingResult: "passed" as const, ...changes } });
const round = (over: Partial<ReviewRound> = {}): ReviewRound => ({ roundNo: 1, tip: TIP, runId: "run-1", at: 1, result: "passed", summary: "ok",
  criteria: [{ id: "AC1", verdict: "met", evidence: [{ path: "a", line: 1 }], missing: null }],
  testChanges: { tip: TIP, digest: DIGEST, blockers: [], answers: [{ path: PATH, verdict: "follows-requirement", criteria: ["AC1"], because: "AC1 asks for it" }] }, ...over });
const review = (rounds: ReviewRound[], state: RequirementReview["state"] = "passed"): RequirementReview => ({ state, rounds, autoFixRounds: 0 });

describe("reviewTestChangeDecision (#721 R2-R8)", () => {
  it("accepts when the counting round passed and explains every path", () => {
    expect(reviewTestChangeDecision(pending(), review([round()]))).toMatchObject({ accept: true, round: { roundNo: 1 } });
  });

  it("decides nothing for a record with no pending test change", () => {
    expect(reviewTestChangeDecision({ ...pending(), result: "passed" }, review([round()]))).toBeNull();
    expect(reviewTestChangeDecision(pending({ paths: [] }), review([round()]))).toBeNull();
    expect(reviewTestChangeDecision(null, review([round()]))).toBeNull();
  });

  it("a review not passed, or a round in flight, does not count", () => {
    // mutation: drop the review-state check -> accepted
    expect(reviewTestChangeDecision(pending(), review([round()], "reviewing"))).toEqual({ accept: false, roundNo: 1, blockers: ["review-not-passed:reviewing"] });
    expect(reviewTestChangeDecision(pending(), review([round({ result: "not-met" })], "fixing"))).toEqual({ accept: false, roundNo: 1, blockers: ["review-not-passed:fixing"] });
  });

  it("a later round on another tip leaves this record without a counting round", () => {
    // mutation: take the last round on the record's tip whatever follows it -> accepted
    expect(reviewTestChangeDecision(pending(), review([round(), round({ roundNo: 2, tip: "b".repeat(40) })]))).toEqual({ accept: false, roundNo: null, blockers: ["review-not-passed:passed"] });
    expect(reviewTestChangeDecision(pending(), review([]))).toEqual({ accept: false, roundNo: null, blockers: ["not-reviewed"] });
  });

  it("the round must have been shown this tip and path digest", () => {
    expect(reviewTestChangeDecision(pending(), review([round({ testChanges: undefined })]))).toEqual({ accept: false, roundNo: 1, blockers: ["not-reviewed"] });
    // mutation: drop the digest check -> accepted
    expect(reviewTestChangeDecision(pending({ digest: "e".repeat(64) }), review([round()]))).toEqual({ accept: false, roundNo: 1, blockers: ["stale-digest"] });
    expect(reviewTestChangeDecision(pending(), review([round({ testChanges: { ...round().testChanges!, tip: "c".repeat(40) } })]))).toEqual({ accept: false, roundNo: 1, blockers: ["stale-tip"] });
  });

  it("a cited criterion must be met in the round (N2)", () => {
    const cites = (criteria: string[]) => round({ testChanges: { ...round().testChanges!, answers: [{ path: PATH, verdict: "follows-requirement", criteria, because: "x" }] } });
    // mutation: accept any cited id -> accepted
    expect(reviewTestChangeDecision(pending(), review([cites(["AC9"])]))).toEqual({ accept: false, roundNo: 1, blockers: [`criterion-not-met:${PATH}`] });
    expect(reviewTestChangeDecision(pending(), review([cites([])]))).toEqual({ accept: false, roundNo: 1, blockers: [`criterion-not-met:${PATH}`] });
  });

  it("every blocker is listed, a code blocker standing for its path", () => {
    const blocked = round({ testChanges: { ...round().testChanges!, blockers: [`not-shown:${PATH}`], answers: [] } });
    expect(reviewTestChangeDecision(pending({ weakeningSignals: [`skip-added:${PATH}`] }), review([blocked])))
      .toEqual({ accept: false, roundNo: 1, blockers: [`weakening:skip-added:${PATH}`, `not-shown:${PATH}`] });
  });
});

describe("the delivered carry (#721 S7)", () => {
  const disposition = { tip: TIP, digest: DIGEST, by: "user:owner", note: "intended", at: 1 };
  const accepted = { tip: TIP, result: "passed" as const, commands: [], at: 1, testChanges: { paths: [PATH], weakeningSignals: [], digest: DIGEST, disposition } };

  it("carries only the disposition the scan compared, still on the tip record at settle time", () => {
    expect(carriedTipDisposition(accepted, TIP, DIGEST)).toEqual(disposition);
    // mutation: drop the settle-time check -> a disposition the tip record no longer holds is carried
    expect(carriedTipDisposition({ ...accepted, testChanges: { ...accepted.testChanges, disposition: undefined } } as never, TIP, DIGEST)).toBeUndefined();
    expect(carriedTipDisposition({ ...accepted, testChanges: { ...accepted.testChanges, disposition: { ...disposition, digest: "e".repeat(64) } } }, TIP, DIGEST)).toBeUndefined();
    expect(carriedTipDisposition(accepted, TIP, undefined)).toBeUndefined();
  });

  it("a carried disposition keeps the delivered outcome and names the tip it came from", () => {
    const outcome = { failure: null, commands: [{ command: "true", exit: "0", ms: 1 }], suiteExits: [] };
    const changes = { paths: [PATH], weakeningSignals: [], digest: "f".repeat(64), base: "0".repeat(40) };
    const commit = "c".repeat(40);
    expect(classifyDeliveredAcceptance({ tip: TIP, commit }, outcome as never, accepted, 5, changes, disposition)).toMatchObject({ result: "passed",
      testChanges: { disposition: { tip: commit, digest: "f".repeat(64), by: "user:owner", note: "carried from the tip's approval: intended", carriedFrom: TIP, at: 5 } } });
    expect(classifyDeliveredAcceptance({ tip: TIP, commit }, outcome as never, accepted, 5, changes)).toMatchObject({ result: "test-change-pending", testChanges: { pendingResult: "passed" } });
  });
});

describe("which changed test files are text (#721 B2, decided by code)", () => {
  it("binary by git, a NUL byte past git's sniff window, a typechange and a mode-only change are not text", async () => {
    const repo = mkdtempSync(join(tmpdir(), "orca-test-texts-"));
    const run = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: repo, encoding: "utf8" }).trim();
    try {
      run("init", "-q");
      mkdirSync(join(repo, "tests"));
      writeFileSync(join(repo, ".gitattributes"), "tests/*.dat binary\n");
      const files: Record<string, string> = { "tests/text.test.ts": "expect(1).toBe(1);\n", "tests/early.bin": "a\u0000b\n", "tests/late.txt": `${"x".repeat(9_000)}\n`,
        "tests/attr.dat": "plain\n", "tests/mode.test.ts": "expect(2).toBe(2);\n", "tests/link.test.ts": "expect(3).toBe(3);\n" };
      for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
      run("add", "-A"); run("commit", "-qm", "base");
      const base = run("rev-parse", "HEAD");
      writeFileSync(join(repo, "tests/text.test.ts"), "expect(1).toBe(1);\nexpect(4).toBe(4);\n");
      writeFileSync(join(repo, "tests/early.bin"), "a\u0000c\n");
      writeFileSync(join(repo, "tests/late.txt"), `${"x".repeat(9_000)}\u0000\n`);
      writeFileSync(join(repo, "tests/attr.dat"), "changed\n");
      chmodSync(join(repo, "tests/mode.test.ts"), 0o755);
      unlinkSync(join(repo, "tests/link.test.ts")); symlinkSync("text.test.ts", join(repo, "tests/link.test.ts"));
      run("add", "-A"); run("commit", "-qm", "tip");
      const tip = run("rev-parse", "HEAD");
      const texts = await testChangeTexts(repo, base, tip, Object.keys(files));
      const notText = texts.filter((item) => item.text === null).map((item) => item.path).sort();
      // mutations: drop the NUL scan -> late.txt is text; drop the numstat check -> attr.dat is text; drop the typechange or
      // mode-only rule -> link / mode are text
      expect(notText).toEqual(["tests/attr.dat", "tests/early.bin", "tests/late.txt", "tests/link.test.ts", "tests/mode.test.ts"]);
      expect(texts.find((item) => item.path === "tests/text.test.ts")).toMatchObject({ cut: false, text: expect.stringContaining("+expect(4).toBe(4);") });
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});
