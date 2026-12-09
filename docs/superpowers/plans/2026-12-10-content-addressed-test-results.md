# Content-addressed test results — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A test file's green result is reused when the hash of everything it reads is unchanged, so `test:full` re-runs approach the changed set.

**Architecture:** One new module `scripts/testResultsCache.mjs` owns the key (transitive literal-import closure + config + identity + env), a per-(suite, file, key) store under the git common dir, and a conservative "not cacheable" verdict. `scripts/test-affected.mjs` gains a partition step before `runVitest` and records greens after; the record/reuse policy lives in the gate, not the module.

**Tech Stack:** Node ESM scripts (`.mjs`), vitest, `node:crypto`.

**Spec:** `docs/superpowers/specs/2026-12-10-content-addressed-test-results-design.md`

## Global Constraints

- The cache must never turn a red into a green: only a record with `status: "reusable"` at the exact key is reused; any non-zero vitest result is never recorded.
- First green at a new key is `provisional`; a second green at the same key promotes it to `reusable` (spec §5.4).
- Files that spawn a process (`child_process` in closure) or use a non-literal import/require are **not cacheable**.
- Reuse is printed with counts; it is never reported as "tests passed" (Rule 12).
- `--force` ignores the cache and runs everything.
- The store lives under `git rev-parse --git-common-dir`, so worktrees share it, like the existing green stamp.
- Only `npm test` is gated per patch set; `test:full` is for release (Rule 18). This plan does not change that.

## Review Focus

- A test that reads a file **outside** its literal import closure (a fixture path built from a string, a `TEXT_READERS` data dir): expected to be covered by `TEXT_READERS` or classified not cacheable; a miss here is a silent wrong green.
- A test whose **skipped** count changes for an environment reason (an opt-in E2E turning on): expected the skip-count mismatch to refuse the green and re-run.
- A **flaky** test green once: expected `provisional` so it is not reused on the strength of one green.
- A **deleted** test file: expected its records to be pruned or harmless (a stale record keyed by a file that no longer exists is never consulted).
- A gate run that **times out** or is killed mid-run: expected partial records are fine (a green already recorded is valid; no half-written record because writes are atomic enough for JSON — see Task 2).

---

### Task 1: The key and the static classifier (`scripts/testResultsCache.mjs`)

**Files:**
- Create: `scripts/testResultsCache.mjs`
- Test: `tests/scripts/testResultsCache.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `closureOf(root, entry, { readText, exists }) -> { files: Set<string>, texts: Map<string, string> }`
  - `literalImports(root, file, text) -> string[]`
  - `notCacheableReason(fileText, closureTexts) -> string | null`
  - `environmentFacts(env) -> Array<[string, string]>`
  - `resultKey({ suite, file, fileHash, depHashes, configHashes, textHashes, identity, env }) -> string` (hex sha256)
  - `makeHasher(root) -> { hash(rel): string, text(rel): string | null }`
  - `directoryHash(root, rel, hashFile) -> string`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closureOf, notCacheableReason, resultKey, environmentFacts } from "../../scripts/testResultsCache.mjs";

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "r10-key-"));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
const readTextIn = (root: string) => (rel: string) => { try { return require("node:fs").readFileSync(join(root, rel), "utf8"); } catch { return null; } };

describe("closureOf", () => {
  it("follows a transitive literal import", () => {
    const root = repo({ "tests/a.test.ts": 'import "../src/a.js";', "src/a.ts": 'import "./b.js";', "src/b.ts": "export const b = 1;" });
    const { files } = closureOf(root, "tests/a.test.ts", { readText: readTextIn(root) });
    expect([...files].sort()).toEqual(["src/a.ts", "src/b.ts", "tests/a.test.ts"]);
  });
  it("does not follow a non-literal import", () => {
    const root = repo({ "tests/a.test.ts": 'const m = await import("./x/" + name);', "src/x.ts": "" });
    const { files } = closureOf(root, "tests/a.test.ts", { readText: readTextIn(root) });
    expect([...files]).toEqual(["tests/a.test.ts"]);
  });
});

describe("notCacheableReason", () => {
  it("flags child_process in the closure", () => {
    const root = repo({ "tests/a.test.ts": 'import "../h.js";', "h.ts": 'import { spawn } from "node:child_process";' });
    const { files, texts } = closureOf(root, "tests/a.test.ts", { readText: readTextIn(root) });
    expect(notCacheableReason(texts.get("tests/a.test.ts")!, texts)).toMatch(/spawns a process/);
    expect(files.size).toBe(2);
  });
  it("flags a non-literal dynamic import in the file itself", () => {
    expect(notCacheableReason('await import("./" + name);', new Map())).toMatch(/non-literal/);
  });
  it("returns null for a plain file", () => {
    expect(notCacheableReason('import "./x.js";', new Map([["a.ts", 'import "./x.js";']]))).toBeNull();
  });
});

describe("resultKey", () => {
  const base = { suite: "root", file: "tests/a.test.ts", fileHash: "f", depHashes: [["src/a.ts", "a"]], configHashes: [["vitest.config.ts", "c"]], textHashes: [], identity: [["node", "v22.23.4"]], env: [["TZ", "UTC"]] };
  it("is stable across input order", () => {
    expect(resultKey(base)).toBe(resultKey({ ...base, depHashes: [["src/a.ts", "a"]] }));
  });
  it("changes when a dependency hash changes", () => {
    expect(resultKey(base)).not.toBe(resultKey({ ...base, depHashes: [["src/a.ts", "DIFFERENT"]] }));
  });
  it("changes when an identity fact changes", () => {
    expect(resultKey(base)).not.toBe(resultKey({ ...base, identity: [["node", "v24.22.3"]] }));
  });
});

describe("environmentFacts", () => {
  it("keeps only allowlisted names, sorted, with values", () => {
    expect(environmentFacts({ TZ: "UTC", PATH: "/x", LANG: "en", VITEST_MAX_WORKERS: "2" } as any))
      .toEqual([["LANG", "en"], ["TZ", "UTC"], ["VITEST_MAX_WORKERS", "2"]]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/scripts/testResultsCache.test.ts`
