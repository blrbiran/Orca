/**
 * #544, second half (spec docs/superpowers/specs/2026-12-02-review-evidence-checked-design.md, Revision 1), with scripted
 * reviews: a prohibition answered `met` without a listing Orca can check is asked once more; after that the verdict always
 * stands and the listing is only marked unverified -- the group never waits on a person for it. A not-met prohibition's
 * listed lines reach the fix task. Files a criterion names are shown whole. Rule 17: temp stores and repositories only.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readArchivedContract } from "../../src/control/queries.js";
import { NAMED_FILE_MAX_BYTES, REQUIREMENT_REVIEW_HANDLER } from "../../src/control/requirementReview.js";
import { reviewLines } from "../../src/commands/domains/verbs.js";
import { groupSummarySchema } from "../../src/control/webProtocol.js";
import { readControlGroup, readGroupSummary } from "../../src/panel/controlViews.js";
import { reviewWorld, type ReviewWorld } from "./fixtures/reviewWorld.js";
import { git } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const IMPORT = 'import { delay } from "./clock.js";';
const PROHIBITION = [{ id: "AC1", text: "a must not import the policy module" }, { id: "AC2", text: "b says hello" }];
const files = (id: string): Record<string, string> => id === "a" ? { a: `${IMPORT}\nexport const run = () => delay(1);\n` } : { b: "hello\n" };
type Listing = Array<{ path: string; occurrences: Array<{ line: number | null; text: string }> }>;
/** A v2 answer: AC1 as given, AC2 met with its own evidence. */
const answer = (ac1: { verdict: "met" | "not-met"; inspected: Listing; prohibition?: boolean; missing?: string }) => ({ outcome: "complete" as const, output: { criteria: [
  { id: "AC1", verdict: ac1.verdict, evidence: [{ path: "a", line: 1, checked: "a's imports" }], missing: ac1.verdict === "not-met" ? ac1.missing ?? "a imports the policy module" : null,
    fixableBy: "work", prohibition: ac1.prohibition ?? true, inspected: ac1.inspected },
  { id: "AC2", verdict: "met", evidence: [{ path: "b", line: 1, checked: "b says hello" }], missing: null, fixableBy: "work", prohibition: false, inspected: [] }], summary: "reviewed" } });
const reviewCalls = (w: ReviewWorld) => w.calls.filter((c) => c.purpose === "requirement-review");
const askedAgain = (w: ReviewWorld) => w.t.h.store.db.prepare("SELECT body FROM activity WHERE group_id='g' AND kind='requirement-review'").all()
  .map((row) => JSON.parse(String(row.body)) as Record<string, unknown>).filter((body) => body.result === "asked-again");
const settled = (w: ReviewWorld) => ["passed", "not-passed", "fixing", "noted"].includes(w.review()?.state ?? "");

