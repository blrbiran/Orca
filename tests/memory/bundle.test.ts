import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { MEMORY_BUNDLE_MAX_BYTES, estimateMemoryTokens, memoryBundleOf, produceMemoryBundle } from "../../src/memory/bundle.js";
import type { MemoryRecord } from "../../src/memory/adapter.js";

/**
 * Orca half of the memory-in-runs spec (`2026-11-20-memory-in-runs-and-read-api-design.md` §4.1): bound what ccmem chose,
 * render it, and hand ccloop one exact text whose sha256 it can check. Nothing here trusts ccmem to be up: a failure is a
 * recorded error on the run, never a failed run.
 * Ruling: 「这一轮批准改写所有必要的判据」 (human, Orca session c0a392e9, 2026-12-25; spec 2026-12-25-run-memory-by-task-design.md):
 * Orca no longer ranks or filters rows itself, so the cases of its own order, tag filter and second answer format are gone.
 */
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const row = (id: number, over: Partial<MemoryRecord> = {}): MemoryRecord => ({
  ref: String(id),
  scope: "project",
  projectKey: "github.com/acme/x",
  kind: "rule",
  content: `memory ${id}`,
  tags: [],
  pinned: false,
  source: "user_explicit",
  trust: 0.5,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...over
});

const answer = (...rows: MemoryRecord[]) => ({ total: rows.length, rows });

describe("the run's memory bundle (#417/#418)", () => {
  it("keeps ccmem's order: the choice is made once", () => {
    // mutation (sort by trust, pinned or id) -> another order, red.
    expect(memoryBundleOf(answer(row(3), row(1, { trust: 0.9 }), row(2, { pinned: true }))).bundle?.ids).toEqual([3, 1, 2]);
  });

  it("leaves out a row that passes the token budget, takes a later one that fits, and reports the exact text and its hash", () => {
    const bundle = memoryBundleOf(answer(row(1, { content: "a".repeat(400) }), row(2, { content: "b".repeat(400) }), row(3)), 150).bundle!;
    // 400 ASCII chars ≈ 100 tokens each: mutation (stop at the first row that does not fit) -> [1], red.
    expect(bundle.ids).toEqual([1, 3]);
    expect(bundle.tokens).toBe(estimateMemoryTokens(bundle.text));
    expect(bundle.tokens).toBeLessThanOrEqual(150);
    expect(bundle.sha256).toBe(createHash("sha256").update(bundle.text, "utf8").digest("hex"));
  });

  it("drops an over-size bundle instead of cutting it", () => {
    // mutation (truncate instead of drop) -> a bundle is returned, red; mutation (throw) -> the run would fail, red.
    expect(memoryBundleOf(answer(row(1, { content: "x".repeat(MEMORY_BUNDLE_MAX_BYTES + 10) })), 1_000_000)).toEqual({ bundle: null, error: "too-large" });
  });

  // #748 rev2 R2.2, tester #751: "this project has no memory" and "none of it fits this run" are different facts, and only
  // ccmem's `total` tells them apart. Mutation: decide by the number of rows -> red.
  it("names an empty selection apart from a project with no memory", () => {
    expect(memoryBundleOf({ total: 0, rows: [] })).toEqual({ bundle: null, none: "no-project-memory" });
    expect(memoryBundleOf({ total: 5, rows: [] })).toEqual({ bundle: null, none: "none-selected" });
    expect(memoryBundleOf(answer(row(4, { content: "y".repeat(20_000) })), 100)).toEqual({ bundle: null, none: "none-selected" });
  });
});

const GOAL = "private test goal 43061";
/** A ccmem that checks how it is called, then runs `body` (which sees `goal`, `row` and `answer`). */
function fakeCcmem(body: string): string {
  const root = mkdtempSync(join(tmpdir(), "orca-bundle-"));
  roots.push(root);
  const bin = join(root, "ccmem.mjs");
  writeFileSync(bin, `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
if (JSON.stringify(process.argv.slice(2)) !== '["export","--json","--current-for-run","--query-stdin"]') process.exit(64);
const goal = readFileSync(0, 'utf8');
if (goal !== ${JSON.stringify(GOAL)} || Object.values(process.env).includes(goal)) process.exit(65);
const row = (id, over = {}) => ({ id, scope: 'project', project_key: 'demo', type: 'rule', content: 'memory ' + id, pinned: 0,
  source: 'user_explicit', trust_score: 0.5, tags: null, created_at: 1, updated_at: 1, ...over });
const answer = (memories, over = {}) => process.stdout.write(JSON.stringify({ version: 'orca-run-memory-v2', project_key: 'demo', exported_at: 1, total: 9, memories, ...over }));
${body}
`, { mode: 0o700 });
  return bin;
}
const produce = (ccmemBin: string, timeoutMs = 20_000) =>
  produceMemoryBundle({ ccmemBin, env: process.env, cwd: roots.at(-1)!, taskGoal: GOAL, timeoutMs });

describe("the call to ccmem", () => {
  it("sends the goal on stdin only and maps the sha256 ccloop will verify", async () => {
    const produced = await produce(fakeCcmem("answer([row(32), row(31)]);"));
    expect(produced.error).toBeUndefined();
    expect(produced.bundle?.ids).toEqual([32, 31]);
    expect(produced.bundle?.text).toContain("- (rule) memory 32\n");
  });

  it.each([
    // An older ccmem: its own version, or every row because it ignores the flags.
    ["an older run export", "answer([row(1)], { version: 'orca-run-memory-v1', total: undefined });", "ccmem-failed:ccmem-run-export-unsupported"],
    ["a plain export", "answer([row(1)], { version: '0.7', total: undefined, project_key: undefined });", "ccmem-failed:ccmem-run-export-unsupported"],
    ["a global row (#700)", "answer([row(1, { scope: 'global', project_key: null })]);", "ccmem-failed:ccmem-run-export-invalid"],
    ["another project's row", "answer([row(1, { project_key: goal })]);", "ccmem-failed:ccmem-run-export-invalid"],
    ["no total", "answer([row(1)], { total: undefined });", "ccmem-failed:ccmem-run-export-invalid"],
    ["text that is not JSON", "process.stdout.write(goal);", "ccmem-failed:ccmem-run-export-invalid"],
    ["a failure that prints the goal", "console.error(goal); process.exit(3);", "ccmem-failed:3"],
    ["an answer over the size limit", "process.stdout.write(goal.repeat(100_000));", "ccmem-failed:ERR_CHILD_PROCESS_STDIO_MAXBUFFER"],
  ])("records %s by a fixed code, without the goal, and never fails the run", async (_name, body, error) => {
    // mutation (record error.message) -> the goal is in the record, red; mutation (throw) -> the run cannot start, red.
    expect(await produce(fakeCcmem(body))).toEqual({ bundle: null, error });
  });

  it("stops a ccmem that does not answer", async () => {
    expect(await produce(fakeCcmem("setInterval(() => {}, 1000);"), 1_000)).toEqual({ bundle: null, error: "ccmem-failed:timeout" });
  });

  it("does not start a relative executable, which would be the target repository's", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "orca-relative-ccmem-"));
    roots.push(cwd);
    writeFileSync(join(cwd, "ccmem"), "#!/bin/sh\nprintf invoked > invoked\n", { mode: 0o700 });
    expect(await produceMemoryBundle({ ccmemBin: "./ccmem", cwd, taskGoal: GOAL, env: process.env })).toEqual({ bundle: null, error: "ccmem-failed:ccmem-bin-not-absolute" });
    expect(existsSync(join(cwd, "invoked"))).toBe(false);
  });
});
