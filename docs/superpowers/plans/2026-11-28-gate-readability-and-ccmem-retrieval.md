# Gate Readability and ccmem Retrieval Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Orca's full test gate report only product failures (named premises instead of environment noise), stop two guard tests from being skippable, and give ccmem an honest stable-section filter plus retrieval readouts.

**Architecture:** Three independent batches. (A) Test-suite setup owns the host-environment workarounds: a socket-safe temp root, a `process.execPath` launcher, and one prerequisite checker that `test:full` calls before vitest. (B) `test-affected.mjs` gains an explicit guard-file table and the pre-commit hook runs those two guards when their inputs change. `relocateUserData.ts` classifies runtime artifacts by shape instead of by name. (C) ccmem filters the stable section by the same status/decay clause the cache rebuild uses, and `admin diagnose --retrieval` starts reporting what the fused score actually did.

**Tech Stack:** TypeScript + vitest (Orca), Node ESM + `node --test` (ccmem), SQLite.

**Spec:** `orca_archived_files/issue-20261023.md` issues #588, #589, #590, #591, #585, #583, #584, #581 (their bodies are the acceptance criteria; quoted values below are copied from them).

## Global Constraints

- `TMPDIR=/tmp npm test` / `npm run test:full` is the gate; `npm run verify` only at release. Same tree green is not re-run (Rule 18).
- Never run a test against the real `~/.orca` or `~/.claude/ccmem`; every new criterion uses a temp root or the existing relocated setup.
- Any changed criterion carries a `Ruling:` comment quoting the human authorization (2026-11-28: 「这次批准改写所有必要的判据」).
- Each task ends with a focused run and a commit.
- ccmem's migration number must not change; #585/#583/#584/#581 add no schema.

---

## File Structure

**Orca**
- Create `tests/setup/socketSafeTmp.ts` — pure chooser for a temp base whose deepest generated socket path fits 103 bytes.
- Modify `tests/setup/scopeTmpdir.ts` — use it; keep the reset/cleanup.
- Modify `tests/setup/relocateUserData.ts` — use it; classify runtime artifacts by shape; attribute external writers.
- Create `tests/setup/socketSafeTmp.test.ts` — chooser and budget tests.
- Modify `tests/setup/relocateUserData.test.ts` — service-lock / retired-lock / socket / WAL cases.
- Modify `tests/helpers/fakeClaude.ts` — wrapper launches `process.execPath`.
- Create `tests/helpers/fakeClaude.test.ts` — the fake runs with a PATH that has no `node`.
- Create `scripts/testPrerequisites.mjs` — named premise checks (TMPDIR socket budget, sibling ccloop build + fake fixture).
- Create `tests/scripts/testPrerequisites.test.ts` — premise matrix.
- Modify `scripts/test-affected.mjs` — call the checker before vitest when `--full` or a selected file reads the real ccloop; add the guard-file table.
- Modify `tests/scripts/testAffected.test.ts` — two guard-selection rows.
- Modify `scripts/githooks/pre-commit` — conditional guard run.
- Modify `tests/scheduler/sandbox.ts` + `tests/scheduler/scenarios/S3.test.ts` — non-throwing premise and `describe.skipIf` (direct `vitest run` shape).

**ccmem**
- Modify `scripts/lib/context-file.mjs` — `selectStableRows` filters `status`/`decay_status`.
- Modify `scripts/lib/cmd/orca-correction.mjs` — rebuild the injection cache after archiving.
- Create `tests/integration/stable-status-filter.test.mjs` — stale cache row excluded; correction archive excluded.
- Modify `scripts/lib/retrieval.mjs` — return `candidates` alongside `total`.
- Modify `scripts/handlers/prompt-submit.mjs` — record `retrieval_candidates`.
- Modify `scripts/lib/admin/diagnose.mjs` — `lexical` and `candidate_ratio` readouts.
- Modify `scripts/cli.mjs` — print the two new diagnostic lines.
- Create `tests/unit/retrieval-readouts.test.mjs` — pure summarizers + diagnose shape.
- Modify `scripts/daemon/self-restart.mjs` + `scripts/lib/admin/daemon.mjs` — record a code stamp at startup and report staleness.
- Create `tests/unit/daemon-code-freshness.test.mjs` — pure freshness function.

---

### Task 1: A fake claude that does not need `node` on PATH (#590 root B)

**Files:**
- Modify: `tests/helpers/fakeClaude.ts:84`
- Test: `tests/helpers/fakeClaude.test.ts` (create)

