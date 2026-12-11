# Recovery Report Evidence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for this inline implementation; the coordinator arranges independent code review. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make all authoritative ccloop report reads use the evidence authority returned with that report.

**Architecture:** Reuse the existing collected reader, with a generic-port adapter only for ports without it. Migrate the bridge and cleanup callers before retiring ccloop's shared ref map so plain collect only observes state.

**Tech Stack:** TypeScript, Vitest, passive peer fixtures, temporary SQLite and Git test stores.

**Spec:** `docs/superpowers/specs/2026-12-11-recovery-report-evidence-design.md`

**Ownership:** #690, 2026-12-11, worktree `agent-aa5ae2f964a47548a`, base `77ef7717cd8d`.

## Global Constraints

- No S14 reimplementation, repin, new session opt-in, provider calls, or changes to privileges, peer protocol, or stop/settlement gates.
- Keep existing ordinary Step C and single-call session eligibility. No probe or session for these migrated recovery paths.
- Use worktree-local dependencies and own fixtures only. No push, merge, or full gate.

## Review Focus

- Missing or mismatched proof must skip reads, keep the workspace, and close the reader (Task 1).
- Reader close failure must neither turn success into failure nor hide a rejected read (Task 1).
- A repeated bridge ref must still be read twice, through the explicitly selected handoff port (Task 1).
- A legacy startup must still preserve a partial checkpoint until isolation is proved (Task 1).
- A worker report with a candidate but no proof is actionable; the second collect must see fresh high water and not archive or book its own report (Task 2).

### Task 1: Bind production callers without changing their effects

**Files:** `src/control/{executionPort,reportEvidence,executionDriver,schedulerBridge}.ts`; `tests/control/{failedCleanupNoReport,handoffTransaction,profiledService,recovery}.test.ts`.

**Interfaces:** Name the existing reader result `CollectedReportEvidence`; add `collectReportEvidence(port: ExecutionPort, input: StartEnvelope, afterSeq: number, allowScoped = false): Promise<CollectedReportEvidence>` and `closeReportEvidence(reader: CollectedReportEvidence, runId: string): Promise<void>` to `reportEvidence.ts`.

- [ ] In `failedCleanupNoReport.test.ts`, route a passive fixture through the bound API with a throwing legacy read. Assert unary mode, `.cleanedUp === true` only with archived proof, no proof reads on missing/invalid proofs, and workspace retention and recheck delay on read rejection/hash mismatch. Include close failures in the existing success and read-failure criteria, checking the log and primary outcome. Retain a generic fixture case.
- [ ] In `handoffTransaction.test.ts`, make the proven handoff's fixture bound-only; assert duplicate refs are read in order and the outbox is delivered only after settlement. Verify a rejecting bound reader does not fall back. In `profiledService.test.ts`, verify the handoff-selected bound reader is used, not the run's worker reader; in `recovery.test.ts`, exercise the existing driver-enabled legacy restart through a bound reader with unbound reads refused.
- [ ] Run those targeted Vitest files before the production edits; expect the new bound criteria to fail on the old plain collect/read route.
- [ ] Type the existing collected result. The helper selects the bound method whenever present, otherwise adapts generic collect/read, and the close helper catches/logs failures. Use these in `collectInto`, failed cleanup, and the bridge. Keep cleanup's collection outside the recheck catch; archive only after proof bytes are validated and persisted. Keep bridge evidence/usage/transcript/identity/terminal/outbox order and use `reportEvidenceRefs` without deduplication. Do not change stop or startup routing.
- [ ] Rerun the targeted files and verify all assertions, including the generic-port case.

### Task 2: Retire the ccloop map and verify observation-only collection

**Files:** `src/control/{ccloopPort,executionPort,executionDriver}.ts`; `tests/control/{ccloopPort,webCcloopSmoke,driverWorkerLostConfirm}.test.ts`.

- [ ] Migrate the ccloop unit/smoke positive reads to `collectWithEvidence(..., false)`. In the passive port fixture, assert that plain collect still reports refs but standalone read rejects `control-evidence-context-missing` without an RPC. Extend membership checks to an unlisted ID, mismatched hash, and caller/report mutation; preserve valid byte/hash checks.
- [ ] In `driverWorkerLostConfirm.test.ts`, distinguish the bound authoritative call from the plain confirming call. Count both, assert the confirmation uses the fresh high water, and use a status-only synthetic report carrying a benign distinct ref/event to prove it does not reach evidence storage or usage. Preserve the naturally ended and confirmed lost positive outcomes; exercise candidate-without-proof actionability. Assert driver step H collects unary in a passive stop fixture.
- [ ] Run the new port criterion before removing the map; expect standalone reads to resolve under the old code and the criterion to fail.
- [ ] Remove ccloop's shared context and registration switch. Keep its plain `collect` validation and report conversion, and make `readEvidence` a rejecting compatibility stub. Keep the existing immutable reader and unary response validation. Leave `settleLostWorker`'s confirm call on plain `collect` and document that it only observes.
- [ ] Rerun the targeted Vitest files. Where a new branch is not already shown red, verify its criterion with the branch removed only in a local clone. Run the affected `npm test` gate; report every deferred or skipped file. Use `git diff --check`; do not commit unless asked.

