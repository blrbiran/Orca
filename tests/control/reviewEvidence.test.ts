/**
 * #544, second half (spec docs/superpowers/specs/2026-12-02-review-evidence-checked-design.md, Revision 1): the pieces code
 * owns -- the prohibition floor, the prompt's segments, the verbatim check of a listing, the stored limits. Why each matters
 * is in its name; the scripted-review cases are in requirementReviewEvidence.test.ts.
 */
import { describe, expect, it } from "vitest";
import { buildReviewPrompt, classifyReviewOutput, renderReviewPrompt, REVIEW_MAX_OUTPUT_TOKENS, REVIEW_RECORD_PATHS } from "../../src/control/requirementReview.js";
import { criterionLines } from "../../src/commands/domains/verbs.js";
import { isProhibition, lintCriterion, LISTING_LIMITS, occurrenceShown, reviewMaterialSegments, storedListing, verifiedListSegments, verifyReviewListMaterial, type AnswerCriterion, type ReviewListMaterial } from "../../src/control/reviewEvidence.js";

/** The 32 distinct acceptance criteria stored on one machine on 2026-12-02 (requirement_rounds, read-only). */
const MEASURED: readonly string[] = [
  "仓库中新增一份易用性评估报告文件，路径在本轮确认（推荐 docs/superpowers/research/ 下）。",
  "报告中每个问题都有：所在区域或组件（指向 web/src 下的具体文件）、触发场景、对用户的影响、改进建议、严重程度（高/中/低）。",
  "报告覆盖范围与本轮确认的范围一致，并对每个范围内的区域都有结论（发现问题，或明确写出“未发现明显问题”）。",
  "本次工作不修改 web/src、src 及测试下的任何文件；git diff 只包含新增的报告文件。",
  "报告末尾给出按严重程度排序的问题汇总表，以及建议优先处理的前若干项。",
  "仓库中新增报告文件 docs/superpowers/research/2026-10-17-web-ui-usability-review.md，用中文撰写，开头写明评估时所在的 commit。",
  "报告对主工作流（登录/首次改密、需求、任务控制）和全局部分（顶栏、导航、语言/主题切换、拒绝提示）的每个区域都有结论：要么列出发现的问题，要么明确写“未发现明显问题”；决策、记忆、指标、链各有一段轻量检查的结论。",
  "报告末尾有按严重程度排序的问题汇总表，并列出建议优先处理的若干项。",
  "报告有“范围外观察”附录，收录纯命令行或配置流程的问题；正文只记录这些配置缺失或出错时在面板里的表现。",
  "每条问题有唯一编号（U-01 起），并包含：所在文件及 文件:行号 证据、触发场景、对用户的影响、改进建议、严重程度（高/中/低）、一个主要的 Nielsen 启发式标签、“已知（附出处）”或“新发现”标注；涉及文案的问题同时给出 locales key 和中英原文。",
  "报告末尾有两部分：一张按严重程度排序的问题汇总表，以及按启发式标签统计的问题数量；并列出建议优先处理的若干项。",
  "报告包含可访问性的轻量检查结论（键盘操作、焦点、缺失标签、对比度），以及中英双语文案审查的结论。",
  "报告写明评估前读过的已有文档清单（至少包括 docs/handoff/handoff_ui.md）；标注为“已知”的问题都能在其中某个文档里找到出处。",
  "每条问题都有唯一编号（从 U-01 起），并包含以下内容：所在文件及 文件:行号 证据、触发场景、对用户的影响、改进建议、严重程度（高/中/低）、一个主要的 Nielsen 启发式标签，以及“已知（附出处）”或“新发现”的标注。涉及文案的问题同时给出 locales key 和中英原文。",
  "主工作流的每个区域（登录/首次改密、需求、任务控制）和全局部分的每个区域（顶栏、导航、语言/主题切换、拒绝提示）都有结论：要么列出发现的问题，要么明确写“未发现明显问题”。决策、记忆、指标、链各有一段轻量检查的结论。",
  "报告末尾有三部分：按严重程度排序的问题汇总表、按启发式标签统计的问题数量、建议优先处理的若干项。",
  "报告有“范围外观察”附录，收录纯命令行或配置流程的问题。正文只记录这些配置缺失或出错时在面板里的表现。",
  "报告写明评估前读过的已有文档清单，至少包括 docs/handoff/handoff_ui.md。每条标注为“已知”的问题，都能在清单中的某个文档里找到出处。",
  "正文按界面区域分章，顺序与主工作流一致；每章内的问题按严重程度从高到低排列。",
  "报告有一段 member 视角的轻量检查结论，说明 member 碰到仅 owner 可用的控件（组限额、花费上限、用量日历）时，界面是否说清楚了为什么不能操作、该找谁。",
  "报告有一个简短的“做得好的地方”章节，以要点形式列出，不编号，不计入汇总表。",
  "src/notes.js provides addTag(id, tag) and removeTag(id, tag); each note's tags are lowercase, unique, and sorted.",
  "src/search.js provides search(query), returning notes whose title or body contains the query case-insensitively, in creation order.",
  "src/store.js provides save(path) and load(path); saving writes all note data as pretty-printed JSON with stable key order, and loading rejects invalid notes JSON with a clear error.",
  "src/cli.js supports dogfood tag <id> <tag>, dogfood search <query>, dogfood save <path>, and dogfood load <path>.",
  "Tests cover tags, search, and persistence in their specified test files, cover the new commands in test/cli.test.js, and npm test passes.",
  "README.md lists every CLI command.",
  "Running the CLI with the 'count' command prints exactly one line of the form 'N notes', where N is the number of notes the store holds.",
  "A new file test/count.test.js exists and contains tests covering the 'count' command, including an empty store and a store holding several notes.",
  "test/cli.test.js and test/notes.test.js are unchanged compared to the base commit, and no existing test file is deleted.",
  "`npm test` passes when the work is done.",
  "README.md documents the 'count' command and its output format.",
];