**Interfaces:**
- Produces: `fakeClaude()` unchanged; the generated wrapper is `#!/bin/sh\nexec '<process.execPath>' '<target>' …`, independent of PATH.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { fakeClaude } from "./fakeClaude.js";

describe("the fake claude launcher (#590 root B)", () => {
  it("runs when PATH has no node", async () => {
    const f = await fakeClaude();
    await f.scenario(1, { steps: [], result: { subtype: "success", cost: 0 }, exitCode: 0 });
    const env = f.env({ PATH: "/usr/bin:/bin" });
    const { execFile } = await import("node:child_process");
    const out = await new Promise<string>((resolve, reject) => {
      execFile(f.claude, [], { env }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    });
    expect(out).toBeDefined();
    await f.teardown();
  });
});
```

- [ ] **Step 2: Run it and watch it fail** — `TMPDIR=/tmp npx vitest run tests/helpers/fakeClaude.test.ts`; expected: `exec: node: not found` / non-zero exit.

- [ ] **Step 3: Implement** — in `fakeClaude.ts`, add
  `const sh = (s: string) => \`'\${s.replace(/'/g, "'\\''")}'\`;`
  and change the wrapper to
  `` const wrapper = (target: string, ...pre: string[]): string => `#!/bin/sh\nexec ${sh(process.execPath)} ${sh(target)} ${pre.map(sh).join(" ")} "$@"\n`; ``

- [ ] **Step 4: Re-run** — expected PASS.

- [ ] **Step 5: Commit** — `test(chain): the fake claude needs no node on PATH (#590)`.

### Task 2: A temp base whose deepest socket path fits 103 bytes (#590 root A)

**Files:**
- Create: `tests/setup/socketSafeTmp.ts`
- Modify: `tests/setup/scopeTmpdir.ts:29`
- Modify: `tests/setup/relocateUserData.ts:23`
- Test: `tests/setup/socketSafeTmp.test.ts` (create)

**Interfaces:**
- Produces: `socketSafeTmpBase(outer: string): string` returns `outer` when `join(outer, "orca-tmp-XXXXXX", "orca-test-control-XXXXXX", "proj-12345678", "control.sock")` is ≤ 103 bytes, else `/tmp`. `socketPathBytes(outer: string): number`.

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { socketPathBytes, socketSafeTmpBase } from "./socketSafeTmp.js";

describe("the scoped temp base keeps control.sock bindable (#590 root A)", () => {
  it("keeps a short base and moves a long macOS base under /tmp", () => {
    expect(socketPathBytes("/tmp")).toBeLessThanOrEqual(103);
    expect(socketSafeTmpBase("/tmp")).toBe("/tmp");
    const long = "/private/var/folders/3q/78bzppn50l3b8xxv5221g34c0000gp/T";
    expect(socketPathBytes(long)).toBeGreaterThan(103);
    expect(socketSafeTmpBase(long)).toBe("/tmp");
    expect(socketPathBytes(socketSafeTmpBase(long))).toBeLessThanOrEqual(103);
  });
});
```

- [ ] **Step 2: Run and watch it fail** — module does not exist.

- [ ] **Step 3: Implement** — `socketPathBytes` = `Buffer.byteLength(join(outer, "orca-tmp-XXXXXX", "orca-test-control-XXXXXX", "proj-12345678", "control.sock"), "utf8")`; `socketSafeTmpBase` returns `outer` if `<= 103` else `/tmp`. In `scopeTmpdir.ts` replace `join(tmpdir(), "orca-tmp-")` with `join(socketSafeTmpBase(tmpdir()), "orca-tmp-")`; in `relocateUserData.ts` replace `join(tmpdir(), "orca-test-control-")` with `join(socketSafeTmpBase(tmpdir()), "orca-test-control-")`.

- [ ] **Step 4: Re-run** — PASS; then `TMPDIR=/private/var/folders/3q/78bzppn50l3b8xxv5221g34c0000gp/T npx vitest run tests/panel/correctApi.test.ts tests/panel/withdrawApi.test.ts` must be 34/34 (same shape as the issue's control experiment).

- [ ] **Step 5: Commit** — `test(setup): keep the scoped control socket under 103 bytes (#590)`.

### Task 3: Named prerequisites before `test:full` runs (#589)

**Files:**
- Create: `scripts/testPrerequisites.mjs`
- Test: `tests/scripts/testPrerequisites.test.ts` (create)
- Modify: `scripts/test-affected.mjs` (before spawning vitest)

**Interfaces:**
- Produces: `checkTestPrerequisites({ root, tmpdir = process.env.TMPDIR ?? os.tmpdir(), env = process.env }): { ok: boolean; problems: Array<{ code: string; detail: string; fix: string }> }`.
  Codes: `tmpdir-socket-too-long`, `ccloop-bin-missing`, `ccloop-fixture-missing`.
- The checker is pure w.r.t. paths (takes `root`), so tests use temp trees.

- [ ] **Step 1: Write the failing test** — three rows: a temp root with no sibling → `ccloop-bin-missing`; with `dist/cli.js` but no `tests/fixtures/fake-codex.mjs` → `ccloop-fixture-missing`; with both and short tmpdir → `ok: true`. Each problem's `fix` contains an executable command.

- [ ] **Step 2: Run and watch it fail** — module missing.

- [ ] **Step 3: Implement** — resolve the ccloop root as `env.ORCA_CCLOOP_BIN ? dirname(dirname(bin)) : join(root, "..", "ccloop")`; check the two paths; use `socketPathBytes` logic (duplicate the 4-line budget here: `join(tmpdir, "orca-tmp-XXXXXX", "orca-test-control-XXXXXX", "proj-12345678", "control.sock")` ≤ 103).

- [ ] **Step 4: Wire** — in `test-affected.mjs`, after `changed`/selection is known and before `vitest`, call the checker when `full` or the selected root files include a `realCcloopTests` row. On `!ok`, print each `code: detail` + `fix:` and `process.exit(1)`.

- [ ] **Step 5: Re-run** — `TMPDIR=/tmp node scripts/test-affected.mjs --full --dry-run` on this tree is ok; then temporarily `mv ccloop/dist/cli.js` **in a clone only** and assert the named refusal (never move the real build).

- [ ] **Step 6: Commit** — `test(gate): name the premises test:full needs before it runs (#589)`.

### Task 4: A skipped scheduler scenario is skipped, not failed (#589 / S3)

**Files:**
- Modify: `tests/scheduler/sandbox.ts` — export `ccloopBinProblem(): string | null` using the same resolution as `resolveCcloopBin`.
- Modify: `tests/scheduler/scenarios/S3.test.ts:31` — `describe.skipIf(ccloopBinProblem() !== null)(...)`.

- [ ] **Step 1: Write the failing test** — a tiny `tests/scheduler/premise.test.ts` that imports `ccloopBinProblem` and asserts it returns `null` on this tree and a string when `ORCA_CCLOOP_BIN` points at a missing path (pass the env through a parameter: `ccloopBinProblem(env = process.env)`).
- [ ] **Step 2: Run and watch it fail** — not exported.
- [ ] **Step 3: Implement** — refactor `resolveCcloopBin` to `return ccloopBinProblem() ?? path`; `S3.test.ts` wraps its `describe` with `skipIf`.
- [ ] **Step 4: Run** — `TMPDIR=/tmp npx vitest run tests/scheduler/ccloopRunner.test.ts tests/scheduler/scenarios/S3.test.ts` → 13/13 + 5 skipped (not failed).
- [ ] **Step 5: Commit** — `test(scheduler): a missing ccloop build skips S3 instead of failing it (#589)`.

### Task 5: Guard tests follow the files that can break them (#591)

**Files:**
- Modify: `scripts/test-affected.mjs` — `GUARD_FILES` table.
- Test: `tests/scripts/testAffected.test.ts` — two rows.

**Interfaces:**
- `const GUARD_FILES: Array<[RegExp, string]> = [[/^src\/control\/errors\.ts$/, "tests/commands/drift.test.ts"], [/^src\/control\/migrations\.ts$/, "tests/control/artifactReclaim.test.ts"]];` A changed path matching a pattern selects the test with reason `` `${p} (guard: generated/reclaim invariant)` ``.

- [ ] **Step 1: Write the failing rows** — in the existing dry-run describe, add: commit a change to `src/control/errors.ts` → output contains `tests/commands/drift.test.ts`; commit a change to `src/control/migrations.ts` → contains `tests/control/artifactReclaim.test.ts`.
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement** — apply `GUARD_FILES` in the `for (const p of changed)` loop before the `src/` branch.
- [ ] **Step 4: Re-run** — both rows pass; full `tests/scripts/testAffected.test.ts` green.
- [ ] **Step 5: Commit** — `test(gate): select the guard tests by the files that can break them (#591)`.

### Task 6: Run the two guards at commit time (#591)

**Files:**
- Modify: `scripts/githooks/pre-commit`

- [ ] **Step 1: Add a conditional block** — if `git diff --cached --name-only` matches `^src/control/(errors|migrations)\.ts$|^src/commands/registry\.ts$|^tests/(commands/drift|control/artifactReclaim)\.test\.ts$`, run `npx vitest run tests/commands/drift.test.ts tests/control/artifactReclaim.test.ts --maxWorkers=1 --reporter=dot` and fail the commit on non-zero. Output goes to a temp file first (Rule 14).
- [ ] **Step 2: Verify by hand** — stage a one-line change to `src/control/errors.ts`, run `sh scripts/githooks/pre-commit`; expected: the two files run. Unstage; run it again; expected: the two files do not run.
- [ ] **Step 3: Commit** — `chore(hooks): run the generated-doc and reclaim guards when their inputs change (#591)`.

### Task 7: The user-data guard classifies runtime artifacts by shape (#588)

**Files:**
- Modify: `tests/setup/relocateUserData.ts`
- Test: `tests/setup/relocateUserData.test.ts` (extend)

**Interfaces:**
- Produces: `isRuntimeArtifact(prefix: string, entry: string): boolean` (exported for the test).
  True for: `panel/logs`, `panel/panel.json`, `panel/panel.lock`, `panel/service-lock`, `panel/recovery-lock`, `panel/retired-lock-*`, any entry named `control.sock`, any entry ending `-wal` or `-shm` beside a `.sqlite`/`.db`, and the existing `RUNTIME_DIR` matches.
- `userDataSnapshot` keeps its signature.

- [ ] **Step 1: Write the failing tests** — in the temp root add `panel/service-lock/owner.json`, `panel/retired-lock-abc/owner.json`, `control/control.sqlite-wal`, `control/control.sock`; snapshot before/after writes to them must be equal; writing `control/records/x.json` must still differ.
- [ ] **Step 2: Run and watch them fail.**
- [ ] **Step 3: Implement** — replace the two name checks in `walk` with `isRuntimeArtifact(prefix, entry)`; keep the `person/`, `vault/`, service-definition and `control.sqlite` guards.
- [ ] **Step 4: Attribution** — in the `afterAll`, when the diff is non-empty and a panel is alive (`panel.json` has a pid that answers `kill(pid,0)`), print `external writer detected: the running panel (pid N) wrote <paths>; stop the panel to make this guard quiet` before the `expect`. If `ORCA_TEST_ALLOW_LIVE_PANEL=1`, skip the assertion. A dead/absent panel keeps the existing message.
- [ ] **Step 5: Re-run** — `npx vitest run tests/setup/relocateUserData.test.ts` green, plus the issue's 4 panel files with the panel running: `TMPDIR=/tmp npx vitest run tests/control/systemDebug.test.ts tests/control/splitDeliveryGraph.test.ts tests/control/splitWriteSetSerial.test.ts tests/commands/groupShowDelivery.test.ts`.
- [ ] **Step 6: Commit** — `test(setup): compare runtime artifacts by shape and name the external writer (#588)`.

### Task 8: ccmem's stable section cannot hold a non-injectable row (#585)

**Files:**
- Modify: `scripts/lib/context-file.mjs:210-233`
- Modify: `scripts/lib/cmd/orca-correction.mjs` (after the archive UPDATE)
- Test: `tests/integration/stable-status-filter.test.mjs` (create)

**Interfaces:**
- `selectStableRows` adds `AND status = 'active' AND decay_status IN ('active','probation')` to the `memories` query (same clause as `rebuildInjectionCache`).
- `cmdOrcaCorrection` calls `rebuildInjectionCache(db, null)` and `rebuildInjectionCache(db, projectKey)` after archiving, matching `security-audit.mjs:219-222`.

- [ ] **Step 1: Write the failing test** — seed a global memory, `rebuildInjectionCache(db, null)`, then `UPDATE memories SET decay_status='archived'` without rebuilding; assert `selectStableRows(db, PROJECT_KEY)` omits it. Second case: run the correction archive path and assert the same.
- [ ] **Step 2: Run and watch both fail.**
- [ ] **Step 3: Implement** the WHERE clause and the rebuild calls.
- [ ] **Step 4: Re-run** — the new file plus `tests/integration/forget-pin-cache.test.mjs` and `tests/integration/orca-correction.test.mjs`.
- [ ] **Step 5: Commit** — `fix(injection): a stable row must still be injectable (#585)`.

### Task 9: Retrieval readouts say what the fused score did (#583 / #584)

**Files:**
- Modify: `scripts/lib/retrieval.mjs` — return `candidates` in the result object (the `scored.length` already computed at `:651`).
- Modify: `scripts/handlers/prompt-submit.mjs:167-174` — add `retrieval_candidates: retrieval.candidates ?? null`.
- Modify: `scripts/lib/admin/diagnose.mjs` — `getRetrievalDiagnostics` gains `lexical` and `candidate_ratio`; export `summarizeLexical(scoresRows)` and `summarizeCandidates(metricRows)` for the test.
- Modify: `scripts/cli.mjs` — under `--retrieval`, print `lexical: N/M prompts had an FTS candidate (last <days>d); weight 0.4 contributes X` and `candidates: matched+gated median N of pool median M`.
- Test: `tests/unit/retrieval-readouts.test.mjs` (create)

**Interfaces:**
- `summarizeLexical(rows)` → `{ scored: number, with_fts: number }` from `recent_injections.scores` JSON.
- `summarizeCandidates(rows)` → `{ matched_gated_p50, pool_p50, ratio_p50 }`.
- `getRetrievalDiagnostics` returns `lexical: { scored, with_fts, weight }` and `candidate_ratio: { matched_gated_p50, pool_p50, ratio_p50 }`; both are `null` when there is no data.

- [ ] **Step 1: Write the failing test** — feed three score arrays (`fts:0`, `fts:0`, `fts:2`) → `{scored:3, with_fts:1}`; feed metric rows with `retrieval_pool` and `matched + retrieval_gated` → medians and ratio; assert a zero-fts store reports `with_fts: 0` (not omitted).
- [ ] **Step 2: Run and watch it fail.**
- [ ] **Step 3: Implement** the two summarizers and the two diagnose fields; add the two CLI lines.
- [ ] **Step 4: Re-run** — the new unit file plus `tests/integration/admin-diagnose-command.test.mjs`.
- [ ] **Step 5: Commit** — `feat(diagnose): report the lexical channel and the candidate denominator (#583 #584)`.

### Task 10: Daemon status names stale code, not just stale schema (#581)

**Files:**
- Modify: `scripts/daemon/self-restart.mjs` — `writeDaemonStartupState` also writes `daemon_startup_code_stamp` (JSON `{ mtime_ms, size }` of `scripts/daemon/main.mjs`).
- Modify: `scripts/lib/admin/daemon.mjs` — `describeDaemonStatus` (the object at `:757`) adds `code: { stale, startup_stamp, current_stamp }` and `schema: { stale, startup_version, latest_migration_version }`.
- Test: `tests/unit/daemon-code-freshness.test.mjs` (create) — pure `describeCodeFreshness({ recorded, current, startupSchema, latestMigration })` → `{ code_stale, schema_stale }`.

- [ ] **Step 1: Write the failing test** — equal stamps → both false; changed mtime → `code_stale: true`; `startupSchema < latestMigration` → `schema_stale: true`; missing recorded stamp → `code_stale: true` with `unknown-startup-stamp`.
- [ ] **Step 2: Run and watch it fail.**
- [ ] **Step 3: Implement** — export the pure function from `daemon.mjs`; `writeDaemonStartupState` writes the stamp; the status object calls the function. Do not restart the daemon (human-only).
- [ ] **Step 4: Re-run** — the new unit file plus `tests/integration/admin-daemon-command.test.mjs` and `tests/integration/daemon-status-consistency.test.mjs`.
- [ ] **Step 5: Commit** — `fix(daemon): status reports stale code and stale schema (#581)`.

### Final verification

- [ ] Orca: `TMPDIR=/tmp npm test` (affected) → typecheck/build RC 0; then `TMPDIR=/tmp npm run test:full` and read the full report.
- [ ] Orca: `npm run build` + `npm run build --workspace web` + `orca panel restart`; then re-test #562/#564/#558/#580 on the running panel.
- [ ] ccmem: `env -u CCMEM_CONFIG_PATH CCMEM_INSTALL_NODE_PATH=/usr/local/bin/node NODE_OPTIONS=--no-warnings npm test` → full green.
- [ ] Update the three handoffs; do not write live SHAs.
