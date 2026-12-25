# A run's memories are ccmem's answer to its goal

Orca session `c0a392e9`, 2026-12-25, base `2eaba65cd`. The design, evidence, version table and invariants are in ccmem's
`docs/superpowers/specs/2026-12-25-run-memory-one-ranking-design.md`; this file holds only what is Orca's.

It completes the original R1 of `2026-12-19-run-bundle-task-knowledge-design.md` (one path, always asked with the goal). Rev2 of
that spec had left the selector for later.

- **O1.** `produceMemoryBundle` always sends `contract.objective.goal` on stdin. `ORCA_CCMEM_TASK_RECALL` is gone; a set
  variable is ignored.
- **O2.** One parser, `parseCcmemRunExport`, for `orca-run-memory-v2`. Another version is
  `ccmem-failed:ccmem-run-export-unsupported`. A malformed answer, a global row or a foreign row is
  `ccmem-failed:ccmem-run-export-invalid`. Any other failure is the exit status, the errno or `timeout`. No
  error text comes from the child, because it could repeat the goal.
- **O3.** `memoryBundleOf({ total, rows }, budget)` keeps ccmem's order and skips a row that does not fit the budget. No pin, trust,
  scope or tag rule is left in Orca.
- **O4.** `no-project-memory` when `total` is 0; `none-selected` when the project has rows and none was chosen.
- **O5.** The envelope, `drive.memory`, the run view and the `ccloop-memory-v1` wire do not change; ccloop is not touched.
- **O6.** `evalWorker.ts`, `build-orca-memory-evaluator.mjs` and their test go with the comparison they served.
- **O7.** `orca-correction upsert` makes ccmem embed a new correction at once (ccmem spec D4b), so the next run can be given it.

## Correction 1 (2026-12-25, session `c0a392e9`): two paid blind comparisons missed their pass lines

Ranking by the goal gives an Orca run better memories than the old window did, but gives runs of ccmem and syncskill almost
nothing: 13 of their 18 goals got no row. A candidate in ccmem that adds the project's standing rows is better than what is
deployed and still missed its line, so it is not merged (`work/2026-12-25-run-memory-window` in ccmem). The numbers and the choice
that waits for the owner are in ccmem's `2026-12-25-run-memory-one-ranking-design.md`, Correction 1. Nothing in O1 to O7
changes with either choice: Orca sends the goal and takes ccmem's answer.