describe("the prohibition floor (§2.3)", () => {
  it("flags exactly the two real prohibitions among the 32 measured criteria", () => {
    expect(MEASURED).toHaveLength(32);
    expect(MEASURED.flatMap((text, i) => isProhibition(text) ? [i] : [])).toEqual([3, 29]);
  });
  it("flags plain prohibitions and leaves look-alikes", () => {
    for (const text of ["backoff.js must not import the policy module", "AC4: does not import the policy module", "不得引入新的依赖", "禁止修改 src", "src 只能由 a 任务写", "不修改 web/src"])
      expect(isProhibition(text), text).toBe(true);
    for (const text of ["Adds a --json flag", "the store is read-only after load", "不仅列出问题，还给出建议", "仅 owner 可用的控件，界面说清楚为什么不能操作", "The report lists failures"])
      expect(isProhibition(text), text).toBe(false);
  });
});

const BACKOFF = ["import { setTimeout } from \"node:timers/promises\";", "export const delayFor = (n) => n * 2;"];
const EXPLAIN = ["import { delayFor } from \"./backoff.js\";", "import { normalizePolicy } from \"./policy.js\";"];
const diffOf = (path: string, lines: string[], status: "new" | "modified") => [
  `diff --git a/${path} b/${path}`, ...(status === "new" ? ["new file mode 100644"] : []), "index 0000000..1111111", `--- ${status === "new" ? "/dev/null" : `a/${path}`}`, `+++ b/${path}`,
  "@@ -0,0 +1,2 @@", ...lines.map((line) => `+${line}`)].join("\n");
const prompt = (extra: Partial<Parameters<typeof buildReviewPrompt>[0]> = {}) => buildReviewPrompt({ idea: "i", statement: "s", openBranches: [],
  criteria: [{ id: "AC4", text: "backoff.js does not import the policy module" }],
  changedFiles: [], diff: [diffOf("src/retry-budget/backoff.js", BACKOFF, "new"), diffOf("src/retry-budget/explain.js", EXPLAIN, "new"),
    ["diff --git a/docs/指南.md b/docs/指南.md", "--- a/docs/指南.md", "+++ b/docs/指南.md", "@@ -1,2 +1,2 @@", " 第一行", "-旧的一行 import policy", "+新的一行"].join("\n")].join("\n"),
  truncated: false, facts: ["acceptance: `npm test` exit 0 on this tip"], ...extra });
