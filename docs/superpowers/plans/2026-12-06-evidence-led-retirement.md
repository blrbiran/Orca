# Evidence-led retirement: recovery preparation and test pilot — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify the legacy landing recovery window through the real assembled boot, then retire one proven duplicate test pair — without deleting any production code this round.

**Architecture:** The old round engine stays untouched. A new fixture seeds the exact persisted `landing` outbox shape an old writer left, and new criteria drive `assembleControlRuntime(...).recover()` against it under three blockers (repo lock, Git mismatch, artifact mismatch) plus a two-run partial-acceptance restart. The #660 pilot merges two pure V5 prompt-rule test files into one, with mutation evidence already frozen. The deletion of `runPreparedRound`/`ControlService.run`/`runProfiled`/`makeControlledExecution` waits for the immutable rollback artifact (awaitingHuman).

**Tech Stack:** TypeScript, Node 22.23.4, better-sqlite3 via `node:sqlite`, Vitest, real Git.

**Spec:** `docs/superpowers/specs/2026-12-06-evidence-led-retirement-design.md` (read its Independent builder check section first). Governing: `docs/superpowers/specs/2026-12-05-four-repository-master-design.md` §§7, 9, 12 + `docs/research/2026-12-05-master-qualification-corrections.md`.

## Global Constraints

- Node 22.23.4 first on PATH (`export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:$PATH"`); `TMPDIR=/tmp`; `ORCA_CCLOOP_BIN=/private/tmp/orca-644-pin.FFDU0P/ccloop/dist/cli.js` (realpath, commit `81ab130f7339e2643a43659147009a726edfd1d6`).
- Rule 18: per patch set `npm test -- --base <parent> --maxWorkers=2 --reporter=dot` redirected to a file, read back whole; no `test:full`, no `verify`.
- Mutations/fault injection only in `git clone --local` copies (existing clone: `/private/tmp/orca-644-local-clone.I7QGeS/orca`, node_modules symlinked). Main worktree zero-touch for mutations.
- Rule 17: every fixture writes under its own `mkdtemp` root; never the real `~/.orca`.
- Historical comments and published specs verbatim; corrections append. Human ruling comments (`Ruling:`) preserved when moving test code.
- No production code changes in Tasks 1–2. Task 3 changes only test files + the deletion ledger.
- Verification runs redirect to files under `docs/research/evidence/` (committed) or `/private/tmp/` (cited by path); never filter a verification run through grep/tail pipes for the verdict — read the file.

## Review Focus

- A held repo lock, a wrong Git parent chain, or missing artifact bytes must each leave the original `landing` row byte-identical at `delivered=0`, write no acceptance, and mint no new run id — while the same boot may still settle the legacy run's usage legitimately.
- A restart with the first acceptance of a two-run intent already committed must complete the second, keep the first byte-identical, merge nothing, charge nothing twice.
- After the blocker clears, acceptance content/hash must match independently observed Git SHAs; replay changes nothing.
- The merged prompt test must still fail on a production mutant that drops a rule from V5 assembly while keeping the exported constant (wire-up, not just literal).
- The deletion ledger entry must cite reproducible commands/commits/logs; `npm run check:deletions` exit 0; an undeclared removal in the diff fails review.

### Task 1: Legacy landing recovery window through the assembled boot

**Files:**
- Create: `tests/control/fixtures/legacyLandingCase.ts`
- Create: `tests/control/legacyLandingRecovery.test.ts`
- Reference (read-only): `src/control/recovery.ts`, `src/control/schedulerBridge.ts` (`confirmLanding`), `src/panel/controlAssembly.ts` (`assembleControlRuntime`, `recover()`), `tests/control/recovery.test.ts:55-116` (the boots pattern), `tests/control/fixtures/crash-worker.mjs` (persisted intent shape), `tests/control/fixtures/store.ts` (`seedBudgetCase`), `tests/control/fixtures/archive.ts` (`git`).