Expected: FAIL — `Cannot find module '../../scripts/testResultsCache.mjs'`.

- [ ] **Step 3: Implement the module**

Write `scripts/testResultsCache.mjs` exactly as in the spec's §4–§5.1, exporting every name in the Interfaces block. `closureOf` cycle-safe; `literalImports` mirrors `test-affected.mjs`'s `RELATIVE_IMPORT`; `notCacheableReason` returns the first reason found (non-literal load, then `child_process` in closure); `resultKey` sorts each group and joins `JSON.stringify`ed rows with `\n` before hashing.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/scripts/testResultsCache.test.ts`
Expected: PASS (all cases).

- [ ] **Step 5: Commit**

```bash
git add scripts/testResultsCache.mjs tests/scripts/testResultsCache.test.ts
git commit -m "feat(test-gate): a content-addressed key for a test file's inputs (R10-A) (#644)"
```

---

### Task 2: The store — record, load, prune (`scripts/testResultsCache.mjs`)

**Files:**
- Modify: `scripts/testResultsCache.mjs`
- Test: `tests/scripts/testResultsCache.test.ts`

**Interfaces:**
- Consumes: `resultKey`, `closureOf` from Task 1.
- Produces:
  - `resultsDir(commonDir) -> string`
  - `recordPath(commonDir, suite, file, key) -> string`
  - `loadRecord(commonDir, suite, file, key) -> { status: "provisional" | "reusable", durationMs, ... } | null`
  - `storeRecord(commonDir, { suite, file, key, durationMs, skippedTests, head, at? }) -> record`
  - `prune(commonDir, suite, file, currentKey) -> void`

- [ ] **Step 1: Write the failing test**

```ts
import { loadRecord, storeRecord } from "../../scripts/testResultsCache.mjs";

