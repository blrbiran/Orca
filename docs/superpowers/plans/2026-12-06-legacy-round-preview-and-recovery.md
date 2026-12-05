# Legacy Round Preview and Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Separate retained preview and old-run recovery from the unused execution entry before retiring any execution code or criteria.

**Architecture:** Both the CLI preview and the legacy round still use exactly one plan preparation implementation. The existing legacy recovery path remains the authority for old run IDs and old undelivered landing intents. Move live reads first, then qualify the recovery conditions that the current tests reach through the legacy adapter.

**Tech Stack:** TypeScript, Node, SQLite, Git, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-four-repository-master-design.md` §§7, 9, 14. Orca session `5668e95c`, 2026-12-06. Independent caller audit against `fix(panel): retire and drain the runtime pump on close (#644 #649)`.

## Global Constraints

Keep CLI preview output, rejection precedence, exact ccloop pin, Git locking, and old run identities. No live run format, migration, deployment or external provider changes. Preserve historical comments verbatim, with an appended correction if needed. Mutations only in a local clone. Candidate and main each use the changed-part gate under Rule 18.

## Review Focus

- Missing or unreadable contract and invalid JSON still refuse through the real preview command before any Git write.
- Loop plan refusal and required-check warnings still use the same preflight and report paths, with the checked-out base captured once.
- Old landing intent cannot finalize without the repo lock and matching evidence, and recovery never performs another merge.
- Partial usage or missing archive after acceptance cannot erase an existing grant, launch a new run or report successful settlement.
- A green test suite after removing the old round does not show that retained behaviors kept their witnesses.

### Task 1: Extract the real CLI preview dependency

**Files:** Create `src/scheduler/roundPreview.ts`. Modify `src/scheduler/run.ts` and `src/commands/local/devTools.ts`. Extend the preview cases in `tests/scheduler/scenarios/inputRejections.test.ts`; use the existing sandbox fixture.

**Interfaces:** Move `Round`, `loadRound(planPath: string): Promise<{ round: Round } | { rejections: PlanRejection[] }>`, and `renderRound(round: Round, preflightReport: PreflightReport, verbose: boolean): string` intact with their I/O helpers. Existing test-only round consumers may keep imports through a temporary re-export from `run.ts`, removed with the retired engine. `devTools.runPlan` imports the live module and still calls `preflight`.

- [ ] Exercise missing contract and invalid JSON through `plan preview`, each with exit 1, `unreadable-contract`, and unchanged refs and porcelain. Compare the unaffected baseline first. Existing correct behavior can start green. In a clone, remove the corresponding rejection mapping and see the same wire-level criterion fail before accepting the transfer.
- [ ] Move the existing preparation/rendering implementation and only its imports. Test that the real preview still uses the extracted implementation, that the extracted module has no runtime dependency on the execution engine, and that its preflight output and exit code stay the same.
- [ ] Run `TMPDIR=/tmp ./node_modules/.bin/vitest run --maxWorkers=1 tests/scheduler/scenarios/inputRejections.test.ts tests/scheduler/scenarios/planPrintsBase.test.ts tests/scheduler/scenarios/planWiresPreflight.test.ts tests/scheduler/scenarios/emptyRequiredChecksWarning.test.ts tests/scheduler/scenarios/S17.test.ts tests/scheduler/loopPlanCli.test.ts tests/scripts/checkImports.test.ts`. Compare trace/output with the baseline, check import cycles, then `npm test -- --base <candidate parent>` with the precise ccloop build. Commit and pass an independent review before integration.

### Task 2: Qualify old recovery without borrowing the retired entry

**Files:** `tests/control/recovery.test.ts`, `tests/control/fixtures/crash-worker.mjs`, `tests/control/finalReview.test.ts` and their existing helper modules. Production reads are `src/control/recovery.ts`, `src/control/schedulerBridge.ts` and `src/scheduler/repoLock.ts`.

- [ ] Freeze an old undelivered `landing` outbox row and its canonical bytes before exercising actual panel boot. With the target-repo lock held, observe the existing blocker. Release it, start a new owner and verify it finalizes once with verified bytes and no Git merge, then replay. Missing/mismatched artifact or ref evidence retains the record and grant. Retain the old `after-accept` and Web `B-after-accept` tests as two separate arms.
- [ ] Move the crash-child and final-acceptance fixtures off `makeControlledExecution(...).land` before retiring that adapter. Preserve all six real SIGKILL boundaries, #393 usage cursor, unknown acceptance, late acceptance and D3 replay. Put failed and matching cases on the retained boot/recovery path with independent red controls. Qualify valid proof with incomplete archive and non-authoritative source separately. Verify no new run ID, launch, charge or release occurs when evidence is insufficient.
- [ ] Run the exact-pin recovery/crash/lock targets and changed-part gate, then get independent review. If a retained boundary lacks an equivalent witness, keep its code and record the specific missing evidence.

Only after these tasks, inventory the callers again and create a separate removal patch for `runPreparedRound`, `RoundExecution`, `RunOptions`, `ControlService.run/runProfiled`, `makeControlledExecution`, and retired-only criteria. `collectControlled`, `disposeControlled`, `confirmLanding`, `settleControlledHandoff`, local preview, Git locks and direct production reconciliation retain their own callers. Record per-removal evidence under #660 and keep task/recovery and group operation convergence separate.