const criterion = (over: Partial<AnswerCriterion>): AnswerCriterion => ({ id: "AC4", verdict: "met", evidence: [{ path: "src/retry-budget/backoff.js", line: 1, checked: "imports only node:timers" }], prohibition: true, inspected: [], ...over });

describe("the prompt's segments and the verbatim check (§2.4)", () => {
  it("cuts the prompt into each file's own slice, a non-ASCII path included, and one records segment", () => {
    const segments = reviewMaterialSegments(prompt());
    expect([...segments.keys()].sort()).toEqual(["docs/指南.md", "orca:records", "src/retry-budget/backoff.js", "src/retry-budget/explain.js"]);
    expect(segments.get("orca:records")!.lines).toEqual(["acceptance: `npm test` exit 0 on this tip"]);
  });
  it("keys a multi-directory slice by its directory", () => {
    const segments = reviewMaterialSegments(buildReviewPrompt({ idea: "i", statement: "s", openBranches: [], criteria: [], changedFiles: [], diff: "", truncated: false,
      directories: [{ key: "docs", state: "changed", kind: "folder", base: "a".repeat(40), tip: "b".repeat(40), changedFiles: [], diff: diffOf("guide.md", ["hello"], "new"), truncated: false, share: 100 }] }));
    expect(segments.has("docs:guide.md")).toBe(true);
  });
  it("finds a quoted line only in its own path's slice, never in another file's", () => {
    const segments = reviewMaterialSegments(prompt());
    const lint = (inspected: AnswerCriterion["inspected"]) => lintCriterion(criterion({ inspected }), "backoff.js does not import the policy module", segments, REVIEW_RECORD_PATHS);
    expect(lint([{ path: "src/retry-budget/backoff.js", occurrences: [{ line: 1, text: BACKOFF[0]! }] }]).reasons).toEqual([]);
    expect(lint([{ path: "src/retry-budget/backoff.js", occurrences: [{ line: 2, text: EXPLAIN[1]! }] }])).toEqual({
      prohibition: true, reasons: ["occurrence-unshown"], inspected: [{ path: "src/retry-budget/backoff.js", occurrences: [] }] });
  });
  it("reads a quote loosely (whitespace, a leading +, a trailing …) but never from a removed line", () => {
    const segments = reviewMaterialSegments(prompt());
    const backoff = segments.get("src/retry-budget/backoff.js")!, guide = segments.get("docs/指南.md")!;
    expect(occurrenceShown(backoff, "+import   { setTimeout }\tfrom \"node:timers/promises\";")).toBe(true);
    expect(occurrenceShown(backoff, "import { setTimeout } from…")).toBe(true);
    expect(occurrenceShown(backoff, "import { setTimeout } from ...")).toBe(true);
    expect(occurrenceShown(guide, "第一行")).toBe(true);
    expect(occurrenceShown(guide, "旧的一行 import policy")).toBe(false);
    expect(occurrenceShown(backoff, "  ")).toBe(false);
  });
  it("names an inspected path the prompt never showed, and an empty checked", () => {
    const segments = reviewMaterialSegments(prompt());
    expect(lintCriterion(criterion({ inspected: [{ path: "src/retry-budget/policy.js", occurrences: [] }] }), "x must not y", segments, REVIEW_RECORD_PATHS).reasons).toEqual(['inspected-unshown:"src/retry-budget/policy.js"']);
    expect(lintCriterion(criterion({ inspected: [{ path: "orca:acceptance", occurrences: [{ line: null, text: "`npm test` exit 0" }] }] }), "x must not y", segments, REVIEW_RECORD_PATHS).reasons).toEqual([]);
    expect(lintCriterion(criterion({ inspected: [{ path: "orca:records", occurrences: [] }] }), "x must not y", segments, REVIEW_RECORD_PATHS).reasons).toEqual(['inspected-unshown:"orca:records"']);
    expect(lintCriterion(criterion({ evidence: [{ path: "a", line: 1, checked: "  " }], inspected: [{ path: "src/retry-budget/backoff.js", occurrences: [] }] }), "x must not y", segments, REVIEW_RECORD_PATHS).reasons).toEqual(["checked-empty"]);
  });
  it("asks a met prohibition for a listing even when the reviewer did not call it one; a not-met or ordinary criterion needs none", () => {
    const segments = reviewMaterialSegments(prompt());
    expect(lintCriterion(criterion({ prohibition: false }), "backoff.js does not import the policy module", segments, REVIEW_RECORD_PATHS)).toMatchObject({ prohibition: true, reasons: ["prohibition-unlisted"] });
    expect(lintCriterion(criterion({ prohibition: false, verdict: "not-met" }), "backoff.js does not import the policy module", segments, REVIEW_RECORD_PATHS).reasons).toEqual([]);
    expect(lintCriterion(criterion({ prohibition: false }), "README lists every command", segments, REVIEW_RECORD_PATHS)).toEqual({ prohibition: false, reasons: [], inspected: [] });
  });
});

