import { describe, expect, it } from "vitest";
import { suiteCountEvidenceViewSchema } from "../../src/control/suiteCountEvidenceProtocol.js";
import { isSuiteCountEvidenceView } from "../../src/shared/suiteCountEvidence.js";

/**
 * #644 R8-5 (c): the Web checks a suite-count-evidence answer with the plain-TS guard so the browser bundle carries no
 * zod, and the server keeps validating with suiteCountEvidenceViewSchema. A guard that accepts what the schema refuses
 * shows a stale or forged answer as evidence; one that refuses what the schema accepts hides the advisory. So the two
 * must give the same verdict on every value: one corpus -- a valid answer per tip/delivered variant, then each one
 * with every key dropped, an extra key added, and every leaf replaced by each wrong value -- through both.
 */
const SHA40 = "a".repeat(40);
const SHA64 = "b".repeat(64);
const tips: unknown[] = [
  { state: "not-recorded" },
  { state: "not-run", tip: null, at: 0, why: "dir" },
  { state: "not-run", tip: null, at: 5, why: "work-branch-missing" },
  { state: "evidence-unknown", tip: SHA40, at: 1 },
  { state: "suite-not-set", tip: SHA64, at: 2 },
  { state: "suite-not-run", tip: SHA40, at: 3 },
  { state: "unverified", tip: SHA40, at: 4, command: "npm test" },
];
const delivered: unknown[] = [
  { state: "no-target" },
  { state: "record-not-current", tip: SHA40, commit: SHA64 },
  { state: "not-needed", tip: SHA40, commit: SHA40, at: 0 },
  { state: "unverified", tip: SHA64, commit: SHA40, at: 9 },
  { state: "same-tree", tip: SHA40, commit: SHA40, at: 1, source: { state: "unverified", tip: SHA40, at: 4, command: "x" } },
  { state: "same-tree", tip: SHA40, commit: SHA40, at: 1, source: { state: "not-recorded" } },
];
const view = (tip: unknown, del: unknown): Record<string, unknown> => ({
  schema: "orca-suite-count-evidence-v1", epoch: "e1", groupId: "g-1.a_b", projectionSeq: 1, tip, delivered: del,
});
const WRONG: unknown[] = [
  null, undefined, true, 0, -1, 1.5, Number.NaN, 2 ** 53, "", "x", "A".repeat(40), "a".repeat(41), "_bad", "g".repeat(201),
  "orca-suite-count-evidence-v2", "dir", "multi-repo", "unverified", "same-tree", [], {}, { state: "not-recorded" },
];

/** Every value one edit away from `x`: a key dropped, a key added, a leaf (at any depth) replaced by each WRONG value. */
function neighbours(x: unknown): unknown[] {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return [];
  const rec = x as Record<string, unknown>;
  const out: unknown[] = [{ ...rec, extra: 1 }];
  for (const key of Object.keys(rec)) {
    const { [key]: _dropped, ...rest } = rec;
    out.push(rest);
    for (const wrong of WRONG) out.push({ ...rec, [key]: wrong });
    for (const inner of neighbours(rec[key])) out.push({ ...rec, [key]: inner });
  }
  return out;
}

describe("isSuiteCountEvidenceView (src/shared) gives suiteCountEvidenceViewSchema's verdict", () => {
  const valid = [...tips.map((tip) => view(tip, delivered[0])), ...delivered.map((del) => view(tips[0], del))];
  const corpus = [...valid, ...valid.flatMap(neighbours), null, [], "x", 1, {}];

  it("accepts every valid answer the schema accepts", () => {
    for (const x of valid) {
      expect(suiteCountEvidenceViewSchema.safeParse(x).success).toBe(true);
      expect(isSuiteCountEvidenceView(x)).toBe(true);
    }
  });

  it("agrees with the schema on every value of the corpus", () => {
    const disagreements = corpus.filter((x) => isSuiteCountEvidenceView(x) !== suiteCountEvidenceViewSchema.safeParse(x).success);
    expect(disagreements).toEqual([]);
    // The corpus must exercise both verdicts, or "no disagreement" says nothing.
    const accepted = corpus.filter((x) => suiteCountEvidenceViewSchema.safeParse(x).success).length;
    expect(accepted).toBeGreaterThan(valid.length);
    expect(corpus.length - accepted).toBeGreaterThan(1000);
  });
});