describe("a prohibition's met carries a listing Orca can check (#544)", () => {
  it("unlisted on the first call: asked once more with the reason, and the second, listed answer passes", async () => {
    let n = 0;
    const w = await reviewWorld({ criteria: PROHIBITION, harness: { files },
      answer: () => (n += 1) === 1 ? answer({ verdict: "met", inspected: [], prohibition: false }) : answer({ verdict: "met", inspected: [{ path: "a", occurrences: [{ line: 1, text: IMPORT }] }] }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      expect(reviewCalls(w)).toHaveLength(2);
      expect(askedAgain(w)).toEqual([expect.objectContaining({ roundNo: 1, reask: [{ criterionId: "AC1", reason: "prohibition-unlisted" }] })]);
      expect(reviewCalls(w)[1]!.prompt).toContain("Orca refused your previous answer for this round:\n- AC1: this is a prohibition answered met without an `inspected` listing");
      expect(reviewCalls(w)[0]!.prompt).not.toContain("Orca refused your previous answer");
      expect(w.review()).toMatchObject({ state: "passed" });
      expect(w.review()!.rounds.at(-1)!.criteria[0]).toEqual({ id: "AC1", verdict: "met", missing: null, fixableBy: "work", prohibition: true,
        evidence: [{ path: "a", line: 1, checked: "a's imports" }], inspected: [{ path: "a", occurrences: [{ line: 1, text: IMPORT }] }] });
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));

  it("unlisted twice: the review still passes, AC1 stays met and is shown unverified -- no person is needed", async () => {
    const w = await reviewWorld({ criteria: PROHIBITION, harness: { files }, answer: () => answer({ verdict: "met", inspected: [] }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      for (let i = 0; i < 3; i += 1) await w.driver.round();
      expect(reviewCalls(w)).toHaveLength(2);
      expect(w.review()).toMatchObject({ state: "passed" });
      expect(w.review()!.rounds.at(-1)!.criteria[0]).toMatchObject({ verdict: "met", prohibition: true, inspected: [], unverified: ["prohibition-unlisted"] });
      expect(reviewLines("g", w.review() as never)).toEqual([expect.stringMatching(/^review: passed on /),
        "  AC1 met: a — checked: a's imports", "    inspected: nothing listed", "    unverified by Orca: prohibition-unlisted"]);
      // The views read it through the strict wire schema, and a round recorded before #544 (no checked) still parses.
      expect(groupSummarySchema.safeParse(readGroupSummary(w.t.h.store, "g")).success).toBe(true);
      w.t.h.store.transaction(() => {
        const body = JSON.parse(String(w.t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
        for (const round of body.requirementReview.rounds) for (const c of round.criteria) {
          for (const e of c.evidence) delete e.checked;
          delete c.prohibition; delete c.inspected; delete c.unverified;
        }
        w.t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(body));
      });
      expect(groupSummarySchema.safeParse(readGroupSummary(w.t.h.store, "g")).success).toBe(true);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));

  it("an invalid first answer is asked once more; a second call's lint failure is only shown (no third call)", async () => {
    let n = 0;
    const w = await reviewWorld({ criteria: PROHIBITION, harness: { files }, answer: () => (n += 1) === 1
      ? { outcome: "complete", output: { criteria: [], summary: "nothing" } }
      : answer({ verdict: "met", inspected: [{ path: "a", occurrences: [{ line: 1, text: 'import { x } from "./policy.js";' }] }] }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      for (let i = 0; i < 3; i += 1) await w.driver.round();
      expect(reviewCalls(w)).toHaveLength(2);
      expect(askedAgain(w)).toEqual([expect.objectContaining({ reask: [{ criterionId: "answer", reason: "criterion-missing:AC1" }] })]);
      expect(w.review()).toMatchObject({ state: "passed" });
      expect(w.review()!.rounds.at(-1)!.criteria[0]).toMatchObject({ verdict: "met", inspected: [{ path: "a", occurrences: [] }], unverified: ["occurrence-unshown"] });
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));

  it("a not-met prohibition opens its fix at once: an unshown line is dropped and flagged, the shown one reaches the fix goal", async () => {
    const w = await reviewWorld({ criteria: PROHIBITION, harness: { files }, answer: () => answer({ verdict: "not-met",
      inspected: [{ path: "a", occurrences: [{ line: 1, text: IMPORT }, { line: 2, text: 'import { normalizePolicy } from "./policy.js";' }] }] }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      expect(reviewCalls(w)).toHaveLength(1);
      expect(w.review()).toMatchObject({ state: "fixing" });
      expect(w.review()!.rounds[0]!.criteria[0]).toMatchObject({ verdict: "not-met", inspected: [{ path: "a", occurrences: [{ line: 1, text: IMPORT }] }], unverified: ["occurrence-unshown"] });
      const goal = readArchivedContract(w.t.h.store, "g", "review-fix-1").contract.objective.goal;
      expect(goal).toContain(`a:1: ${JSON.stringify(IMPORT)}`);
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));
});

describe("a non-ASCII path's slice is found (#544 §2.4)", () => {
  // The criterion names no file, so the guide is shown only as its diff slice (no full-content block to fall back on).
  it("a listing quoting a line of docs/指南.md passes on the first call (git writes the path raw)", async () => {
    const w = await reviewWorld({ criteria: [{ id: "AC1", text: "the guide must not mention the policy module" }, { id: "AC2", text: "b says hello" }],
      harness: { files: (id): Record<string, string> => id === "a" ? { "docs/指南.md": "第一行\n" } : { b: "hello\n" } },
      answer: () => answer({ verdict: "met", inspected: [{ path: "docs/指南.md", occurrences: [{ line: 1, text: "第一行" }] }] }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      for (let i = 0; i < 3; i += 1) await w.driver.round();
      expect(reviewCalls(w)).toHaveLength(1);
      expect(w.review()!.rounds.at(-1)!.criteria[0]).not.toHaveProperty("unverified");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));
});

describe("files a criterion names are shown whole (#544 §2.5)", () => {
  it("shows a modified named file at the tip, cut at its bound, and not a file the diff already shows whole", async () => {
    const big = `${"x".repeat(70 * 1024)}\n`;
    const w = await reviewWorld({ criteria: [{ id: "AC1", text: "base.txt is unchanged except its second line" }, { id: "AC2", text: "big.txt and b stay as written" }],
      harness: { files: (id): Record<string, string> => id === "a" ? { "base.txt": "base\nsecond\n" } : { b: "hello\n" } },
      answer: () => ({ outcome: "complete", output: { criteria: ["AC1", "AC2"].map((id) => ({ id, verdict: "met", evidence: [{ path: "b", line: 1, checked: "as shown" }], missing: null, fixableBy: "work", prohibition: false, inspected: [] })), summary: "s" } }) });
    try {
      git(w.t.repo, "checkout", "-q", "main");
      await import("node:fs/promises").then((fs) => fs.writeFile(`${w.t.repo}/big.txt`, big));
      git(w.t.repo, "add", "big.txt"); git(w.t.repo, "commit", "-qm", "big");
      await w.runAll();
      await w.t.until(w.driver, () => reviewCalls(w).length > 0, 120);
      const prompt = reviewCalls(w)[0]!.prompt;
      expect(prompt).toContain("Files the criteria name, in full at the reviewed tip:\n=== Full content at the reviewed tip: base.txt ===\nbase\nsecond\n");
      expect(prompt).toContain("=== Full content at the reviewed tip: big.txt ===");
      expect(prompt).toContain(`(cut at ${NAMED_FILE_MAX_BYTES} bytes; the rest was not shown to you)`);
      expect(prompt).not.toContain("=== Full content at the reviewed tip: b ===");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));

  it("adds no section when no criterion names a file", async () => {
    const w = await reviewWorld({ harness: { files } });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => reviewCalls(w).length > 0, 120);
      expect(reviewCalls(w)[0]!.prompt).not.toContain("Files the criteria name");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));
});

describe("the presented changed-file list is citable (#689)", () => {
  it("the reconstructed AC11 settles on the first call with all four listed occurrences", async () => {
    const occurrences = ["M README.md", "M src/cli.js", "A src/worklog/model.js", "A test/worklog-model.test.js"].map((text) => ({ line: null, text }));
    const inspected = [{ path: "changed-files", occurrences }];
    const w = await reviewWorld({ criteria: [{ id: "AC11", text: "Work must not touch paths outside the worklog change" }], harness: {
      beforeConfirm({ root }) {
        const repo = join(root, "repo");
        mkdirSync(join(repo, "src"), { recursive: true });
        writeFileSync(join(repo, "README.md"), "before\n");
        writeFileSync(join(repo, "src/cli.js"), "before\n");
        git(repo, "add", "README.md", "src/cli.js"); git(repo, "commit", "-qm", "base worklog files");
      },
      files: (id): Record<string, string> => id === "a" ? { "README.md": "after\n", "src/cli.js": "after\n" }
        : { "src/worklog/model.js": "model\n", "test/worklog-model.test.js": "test\n" },
    }, answer: () => ({ outcome: "complete", output: { summary: "reviewed", criteria: [{ id: "AC11", verdict: "met",
      evidence: [{ path: "changed-files", line: null, checked: "only the four worklog paths changed" }],
      missing: null, fixableBy: "work", prohibition: true, inspected }] } }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      expect(reviewCalls(w)).toHaveLength(1);
      const [call] = reviewCalls(w);
      expect(call!.prompt).toContain("=== changed-files ===\n- M README.md ");
      expect(w.t.body(call!.runId).drive).toMatchObject({ prepared: true, envelopeHash: expect.any(String), reviewMaterial: { lists: [{ name: "changed-files" }] } });
      expect(askedAgain(w)).toEqual([]);
      expect(w.review()).toMatchObject({ state: "passed" });
      expect(w.review()!.rounds.at(-1)!.criteria[0]).toMatchObject({ verdict: "met", inspected });
      expect(w.review()!.rounds.at(-1)!.criteria[0]).not.toHaveProperty("unverified");
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));

  it("malformed optional material withholds only list citations, not the run view or file evidence", async () => {
    const reply = answer({ verdict: "met", inspected: [{ path: "changed-files", occurrences: [{ line: null, text: "A a" }] },
      { path: "a", occurrences: [{ line: 1, text: IMPORT }] }] });
    const w = await reviewWorld({ criteria: PROHIBITION, harness: { files }, answer: () => reply });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      const [{ runId }] = reviewCalls(w) as [ReturnType<typeof reviewCalls>[number]];
      expect(w.review()!.rounds.at(-1)!.criteria[0]).not.toHaveProperty("unverified");
      const { store } = w.t.h;
      const run = w.t.body(runId);
      run.drive.reviewMaterial = { lists: "not-a-list" };
      store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(run), runId);
      const view = readControlGroup(store, "epoch-test", "g");
      expect(view.runs.some((entry) => entry.runId === runId)).toBe(true);
      expect(view.unreadableRuns ?? []).toEqual([]);
      expect(JSON.stringify(view)).not.toContain("not-a-list");
      const evaluated = await REQUIREMENT_REVIEW_HANDLER.evaluate!(w.t.deps, w.t.body(runId), reply.output);
      expect(evaluated).toMatchObject({ classified: { result: "passed" }, lint: { AC1: {
        reasons: ['inspected-unshown:"changed-files"'], inspected: [{ path: "changed-files", occurrences: [] },
          { path: "a", occurrences: [{ line: 1, text: IMPORT }] }],
      } } });
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));

  it("an unknown path is refused by name in the next prompt; the second failure is unverified and no third call is made", async () => {
    const separators = String.fromCharCode(0x85, 0x2028, 0x2029);
    const path = `docs:missing"\\\nfile${separators}`;
    const w = await reviewWorld({ criteria: PROHIBITION, harness: { files },
      answer: () => answer({ verdict: "met", inspected: [{ path, occurrences: [] }] }) });
    try {
      await w.runAll();
      await w.t.until(w.driver, () => settled(w), 120);
      for (let i = 0; i < 3; i += 1) await w.driver.round();
      expect(reviewCalls(w)).toHaveLength(2);
      const quoted = JSON.stringify(path).replace(separators, "\\u0085\\u2028\\u2029");
      const reason = `inspected-unshown:${quoted}`;
      expect(reviewCalls(w)[1]!.prompt).toContain(`- AC1: an \`inspected\` path is not in the material above (a changed file's diff, a file shown in full, a marked changed-files list, or an orca: record). The refused path was ${quoted}.`);
      expect(reviewCalls(w)[1]!.prompt).not.toContain(separators);
      expect(reviewCalls(w)[1]!.prompt.split("\n").filter((line) => line.includes("The refused path was"))).toHaveLength(1);
      expect(askedAgain(w)).toEqual([expect.objectContaining({ roundNo: 1, reask: [{ criterionId: "AC1", reason }] })]);
      expect(w.review()).toMatchObject({ state: "passed" });
      expect(w.review()!.rounds.at(-1)!.criteria[0]).toMatchObject({ verdict: "met", unverified: [reason] });
    } finally { await w.t.h.dispose(); }
  }, loadScaledMs(240_000));
});
