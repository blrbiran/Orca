# Plan: control DB retention remainder (#560, #591 criterion 3)

Spec: `docs/superpowers/specs/2026-12-02-control-db-retention-remainder-design.md`, Revision 1 (R1.x below).
Author: Claude Opus 5.5 (subagent of Orca session `b1bc857e`), 2026-12-02, branch `feat/db-retention-remainder` from `de3490c8`.
Gate: `npm test` (Rule 18). Mutations only in `git clone --local` copies under `/private/tmp/claude-mut-560r`; each seen red.

| Task | Change | Test (file) | Mutation seen red |
|---|---|---|---|
| 1 | `retention` on every `ARTIFACT_HOLDER_TABLES` entry (R1.6, R1.7) | T12: every `DELETE FROM <t>` in `src` has a non-`kept` class (`tests/control/artifactReclaim.test.ts`) | class `group_edges` as `kept` |
| 2 | New stores born `auto_vacuum=INCREMENTAL` (R1.5.1) | T7 (`tests/control/autoVacuum.test.ts`) | drop the pragma |
| 3 | Convert a `none` store after a migration's COMMIT, outside any transaction, non-fatal (R1.5.2-3) | T8, T9, T10 (`tests/control/autoVacuum.test.ts`) | convert inside the transaction / no `try` / convert at every open |
| 4 | Record-prune batch runs `PRAGMA incremental_vacuum` (R1.5.4) | T11 (`tests/control/autoVacuum.test.ts`) | remove the call |
| 5 | Database readout: `gc --include-records` tables (rows, bytes, class) and page facts; `status --disk` page facts, mode, suite baselines (R1.11 T1-T4) | T1-T4 (`tests/control/databaseReadout.test.ts`) | omit suite baselines; `page_count` as free; writable + `ANALYZE`; bytes default 0 |
