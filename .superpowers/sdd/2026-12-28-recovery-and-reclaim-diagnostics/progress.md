# SDD ledger — plan: docs/superpowers/plans/2026-12-28-recovery-and-reclaim-diagnostics.md

2026-12-28 · session 865087 · base `dd7ed4bc3`.
Pre-flight: no shared interfaces between the settlement and GC tasks; one final affected gate. Independent spec review disposition recorded in spec before planning. Baseline focused 5 files, 96 tests, exit 0; isolated worktree build exit 0; neither is post-change evidence.

2026-12-29 · Final review and focused evidence on candidate based on `dd7ed4bc3`.
- Task 1 RED: recovery API, CLI refusal, detail quote and Web had five root and one Web behavior failures on the pre-change code. Matching focus GREEN: 77 root and 66 Web; superseded by final focused run below.
- Task 2 RED: doctor used an unqualified date, detailed text omitted the observed hold, and the incomplete artifact observation fell through to a date. Fixed and verified with the final focused run.
- Final: fixed scoped CLI next, malformed floor evidence, recorded-registry unknown, shared-snapshot reason, legacy confirmation budget message — four root and one Web behavior reds on the first candidate. Also updated the old large-grant command expectation without changing its failure-evidence assertions.
- Final focused command: `vitest run tests/{commands/{doctorStorage,gcOrphans,refusalNext},control/{orphanAuto,orphanReclaim,artifactReclaim,singleCallDeadEnds,observedFloorSettlement,singleCallImportCycle,singleCallUsageSettle,requirementReviewFailureEvidence}}.test.ts` → 240 passes; Web three files (`observedFloorSettlement`, `requirementsChargeRetry`, `flowRunPage`) → 67 passes, both exits 0. Five mutation witnesses in a local clone disabled owner flag, floor selection, incomplete observation, operator hold output, and conditional date; each was red at the intended assertion, candidate bytes and index restoration checked. First affected gate canceled before modifying its checkout in response to final review, not a pass.
- Final: minor (deferred): a separate same-quote run-switch UI test; run identity keys the existing confirmation component, and its changed-quote invalidation is covered.