describe("the store", () => {
  it("a first green is provisional and is not reusable; a second green at the same key is", () => {
    const dir = mkdtempSync(join(tmpdir(), "r10-store-"));
    storeRecord(dir, { suite: "root", file: "tests/a.test.ts", key: "k1", durationMs: 10, skippedTests: 0, head: "h" });
    expect(loadRecord(dir, "root", "tests/a.test.ts", "k1")!.status).toBe("provisional");
    storeRecord(dir, { suite: "root", file: "tests/a.test.ts", key: "k1", durationMs: 11, skippedTests: 0, head: "h" });
    expect(loadRecord(dir, "root", "tests/a.test.ts", "k1")!.status).toBe("reusable");
  });
  it("a different key is a separate record", () => {
    const dir = mkdtempSync(join(tmpdir(), "r10-store-"));
    storeRecord(dir, { suite: "root", file: "tests/a.test.ts", key: "k1", durationMs: 1, skippedTests: 0, head: "h" });
    expect(loadRecord(dir, "root", "tests/a.test.ts", "k2")).toBeNull();
  });
  it("keeps at most three records per file", () => {
    const dir = mkdtempSync(join(tmpdir(), "r10-store-"));
    for (const k of ["k1", "k2", "k3", "k4"]) storeRecord(dir, { suite: "root", file: "tests/a.test.ts", key: k, durationMs: 1, skippedTests: 0, head: "h" });
    const { readdirSync } = require("node:fs");
    const kept = readdirSync(join(dir, "orca-gate", "results", "root", "tests_a.test.ts"));
    expect(kept.length).toBeLessThanOrEqual(3);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/scripts/testResultsCache.test.ts -t "the store"`
Expected: FAIL — `loadRecord is not a function`.

- [ ] **Step 3: Implement the store**

Add `resultsDir`, `recordPath`, `loadRecord`, `storeRecord`, `prune` per spec §5.1. `storeRecord` reads the previous record at the same key to decide `provisional` → `reusable`. Writes go through `writeFileSync` to a per-key path (a record is small; no temp+rename is needed because a partial read is rejected by the `JSON.parse` catch in `loadRecord`).

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/scripts/testResultsCache.test.ts -t "the store"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/testResultsCache.mjs tests/scripts/testResultsCache.test.ts
git commit -m "feat(test-gate): a per-file result store keyed by input hash (R10-A) (#644)"
```

---

### Task 3: The gate partition — reuse and record in `test-affected.mjs`

**Files:**
- Modify: `scripts/test-affected.mjs` (the `runSelection` body, after `acquireLock` and `ensureWebDist`)
- Test: `tests/scripts/testResultsCache.test.ts` (unit) plus an end-to-end criterion below

**Interfaces:**
- Consumes: everything from Tasks 1–2.
- Produces: changed `runSelection` behaviour — a `reused: string[]` and `ran: string[]` split; the report JSON gains a `reused` field; the summary prints counts.

- [ ] **Step 1: Write the failing end-to-end criterion**

Create `tests/scripts/testResultsCacheGate.test.ts` that runs the gate script against a two-file fixture repo: run once (both run), run again with nothing changed (both reused, printed count 2), then touch a transitive import of one (that one re-runs, the other is reused). Use `spawnSync("node", ["scripts/test-affected.mjs", "--full", "--force"], { cwd: fixtureRoot, env: {...} })` and assert on the printed lines and exit code. Build the fixture with one test importing `src/a.ts` → `src/b.ts` and a second test importing an unrelated module.

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/scripts/testResultsCacheGate.test.ts`
Expected: FAIL — the second run reports all files ran.

- [ ] **Step 3: Implement the partition**

In `runSelection`: before `runVitest`, compute for each selected file its key and `notCacheableReason`; split into `reused` (has a `reusable` record at that key) and `toRun`. Run only `toRun`; after a green suite, for each file that ran and passed with `failed === 0` and was not in `neverRanFiles`, call `storeRecord`. Print `reused N files (saved X s recorded)` and `not cacheable: M files`. `--force` skips the reuse split.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/scripts/testResultsCacheGate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/test-affected.mjs tests/scripts/testResultsCacheGate.test.ts
git commit -m "feat(test-gate): reuse a file's green result when its inputs are unchanged (R10-A) (#644)"
```

---

### Task 4: Named mutations (each seen red)

**Files:** clone under the session scratchpad (`git clone --local`), not the working tree.

- [ ] **Step 1: Mutation M1 — drop a transitive import from the key.** In the clone, make `closureOf` depth-1. Run the gate criterion from Task 3. Expected: the "touch `src/b.ts` re-runs the file" case fails (wrongly reused).
- [ ] **Step 2: Mutation M2 — key includes `Date.now()`.** Expected: "second run reuses" fails (never reused).
- [ ] **Step 3: Mutation M3 — record before status is checked.** Expected: "no red is recorded" fails.
- [ ] **Step 4: Mutation M4 — treat a blind file as cacheable.** Expected: the "not cacheable" count criterion fails.
- [ ] **Step 5: Mutation M5 — reuse a provisional record.** Expected: "provisional is not reused" fails.
- [ ] **Step 6: Mutation M6 — drop the ccloop pin from identity.** Expected: "a pin change invalidates" fails.
- [ ] **Step 7: Record each mutation's red output in the ledger entry (Task 5).**
- [ ] **Step 8: Commit** (the plan's own tests only; mutations stay in the clone).

```bash
git add tests/scripts/testResultsCache.test.ts tests/scripts/testResultsCacheGate.test.ts
git commit -m "test(test-gate): a planted change in a transitive import invalidates a reused green (R10-A) (#644)"
```

---

### Task 5: Gate the whole change, ledger entry, merge

- [ ] **Step 1: Run `npm test` for the changed scripts** (`node scripts/test-affected.mjs`; the change is the new module + script + two tests).
- [ ] **Step 2: Run the new criteria alone** to confirm they are green: `npx vitest run tests/scripts/testResultsCache.test.ts tests/scripts/testResultsCacheGate.test.ts`.
- [ ] **Step 3: Write the ledger entry** in `docs/superpowers/specs/2026-12-10-content-addressed-test-results-design.md` §10 "As built", naming each mutation and its red output, and the measured reuse count on a real `test:full` re-run.
- [ ] **Step 4: Merge with `--ff-only` and push** (operator authorized this round: `allow-push`).
