# Plan: test dedup tool, P0 + P1

Spec: `docs/superpowers/specs/2026-12-09-test-dedup-tool-design.md` (revised after review). Issue #644, round seven,
session "2026-12-09 round seven". Branch `design/644-test-dedup` from `main` `f2799e2b`.

Every task ends with a command that exits 0/non-0 (Rule 4). Gate per Rule 18: `npm test` (affected), plus
`npm run build`, `node scripts/check-imports.mjs`, `npm run check:deletions`; outputs to files, read whole (Rule 14).

1. **Shared gate module (I7).** Move lock, `uptime` and `recordedDurations` from `scripts/test-affected.mjs` into
   `scripts/gateShared.mjs`; `test-affected.mjs` imports them; messages unchanged.
   Check: `npx vitest run tests/scripts/testAffected.test.ts tests/scripts/testAffectedTiers.test.ts`.
2. **Ledger extension (I10).** `mutation.mutants[]` ⇒ `evidence.logs` ≥ `k_min`, all exist; every mutant has a killer;
   `survivor` = union of killers. Check: `npx vitest run tests/scripts/deletionLedger.test.ts` (new cases red first
   against the unextended checker).
3. **devDependency** `@jridgewell/trace-mapping` (Q1). Check: `node -e 'require.resolve("@jridgewell/trace-mapping")'`.
4. **Pure core** `scripts/test-dedup/core.mjs`: flatten ranges, atoms, removal set, verdicts, kill qualification,
   assertion-guided sites, operators (TypeScript AST). Check: `npx vitest run tests/scripts/testDedup.test.ts`.
5. **Probe + reporter** `scripts/test-dedup/probe.ts`, `reporter.mjs` (load bucket, task-id keys, spawn wrapper,
   sources by hash). Check: fixture criterion (task 7) hook-order case.
6. **CLI** `scripts/test-dedup/cli.mjs` (`coverage`, `rank`, `evidence`, `replay`, `validate`), clone + lock + load wait;
   `npm run test:dedup`. Check: task 7.
7. **Fixture criterion** `tests/scripts/testDedupFixture.test.ts` over `tests/scripts/fixtures/test-dedup/*.fixture.ts`.
   Check: `npx vitest run tests/scripts/testDedupFixture.test.ts`.
8. **Named mutations (a)–(i)** in a `git clone --local` copy, each seen red; log
   `docs/research/evidence/test-dedup/criteria-mutations.log`. Check: the log has nine `RED` lines
   (`grep -c '^RED ' …` = 9).
9. **P0 measurements**: probe overhead, `callCount` true vs false, dynamic blind census of the ≥ 30 s files; #660
   calibration at `a9c55240^` (spec §9.5). Record in spec §10 with command, commit, `uptime`.
10. **P1**: `tests/scheduler` coverage → rank → evidence → validate. Deletion commit only if a `redundant` verdict
    holds every condition; then `check:deletions` and `replay`.
11. **Gate and merge**: gates above; `git merge --ff-only` into `main` in `/Users/biran/code/skills/orca/Orca` (on
    failure merge `main` into the branch, rerun the gates); `npm test` on `main`. No push.