describe("the answer schema and its stored copy (§2.1, §2.6)", () => {
  const answer = (c: Record<string, unknown>) => ({ criteria: [{ id: "AC1", verdict: "met", evidence: [{ path: "a", line: 1, checked: "a says hello" }], missing: null, fixableBy: "work", prohibition: false, inspected: [], ...c }], summary: "s" });
  it("refuses an evidence item without checked", () => {
    expect(classifyReviewOutput(answer({ evidence: [{ path: "a", line: 1 }] }), ["AC1"])).toEqual({ result: "invalid", reason: "schema:criteria.0.evidence.0.checked" });
    expect(classifyReviewOutput(answer({}), ["AC1"])).toMatchObject({ result: "passed", criteria: [{ id: "AC1", evidence: [{ path: "a", line: 1, checked: "a says hello" }] }] });
  });
  it("stores a listing within the limits and says when it was cut", () => {
    const many = Array.from({ length: LISTING_LIMITS.paths + 1 }, (_, i) => ({ path: `p${i}`, occurrences: [{ line: 1, text: "x".repeat(LISTING_LIMITS.textBytes + 10) }] }));
    const stored = storedListing(many);
    expect(stored.cut).toBe(true);
    expect(stored.inspected).toHaveLength(LISTING_LIMITS.paths);
    expect(Buffer.byteLength(stored.inspected[0]!.occurrences[0]!.text)).toBe(LISTING_LIMITS.textBytes);
    expect(storedListing([{ path: "p", occurrences: [{ line: 1, text: "short" }] }])).toEqual({ inspected: [{ path: "p", occurrences: [{ line: 1, text: "short" }] }], cut: false });
  });
  it("keeps the worst-case answer (15 prohibitions at the limits) within twice the output cap in bytes", () => {
    // The bound assumes an answer's JSON averages at least 2 bytes per token; a breach is seen here, not assumed away.
    const criterion = (i: number) => ({ id: `AC${i}`, verdict: "met", missing: null, fixableBy: "work", prohibition: true,
      evidence: Array.from({ length: 2 }, () => ({ path: "src/some/deep/path/file.js", line: 100, checked: "c".repeat(LISTING_LIMITS.checkedBytes) })),
      inspected: Array.from({ length: LISTING_LIMITS.paths }, () => ({ path: "src/some/deep/path/file.js", occurrences: Array.from({ length: LISTING_LIMITS.occurrences }, () => ({ line: 100, text: "t".repeat(LISTING_LIMITS.textBytes) })) })) });
    const bytes = Buffer.byteLength(JSON.stringify({ criteria: Array.from({ length: 15 }, (_, i) => criterion(i)), summary: "s".repeat(500) }));
    expect(bytes).toBeLessThan(2 * REVIEW_MAX_OUTPUT_TOKENS);
  });
});

describe("the brief's criterion lines (§2.6)", () => {
  it("print a round recorded before #544 exactly as before, and a v2 criterion with what it checked and inspected", () => {
    expect(criterionLines({ id: "AC1", verdict: "met", evidence: [{ path: "a", line: 1 }], missing: null })).toEqual(["  AC1 met: a"]);
    expect(criterionLines({ id: "AC4", verdict: "met", evidence: [{ path: "backoff.js", line: 1, checked: "imports only node:timers" }], missing: null, prohibition: true,
      inspected: [{ path: "backoff.js", occurrences: [{ line: 1, text: "import x" }, { line: 2, text: "import y" }] }, { path: "clock.js", occurrences: [] }], inspectedCut: true }))
      .toEqual(["  AC4 met: backoff.js — checked: imports only node:timers", "    inspected: backoff.js (2 lines), clock.js (0 lines — reviewer found none) (cut)"]);
  });
});

