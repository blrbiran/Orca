import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { MEMORY_BUNDLE_MAX_BYTES, estimateMemoryTokens, memoryBundleOf, produceMemoryBundle, selectMemoryRows } from "../../src/memory/bundle.js";
import type { MemoryRecord } from "../../src/memory/adapter.js";

/**
 * Orca half of the memory-in-runs spec (`2026-11-20-memory-in-runs-and-read-api-design.md` §4.1, Q2 in §9): pick a
 * deterministic, bounded slice of ccmem's export, render it, and hand ccloop one exact text whose sha256 it can check.
 * Nothing here trusts ccmem to be up: a failure is a recorded error on the run, never a failed run.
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

describe("the run's memory bundle (#417/#418)", () => {
  it("ranks pinned, then trust, then the most recently updated, and keeps the order", () => {
    const rows = [row(1, { trust: 0.9 }), row(2, { pinned: true, trust: 0.1 }), row(3, { trust: 0.9, updatedAt: "2026-02-01T00:00:00.000Z" })];
    // mutation (sort by id) -> [1,2,3], red.
    expect(selectMemoryRows(rows, 10_000).map((record) => record.ref)).toEqual(["2", "3", "1"]);
  });

  it("keeps orca-correction rows and drops every other retrieval_only row", () => {
    const rows = [
      row(1, { tags: ["retrieval_only"], source: "external" }),
      row(2, { tags: ["retrieval_only", "orca-correction"], content: "do not do that again" }),
      row(3)
    ];
    // mutation (drop every retrieval_only row) -> [3], red.
    expect(selectMemoryRows(rows, 10_000).map((record) => record.ref)).toEqual(["2", "3"]);
  });

  it("stops at the token budget and reports the exact text and its hash", () => {
    const rows = [row(1, { content: "a".repeat(400) }), row(2, { content: "b".repeat(400) })];
    const bundle = memoryBundleOf(rows, 150).bundle!;
    // 400 ASCII chars ≈ 100 tokens each; the header fits, so one row is in and the next is out.
    expect(bundle.text.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(1);
    expect(bundle.tokens).toBe(estimateMemoryTokens(bundle.text));
    expect(bundle.ids).toEqual([1]);
    expect(bundle.sha256).toBe(createHash("sha256").update(bundle.text, "utf8").digest("hex"));
  });

  it("drops an over-size bundle instead of cutting it", () => {
    const rows = [row(1, { content: "x".repeat(MEMORY_BUNDLE_MAX_BYTES + 10) })];
    // mutation (truncate instead of drop) -> a bundle is returned, red; mutation (throw) -> the run would fail, red.
    expect(memoryBundleOf(rows, 1_000_000)).toEqual({ bundle: null, error: "too-large" });
  });

  it("answers no bundle when nothing is selected", () => {
    expect(memoryBundleOf([], 1200)).toEqual({ bundle: null, none: "no-project-memory" });
  });

  // #700 rev2 D1: a run gets the target project's knowledge only; a global row -- however trusted or pinned -- is the
  // person's session rule. Mutation: drop the scope filter in selectMemoryRows -> the global row leads the bundle, red.
  it("admits only the target project's rows; only global rows is no bundle, not an error", () => {
    const global = row(1, { scope: "global", projectKey: null, pinned: true, trust: 1, content: "reply in Chinese" });
    const project = row(2, { content: "the CLI's tests need NOTES_HOME set" });
    expect(memoryBundleOf([global, project], 1200).bundle?.ids).toEqual([2]);
    expect(memoryBundleOf([global], 1200)).toEqual({ bundle: null, none: "no-project-memory" });
  });

  // #748 rev2 R2.2: project rows that exist but none of which is selected are "none-selected", never "no project memory"
  // (the person would be told the project has none). Mutation: answer no-project-memory for every empty selection -> red.
  it("names an empty selection of existing project rows apart from a project with none", () => {
    expect(memoryBundleOf([row(3, { tags: ["retrieval_only"] })], 1200)).toEqual({ bundle: null, none: "none-selected" });
    expect(memoryBundleOf([row(4, { content: "y".repeat(20_000) })], 100)).toEqual({ bundle: null, none: "none-selected" });
  });

  // Tester #751: a task-ranked answer (ORCA_CCMEM_TASK_RECALL=1) is ccmem's selection, not the project's memory, so an
  // empty one cannot say the project has none. Mutation: decide by the answer's project rows on the ranked path -> red.
  it("an empty task-ranked answer is none-selected, never no-project-memory", () => {
    expect(memoryBundleOf([], 1200, true)).toEqual({ bundle: null, none: "none-selected" });
    expect(memoryBundleOf([], 1200)).toEqual({ bundle: null, none: "no-project-memory" });
  });

  // Ruling (session fe392bdd): the two legacy reads become one time-qualified snapshot. Keep the same payload witness.
  it("reads one qualified export and maps the sha256 ccloop will verify", async () => {
    const root = mkdtempSync(join(tmpdir(), "orca-bundle-"));
    roots.push(root);
    const bin = join(root, "fake-ccmem.mjs");
    writeFileSync(bin, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
if (JSON.stringify(process.argv.slice(2)) !== '["export","--json","--current-for-run"]') process.exit(64);
writeFileSync('seen', '', { flag: 'wx' });
const project_key = "github.com/acme/x";
process.stdout.write(JSON.stringify({ version: "orca-run-memory-v1", project_key, exported_at: 1,
  memories: ['project', 'global'].map((scope, i) => ({
    id: 11+i, scope, project_key: i ? null : project_key,
    type: "rule", content: scope + " memory", pinned: 0, source: "user_explicit", trust_score: 0.5,
    tags: null, created_at: 1, updated_at: 1
  })) }));
`);
    chmodSync(bin, 0o755);
    const produced = await produceMemoryBundle({ ccmemBin: bin, env: process.env, cwd: root, budgetTokens: 1200, timeoutMs: 20_000 });
    // #700: the export carries both scopes; the bundle keeps the project's row only.
    expect(produced.bundle?.ids).toEqual([11]);
    expect(produced.bundle?.text).toContain("project memory");
    expect(produced.bundle?.text).not.toContain("global memory");
  });

  it("drops the whole export when a nondefault token budget admits an over-size bundle", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "orca-bundle-over-size-"));
    roots.push(cwd);
    const bin = join(cwd, "ccmem.mjs");
    writeFileSync(bin, `#!/usr/bin/env node
const project_key = "github.com/acme/synthetic";
process.stdout.write(JSON.stringify({ version: "orca-run-memory-v1", project_key, exported_at: 1, memories: [{
  id: 11, scope: "project", project_key, type: "rule", content: "x".repeat(8200), pinned: 0,
  source: "user_explicit", trust_score: 0.5, tags: null, created_at: 1, updated_at: 1,
}] }));
`, { mode: 0o700 });
    // Removing the final byte cap would return a bundle even though ccloop could not accept it.
    const produced = await produceMemoryBundle({ ccmemBin: bin, cwd, env: { ORCA_CCMEM_TASK_RECALL: "0", PATH: process.env.PATH }, budgetTokens: 3000 });
    expect(produced).toEqual({ bundle: null, error: "too-large" });
  });

  it("omits optional run memory from a legacy ccmem that silently ignores the freshness flag", async () => {
    const root = mkdtempSync(join(tmpdir(), "orca-bundle-legacy-"));
    roots.push(root);
    const bin = join(root, "legacy-ccmem.mjs");
    writeFileSync(bin, `#!/usr/bin/env node
const scopeIndex = process.argv.indexOf("--scope");
const scope = scopeIndex < 0 ? "global" : process.argv[scopeIndex + 1];
process.stdout.write(JSON.stringify({ version: "0.7", exported_at: 1, memories: [{
  id: scope === "project" ? 11 : 12, scope, project_key: scope === "project" ? "github.com/acme/x" : null,
  type: "rule", content: "could be expired", pinned: 0, source: "user_explicit", trust_score: 0.5,
  tags: null, created_at: 1, updated_at: 1
}] }));
`);
    chmodSync(bin, 0o755);
    const produced = await produceMemoryBundle({ ccmemBin: bin, env: process.env, cwd: root });
    expect(produced.bundle).toBeNull();
    expect(produced.error).toBe("ccmem-failed:ccmem-run-export-unsupported");
  });

  it.each([
    ["ranked",[31,32],undefined], ["empty",null,undefined],
    ["0.7",null,"ccmem-failed:ccmem-task-export-unsupported"],
    ["orca-run-memory-v1",null,"ccmem-failed:ccmem-task-export-unsupported"],
    ["stderr",null,"ccmem-failed:ccmem-task-memory-unavailable"],
    ["foreign",null,"ccmem-failed:ccmem-task-export-invalid"],
    ["too-many",null,"ccmem-failed:ccmem-task-export-invalid"],
    ["too-wide",null,"ccmem-failed:ccmem-task-export-invalid"],
  ] as const)("uses one private, ranked request for %s", async (mode,ids,error) => {
    const cwd=mkdtempSync(join(tmpdir(),"orca-task-memory-"));
    roots.push(cwd);
    const bin=join(cwd,"task-ccmem.mjs");
    const taskGoal="private test goal 43061";
    writeFileSync(bin,`#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'node:fs';
appendFileSync('seen', 'called\\n', {mode:0o600});
const mode=${JSON.stringify(mode)};
if (JSON.stringify(process.argv.slice(2)) !== '["export","--json","--current-for-run","--query-stdin"]') process.exit(64);
const goal=readFileSync(0,'utf8');
if (goal !== ${JSON.stringify(taskGoal)}) process.exit(65);
if (mode==='stderr') {console.error(goal);process.exit(1);}
const version=['0.7','orca-run-memory-v1'].includes(mode)?mode:'orca-task-memory-v1';
const project_key='demo';
const envelope={version,exported_at:1,...(version==='0.7'?{}:{project_key})};
process.stdout.write(JSON.stringify({...envelope,memories:mode==='empty'?[]:
  Array.from({length:mode==='too-many'?7:2},(_,i)=>({id:31+i,scope:'project',project_key:mode==='foreign'?goal:project_key,type:'rule',
  content:mode==='too-wide'?'q'.repeat(8193):'qualified',pinned:i?1:0,source:'user_explicit',trust_score:0.5,tags:null,created_at:1,updated_at:1}))}));
`,{mode:0o700});
    const result=await produceMemoryBundle({ccmemBin:bin,cwd,env:{...process.env,ORCA_CCMEM_TASK_RECALL:"1"},taskGoal});
    expect(result.bundle?.ids ?? null).toEqual(ids);
    expect(result.error).toBe(error);
    expect(readFileSync(join(cwd,"seen"),"utf8")).toBe("called\n");
  });

  it("does not send task text to a relative executable in the target repository", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "orca-relative-ccmem-"));
    roots.push(cwd);
    writeFileSync(join(cwd,"ccmem"),"#!/bin/sh\nprintf invoked > invoked\n",{mode:0o700});
    const result = await produceMemoryBundle({ccmemBin:"./ccmem",cwd,taskGoal:"private goal",env:{...process.env,ORCA_CCMEM_TASK_RECALL:"1"}});
    expect(existsSync(join(cwd,"invoked"))).toBe(false);
    expect(result).toEqual({bundle:null,error:"ccmem-failed:ccmem-task-bin-invalid"});
  });

  it("records a ccmem failure instead of failing the run", async () => {
    const root = mkdtempSync(join(tmpdir(), "orca-bundle-fail-"));
    roots.push(root);
    const bin = join(root, "failing-ccmem.mjs");
    writeFileSync(bin, "#!/usr/bin/env node\nprocess.stderr.write('nope'); process.exit(3);\n");
    chmodSync(bin, 0o755);
    // mutation (throw from produceMemoryBundle) -> the caller cannot dispatch, red.
    const produced = await produceMemoryBundle({ ccmemBin: bin, env: process.env, cwd: root, timeoutMs: 20_000 });
    expect(produced.bundle).toBeNull();
    expect(produced.error).toMatch(/^ccmem-failed:/);
  });
});