# Plan: a daily pass prunes sealed single-call prompts (#560, row half)

Subagent session of 2026-12-02 (Claude Opus 5.5). Design: `docs/superpowers/specs/2026-12-02-control-db-row-reclaim-design.md`
as revised by its "Revision 1" (the body is the revised text).

Success criterion (Rule 4): on the branch, `TMPDIR=/tmp npm test` exits 0 (typecheck included), and every mutation in the
table below is observed red in a `git clone --local` copy, with the worktree's `git diff` and `git diff --cached` 0 bytes.

## Tasks (TDD: each test seen red before the code)

1. **Pruned form and named reads** — `src/control/snapshot.ts`: `PRUNED_RECORD_SCHEMA`, `prunedOf(body, hash)`;
   `readCanonicalRecord` throws `recovery-blocked` `record-pruned:<hash>`; `writeCanonicalRecord`'s read-back mismatch
   on a pruned row throws the same. Tests: R3.
2. **Rule and pass** — new `src/control/recordPrune.ts`: `planRecordPrune(db, {now, olderThanMs, limit})` (read-only,
   used by both the dry run and the pass), guards S1–S5, artifact `names` via `readUniverse`/`keysIn`,
   `pruneRecordBatch(store, {now})` (one `store.transaction`, re-plans inside it), `recordPruneStep(store, now)` (setting,
   `meta` row `recordPrunePass`, 100 per step, 2,000 per pass, 24 h cadence, failure captured), `readRecordPrunePass(db)`,
   `recordKindTable(db)`. Tests: R1, R2, R7, R9–R12, R14.
3. **Setting** — `orchestration.ts` settings schema `recordPrune?: boolean`; `webProtocol.ts`
   `setOrchestrationSettingsPayloadSchema` optional `recordPrune`; `orchestrationCommands.ts` keeps/compares it;
   `commands/domains/settings.ts` flag `--record-prune on|off`; web mirror type if the settings view types it. Test: R13.
4. **Driver hook** — `ExecutionDriverDeps.recordPrune?: boolean`; one `recordPruneStep` call per round after the memory
   step, errors logged, never `progressed`; `controlAssembly.ts` sets it for the panel. Collector resolver returns null for
   `phase` `single-call`/`estimate` before reading the envelope. Tests: R4, R12 (restart = a new step call on the same
   store).
5. **Registry** — `RECORD_READ_SITES` in `recordPrune.ts`; `tests/control/recordPruneRegistry.test.ts` counts tokens in
   `src/**/*.ts`. Test: R5.
6. **CLI** — `orca gc --include-records` (dry run; no apply), `commands/domains/meta.ts` flag + help with the loss
   contract, `commands/local/gc.ts` output (prunable, skips by reason with bytes, by-kind table); `status --disk` last-pass
   line. Tests: R8, R15.
7. **Views** — R6 fixture: group show / brief / requirement export before and after a pass.
8. **Docs** — regenerate CLI docs (`npm run gen:cli-docs`) if flags changed; error-code docs if a code was added
   (`record-pruned` is a `recovery-blocked` detail, not a new code).

## Mutations (each run in a `git clone --local` copy, seen red)

| Criterion | Mutation |
|---|---|
| R1 | remove S2 / S3 (allow `settled-recoverable`) / S4 / S5 outbox / S5 usage — one at a time |
| R2 | drop `work.responseSchema` from `record` |
| R3 | strict reader returns pruned record |
| R4 | read envelope before kind check in the resolver |
| R5 | add a `readCanonicalRecord(` call |
| R7 | omit `names` |
| R8 | dry run calls the step |
| R9 | batch limit = pass limit |
| R10 | remove the pass cap |
| R11 | batch prunes the pre-planned list without re-planning in the transaction |
| R12 | keep the pass state in memory only (no `meta` write) |
| R13 | treat absent setting as off |
| R14 | rethrow from the step |
| R15 | drop the status line |