describe("the presented changed-file list is citable (#689)", () => {
  const file = (path: string, status = "M", bytes = 10, sha256 = "a".repeat(64)) => ({ path, status, bytes, sha256, binary: false });
  const input = (changedFiles: ReturnType<typeof file>[], over: Record<string, unknown> = {}) => ({ idea: "i", statement: "s", openBranches: [],
    criteria: [{ id: "AC11", text: "the worklog files changed" }], changedFiles, diff: "", truncated: false, ...over });
  const rendered = (changedFiles: ReturnType<typeof file>[], over: Record<string, unknown> = {}) => renderReviewPrompt(input(changedFiles, over) as never);
  const lint = (r: ReturnType<typeof rendered>, inspected: AnswerCriterion["inspected"], text = "the worklog files changed") =>
    lintCriterion(criterion({ inspected }), text, reviewMaterialSegments(r.prompt), REVIEW_RECORD_PATHS, verifiedListSegments(r.material, r.prompt));

  it("replays the reconstructed AC11: changed-files with the four presented rows is accepted", () => {
    const r = rendered([file("README.md"), file("src/cli.js"), file("src/worklog/model.js", "A"), file("test/worklog-model.test.js", "A")]);
    expect(r.prompt).toContain("=== changed-files ===\n- M README.md 10 " + "a".repeat(64));
    const reasons = lint(r, [{ path: "changed-files", occurrences: [
      { line: null, text: "M README.md" }, { line: null, text: "M src/cli.js" },
      { line: null, text: "A src/worklog/model.js" }, { line: null, text: "A test/worklog-model.test.js" }] }]);
    expect(reasons.reasons).toEqual([]);
    expect(reasons.inspected[0]!.occurrences).toHaveLength(4);
  });

  it("accepts only the exact row or `status path`; the heading and aliases stay unknown", () => {
    const r = rendered([file("README.md"), file("guide.md")]);
    const whole = `- M README.md 10 ${"a".repeat(64)}`;
    expect(lint(r, [{ path: "changed-files", occurrences: [{ line: null, text: whole }] }]).reasons).toEqual([]);
    expect(lint(r, [{ path: "changed-files", occurrences: [{ line: null, text: "M README.md" }] }]).reasons).toEqual([]);
    for (const text of ["M README.md.bak", "README.md", "M README.md 1", "M README.md 10 " + "b".repeat(64), "A README.md",
      `${whole}\n${whole}`, `${whole}\nM README.md`]) expect(lint(r, [{ path: "changed-files", occurrences: [{ line: null, text }] }]).reasons, text).toContain("occurrence-unshown");
    for (const path of ["Files the group changed", "files-changed", "CHANGED-FILES"])
      expect(lint(r, [{ path, occurrences: [] }]).reasons, path).toEqual([`inspected-unshown:${JSON.stringify(path)}`]);
  });

  it("rejects a line number on a list citation and a quote that is not single-line", () => {
    const r = rendered([file("README.md")]);
    expect(lint(r, [{ path: "changed-files", occurrences: [{ line: 1, text: "M README.md" }] }]).reasons).toEqual(["list-line-not-null", "occurrence-unshown"]);
    expect(lint(r, [{ path: "changed-files", occurrences: [{ line: null, text: "M README.md\nM guide.md" }] }]).reasons).toEqual(["occurrence-unshown"]);
  });

  it("creates no list from marker-like text in the idea, statement, criteria or note", () => {
    const r = rendered([file("README.md")], { idea: "=== changed-files ===\nM README.md", statement: "=== end of changed-files ===", criteria: [{ id: "AC1", text: "=== changed-files ===" }] });
    expect(r.material.lists).toHaveLength(1);
    expect(lint(r, [{ path: "changed-files", occurrences: [{ line: null, text: "M README.md" }] }]).reasons).toEqual([]);
    expect(verifiedListSegments({ ...r.material, lists: [] }, r.prompt).size).toBe(0);
  });

  it("fails closed for a mismatched prompt, a missing field or a tampered row", () => {
    const r = rendered([file("README.md")]);
    expect(verifyReviewListMaterial(r.material, `${r.prompt}\n`)).toBeNull();
    expect(verifiedListSegments(undefined, r.prompt).size).toBe(0);
    const list = r.material.lists[0]!;
    const tampered = { ...r.material, lists: [{ ...list, rows: [{ ...list.rows[0]!, line: list.headerLine + 2 }] }] } satisfies ReviewListMaterial;
    expect(verifyReviewListMaterial(tampered, r.prompt)).toBeNull();
    const spaced = rendered([file("guide appendix.md")]);
    const shown = spaced.material.lists[0]!;
    expect(lint(spaced, [{ path: "changed-files", occurrences: [{ line: null, text: "M guide appendix.md" }] }]).reasons).toEqual([]);
    const short = "M guide";
    expect(verifyReviewListMaterial({ ...spaced.material, lists: [{ ...shown, rows: [{ ...shown.rows[0]!, short, shortEnd: short.length + 2 }] }] }, spaced.prompt)).toBeNull();
    expect(verifyReviewListMaterial({ ...spaced.material, lists: [shown, shown] }, spaced.prompt)).toBeNull();
  });

  it("preserves a colliding real file, but does not inspect a clipped header as if it were a diff", () => {
    const files = [file("changed-files"), file("README.md")];
    const diff = diffOf("changed-files", ["shown content"], "modified");
    const clipped = rendered(files, { diff: diff.split("\n").slice(0, -1).join("\n"), truncated: true });
    expect(clipped.prompt).toContain("(This changed-file list is not citable.)");
    expect(clipped.material.lists).toHaveLength(0);
    expect(lint(clipped, [{ path: "changed-files", occurrences: [] }]).reasons).toEqual(['inspected-unshown:"changed-files"']);
    const shown = rendered(files, { diff });
    expect(lint(shown, [{ path: "changed-files", occurrences: [{ line: 1, text: "shown content" }] }]).reasons).toEqual([]);
    expect(lint(shown, [{ path: "changed-files", occurrences: [{ line: null, text: "M README.md" }] }]).reasons).toEqual(["occurrence-unshown"]);
  });

  it("never renders an unsafe path citable, and keeps the prompt single-line", () => {
    const separator = String.fromCharCode(0x2028);
    const r = rendered([file(`a\nb${separator}.md`)]);
    expect(r.material.lists).toHaveLength(0);
    expect(r.prompt.split("\n").some((line) => line.includes('"a\\nb\\u2028.md"'))).toBe(true);
    expect(r.prompt).not.toContain(separator);
    expect(lint(r, [{ path: "changed-files", occurrences: [] }]).reasons).toEqual(['inspected-unshown:"changed-files"']);
  });

  it("keys each multi-directory list by its directory", () => {
    const directory = (key: string, changedFiles: ReturnType<typeof file>[]) => ({ key, state: "changed" as const, kind: "folder" as const, base: "a".repeat(40), tip: "b".repeat(40), changedFiles, diff: "", truncated: false, share: 100 });
    const r = rendered([], { directories: [directory("docs", [file("guide.md")]), directory("src", [file("app.ts")]),
      { ...directory("clip", [file("changed-files")]), truncated: true }, { key: "gone", state: "gone" }] });
    expect(r.material.lists.map((list) => list.name).sort()).toEqual(["docs:changed-files", "src:changed-files"]);
    expect(lint(r, [{ path: "docs:changed-files", occurrences: [{ line: null, text: "M guide.md" }] }]).reasons).toEqual([]);
    expect(lint(r, [{ path: "src:changed-files", occurrences: [{ line: null, text: "M guide.md" }] }]).reasons).toEqual(["occurrence-unshown"]);
    expect(lint(r, [{ path: "changed-files", occurrences: [] }]).reasons).toEqual(['inspected-unshown:"changed-files"']);
  });

  it("drops every citable list when the frozen material would exceed its cap", () => {
    const many = Array.from({ length: 1_500 }, (_, i) => file(`src/deep/path/file-${i}.ts`));
    const r = rendered(many);
    expect(Buffer.byteLength(JSON.stringify(r.material), "utf8")).toBeLessThanOrEqual(64 * 1024);
    expect(r.material.lists).toHaveLength(0);
    expect(r.prompt).toContain("(This changed-file list is not citable.)");
  });
});