## Execution record — 2026-12-12

Tasks 1 and 2 implemented in `agent-aa5ae2f964a47548a` on `77ef7717cd8dbe9e92b9360ae5b3231cb31a11dd`. Independent code review approved the product/test diff with SHA-256 `7a6c15e0e7dfae6bf4ef1ca3392d834db3e5f7cebfea6530c2b848b15c55ed25`. The commit includes the reviewed bytes without code or test changes after the gates.

- **Affected gate:** `env -u ORCA_AGENTS_TABLE -u ORCA_CONTROL_VERIFY -u ORCA_TEST_ALLOW_LIVE_PANEL ORCA_CCLOOP_BIN=<built adjacent ccloop>/dist/cli.js npm test` exited 0 with typecheck, 114 files and 946 tests passed. `tests/control/ccloopProtocol.integration.test.ts` skipped 3 and `tests/control/driverSkillsReal.test.ts` skipped 1. The 30 deferred files are enumerated in `node_modules/.orca690.6CZaLf/affected-with-fixture.log` in this worktree. No full gate or live provider was run.
- **Independent clone:** The controller ran Vitest on the intact patch: seven files and 116 tests passed (`/private/tmp/ora690-r8rurl3x/intact.log`). Each named omission below failed its criterion in the disposable clone, which was restored; the assigned worktree patch remained unchanged. The clone logs are under `/private/tmp/ora690-r8rurl3x/` and do not embed the full command line.

| RED log | Behavior the criterion caught |
| --- | --- |
| `binding.log` | Bypassing the bound reader breaks failed cleanup and legacy startup collection. |
| `cleanup-close.log` | Failed cleanup must close its reader. |
| `bridge-close.log` | The bridge must close its reader. |
| `close-refusal.log` | A close exception cannot replace success, the read refusal, or the hash refusal. |
| `bridge-order.log` | Deduplication silently drops repeated handoff and stop-proof reads. |
| `observation.log` | Lost-worker confirmation must be a plain status read at the fresh high water. |
| `fallback.log` | A generic port without a bound reader still needs its standalone reader. |

**Existing issue outside #690:** `recoverControl` constructs a `ControlService` without a profile router. If that startup path reaches a run with an execution profile binding, `executionPortForRun` cannot resolve it and raises `control-protocol-unavailable`. This patch preserves startup routing and does not address that issue.

### Import boundary follow-up — 2026-12-12

`agent-aa5ae2f964a47548a`, starting at `fa1b8906f48e57d4ac47afe7f4d47d6aee7d566a`. `node scripts/check-imports.mjs` exited 1 on that commit: the type import from `reportEvidence.ts` into `executionPort.ts` made the ref enumerator part of the existing ccloop port cycle. Restoring the enumerator as an import-free leaf and moving the reader helpers unchanged to `reportEvidenceReader.ts` returned the check to exit 0: 173 cyclic edges, 3 existing boundary violations, and a web type graph of 91 against the unchanged cap of 91. The relocated helper's SHA-256 is `b0a0e8fb7a52a054d19251a8a09b7113daf917f5f9f623c78eda1f5e3be2f963`.

The controller approved the relocation and reproduced the import check and all seven RED witnesses in the disposable clone (`/private/tmp/ora690-r8rurl3x/final-{binding,cleanup-close,bridge-close,close-refusal,bridge-order,observation,fallback}.log`). Each mutation exited 1. Its automation expected assertion failures uniformly: five matched, while `final-binding.log` and `final-close-refusal.log` intentionally propagated fixture errors (`unexpected standalone read` and `test-close-failure`, respectively) at the cleanup call under test. Neither was a setup failure or a crash. The clone source and index were restored. The earlier paired recovery run on the exact ccloop build, before this helper-only move, passed both selected cases with 13 name-filter skips (`/private/tmp/ora690-r8rurl3x/690-recovery-paired.log`); it was not rerun after relocation.

On that same base plus the reviewed relocation, `vitest run --maxWorkers 3 tests/control/{ccloopPort,driverHandoff,driverWorkerLostConfirm,failedCleanupNoReport,handoffTransaction,profiledService,recovery,webCcloopSmoke}.test.ts` passed all 122 cases. The normal `npm test` gate with the fixture-only environment above exited 0 with typecheck, 101 files and 813 tests passed. It skipped 3 cases in `tests/control/ccloopProtocol.integration.test.ts` and 1 in `tests/control/driverSkillsReal.test.ts`; 43 files were deferred. The unfiltered logs are `dependency-fix-targeted.log` and `dependency-fix-gate.log` under `node_modules/.orca690.6CZaLf/` in this worktree.