**Interfaces:**
- Produces: `legacyLandingCase(opts?: { runs?: 1 | 2; preAcceptFirst?: boolean }): Promise<LegacyLandingCase>` where the case exposes `{ root, stateDir, target, intentId, intentBody (canonical string), runIds: string[], base, incoming: string[], tip, artifactRefs, store (closed after seeding), reopen(): ControlStore, boot(epoch: string): Promise<ControlRuntime>, dispose(): Promise<void> }`.
- The fixture seeds, in one process: a real Git target repo on branch `orca/w` with base commit; `openControlStore({stateDir})`; `seedBudgetCase`; for each run: `claimWork` + `startClaim` with `roundPeer` (protocol 3, loop work) + `collectControlled` via `ControlService` so the run has real terminal evidence and artifacts; then a real merge per run into `orca/w` via `git merge --no-ff` of the attempt sha fetched as `refs/orca/<runId>` (independent Git observation — NOT via `makeControlledExecution`); then inserts the `landing` outbox row with the exact old-writer shape `{repo,branch,base,incoming,runIds,artifacts}` (id `"landing-"+hashPayload({repo:plan.targetRepo,branch:plan.workBranch,incoming,runIds})` — for the fixture, `incoming` is the last run's attemptSha and `runIds` in order; `delivered=0`). For `runs:2`, both runs' attempt commits merge sequentially; `incoming` = second attemptSha; artifacts = both runs' archived artifact refs (use `archiveRun`). For `preAcceptFirst`, write run 1's acceptance outbox row + artifact exactly as `confirmLanding` does (`acceptance-<runId>` artifact `{runId,checksPassed:true,landing:"landed",commit:<merged sha>,intent:<id>}`, outbox `acceptance:<runId>` delivered=1) but leave the landing row pending. Close the store before returning; `boot()` calls `assembleControlRuntime` with `controlDisabled()+{enabled:true,stateDir,executionPort:"configured"}`, `repos:[]`, `env:{ORCA_CONTROL_DIR:stateDir,ORCA_CCLOOP_BIN:process.execPath,ORCA_AGENTS_TABLE:<"{}" file>}`, `wrapPort:()=>roundPeer(join(root,"peer"))` — same pattern as `recovery.test.ts` boots; the runtime's `recover()` is the production entry.
- Consumes: nothing from later tasks.

- [ ] **Step 1: Write the failing criteria** in `tests/control/legacyLandingRecovery.test.ts` (all against `boot(...)` + `runtime.recover()`, never calling `confirmLanding` directly):
  1. `"a held repo lock keeps the landing intent pending and writes no acceptance"` — acquire `acquireRepoLock(target)` before boot; freeze `{intentId, body, delivered, runIds, acceptanceCount:0, gitTip}`; boot+recover; assert row byte-identical, `delivered=0`, no `acceptance:*` rows, no new run ids, `blockedRunIds` contains both/one run ids; release lock; boot again; assert acceptance written with `commit === tip` observed independently, row `delivered=1`, body's `landed === tip`; boot a third time; assert everything byte-identical (replay).
  2. `"a Git parent chain that does not contain the intent's landing refuses without finalizing"` — after seeding, advance `orca/w` with an unrelated commit (wrong parent chain); boot+recover; assert row unchanged, no acceptance, blocked; then reset branch to the observed landing tip (`git update-ref`); boot; assert positive recovery as in 1.
  3. `"missing artifact bytes keep the intent pending even with correct Git evidence"` — delete one artifact's `data` file under `stateDir/artifacts/<id>/` (fixture exposes the path); boot+recover; assert row unchanged, no acceptance; restore bytes (fixture keeps a copy); boot; positive recovery.
  4. `"a two-run intent with the first acceptance already committed completes the second once"` — `legacyLandingCase({runs:2,preAcceptFirst:true})`; freeze run-1 acceptance artifact bytes + outbox body; boot+recover; assert run-2 acceptance exists with correct commit, run-1 bytes identical, landing `delivered=1`, `git rev-list --merges --count orca/w` unchanged from seed, usage booked once per run (compare `getGroup(...).used` before/after second boot), replay boot changes nothing.
  Each criterion asserts the run walk's legitimate settlement separately: after the first boot the legacy run may be `settled` with observed usage — assert `used.tokens` equals the peer's observed 1 per run and that no acceptance exists while blocked (settlement ≠ landing authorization).
- [ ] **Step 2: Run to verify the criteria execute and pass or fail honestly** — `TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin> ./node_modules/.bin/vitest run --maxWorkers=1 --reporter=dot tests/control/legacyLandingRecovery.test.ts > /private/tmp/orca-644-landing-red.log 2>&1`. These are characterization criteria on existing behavior: expected GREEN if recovery is correct; any RED is a real finding — stop and report it, do not "fix" production code in this task.
- [ ] **Step 3: Mutation proof in the clone** — in `/private/tmp/orca-644-local-clone.I7QGeS/orca` (after copying the new fixture+test files in), apply three separate mutations to `src/control/schedulerBridge.ts`/`recovery.ts`, each time running only the new test file and expecting the named criterion red: (a) drop the `acquireRepoLock` call in recovery's landing loop (lock criterion red); (b) in `confirmLanding`, accept any landed line without the parent check (Git-mismatch criterion red); (c) skip the `readArtifact` loop (artifact criterion red). Restore between mutations (`git checkout -- <file>` in the clone). Save each log to `docs/research/evidence/644-landing-mut-{lock,git,artifact}.log`.
- [ ] **Step 4: Run the focused recovery family** — `TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin> ./node_modules/.bin/vitest run --maxWorkers=1 --reporter=dot tests/control/legacyLandingRecovery.test.ts tests/control/recovery.test.ts tests/control/finalReview.test.ts > docs/research/evidence/644-landing-family.log 2>&1`; read back whole; all green.
- [ ] **Step 5: Changed-part gate** — `TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin> npm test -- --base <parent-of-task-commit> --maxWorkers=2 --reporter=dot > /private/tmp/orca-644-landing-gate.log 2>&1`; read back; exit 0.
- [ ] **Step 6: Commit** — `test(control): qualify the legacy landing window through the assembled boot (#644 #649)`.

### Task 2: Freeze the executable caller inventory

**Files:**
- Create: `docs/research/2026-12-06-legacy-round-caller-inventory.md` (commands + full outputs + commit observed)
- Create: `docs/research/evidence/644-caller-inventory.log`

**Interfaces:** none (documentation evidence).

- [ ] **Step 1: Run the inventory commands at the task's commit**, redirecting all output to the evidence log: `grep -rn "runPreparedRound\|RunOptions\|RoundExecution\|makeControlledExecution" src tests scripts skills package.json`; `grep -rn "\.run(\|\.runProfiled(" src/control/service.ts src/control/recovery.ts`; `grep -rn "scheduler/run" src tests scripts`; `grep -rn "new ControlService" src`; `node -e "const p=require('./package.json');console.log(JSON.stringify({bin:p.bin,exports:p.exports??null}))"`; registry/MCP sweep `grep -rn "runPreparedRound\|scheduler/run" src/commands src/entry`; dynamic-import sweep `grep -rn "import(.*scheduler/run" src tests`.
- [ ] **Step 2: Write the inventory doc** — per symbol: declaration site, every src reference classified (declaration / type-only / runtime call / comment), every test reference, and the verdict line: `runPreparedRound`, `RunOptions`, `RoundExecution`, `makeControlledExecution`, `ControlService.run`, `ControlService.runProfiled` have zero production callers outside each other; `recovery.ts` uses only collect/dispose/confirmLanding; `sandbox.runCli` intercepts `run` before `main`. State explicitly: deletion blocked on the immutable rollback artifact (awaitingHuman), not on callers.
- [ ] **Step 3: Commit** — `docs(research): freeze the legacy round caller inventory (#644 #660)`.

### Task 3: #660 pilot — merge the V5 split-prompt rule tests

**Files:**
- Modify: `tests/control/splitPromptRules130135.test.ts` (absorb #136's describe block, one shared `instruction` const, one V5 header check)
- Delete: `tests/control/splitPromptRule136.test.ts`
- Modify: `docs/superpowers/deletion-ledger.json` (one `still-supported` entry)
- Evidence already frozen: `docs/research/evidence/660-split-header-mutant-removed.log`, `660-split-header-mutant-survivor.log`, `660-split-136-mutant-removed.log`

**Interfaces:** none.

- [ ] **Step 1: Merge** — keep both describe blocks and all four rule assertions (#130, #135, #136 literal + containment) with their original comments and `Ruling:` lines verbatim; single module-level `instruction` IIFE (byte-identical in both sources); keep ONE header check (the survivor `requirementSplit.test.ts` already pins the header regex — the merged file keeps the `toBe` exact-string check from #130135 and drops #136's duplicate).
- [ ] **Step 2: Wire-up mutation after relocation** — in the clone, copy the merged file, delete the old file, apply the #136 production mutant (drop `NO_VERIFY_ONLY_RULE,` from V5 assembly, constant kept); run the merged file; expect the #136 containment assertion red (not the constant assertion). Save `docs/research/evidence/660-split-136-mutant-survivor.log`. Restore clone.
- [ ] **Step 3: Green run + timing** — `TMPDIR=/tmp ./node_modules/.bin/vitest run --maxWorkers=1 --reporter=json --outputFile=/private/tmp/orca-644-merge-candidate.json tests/control/splitPromptRules130135.test.ts > docs/research/evidence/660-merge-candidate.log 2>&1`; compare against the frozen baseline (`/private/tmp/orca-644-merge-baseline.json`: 5 tests, 2 files); report file count 2→1, net lines, per-file ms with the caveat that setup dominates.
- [ ] **Step 4: Ledger entry** — append to `docs/superpowers/deletion-ledger.json`: `{id:"660-split-v5-header", slice:"660", rule:"still-supported", removed:["tests/control/splitPromptRule136.test.ts"], survivor:["tests/control/splitPromptRules130135.test.ts","tests/control/requirementSplit.test.ts"], mutation:{file:"src/control/requirementSplit.ts", change:"SPLIT_PROMPT_HEAD string mutated (header) / NO_VERIFY_ONLY_RULE dropped from V5 assembly (rule 136)", removed_test_red:true, survivor_red:true}, evidence:{command:"git clone --local + vitest run (see logs)", commit:"<baseline commit 948ca338>", log:"docs/research/evidence/660-split-header-mutant-removed.log"}}`. Note: the checker requires `mutation.file` to exist and logs to exist; the entry's evidence log must be the committed one.
- [ ] **Step 5: Gates** — `npm run check:deletions` exit 0; `TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin> npm test -- --base <parent> --maxWorkers=2 --reporter=dot` exit 0 (read back whole).
- [ ] **Step 6: Commit** — `test(control): merge the V5 split-prompt rule criteria with mutation proof (#660)`.

### Task 4: Batch review, merge, handoff

- [ ] **Step 1: One independent review of the whole batch diff** (Tasks 1–3) against the spec's builder-check dispositions; fix Critical/Important before merge.
- [ ] **Step 2: `--ff-only` into local main**; re-run the changed-part gate on main with the exact pin; `npm run build` exit 0.
- [ ] **Step 3: Update `docs/handoff/handoff.md` §3.最新** (new rolling section, compress the previous one per Rule 13's three tests), write the checkpoint, and record awaitingHuman: the immutable previous-deployment artifact for the legacy-round deletion; ccloop/ccmem/syncskill untouched this round (their handoffs get a one-line Orca-section pointer only if needed).
- [ ] **Step 4: Push** (allow-push active): `git push origin main` for Orca only; verify with `/usr/bin/git ls-remote`.
