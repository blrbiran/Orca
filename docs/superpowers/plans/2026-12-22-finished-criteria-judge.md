# Finished Criteria Judge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep an exhausted judge's outcome without creating an impossible action on its child group.

**Architecture:** Interpret the validated existing mark once by outcome; lifecycle completion is independent from verdict. Views reuse that rule and retain independent parent/run/recovery issues.

**Tech Stack:** TypeScript, Node SQLite, Zod, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-recovery-obligations-and-judge-outcomes-design.md` B and review disposition.

## Global constraints

No persisted history rewrite, new group status, usage behavior, parent decision or model calls. Keep actual completion (0/1 can be valid in a closed unfinished judge). Only change supported view semantics; gate with exact pin.

## Review focus

Old done + unfinished; justifiable verdict still counts; absence of a verdict does not remove the flag; active recovery with an exhausted child still shows; ordinary blocked group unaffected.

### Task 1: Close and explain a judge without a verdict

- [ ] Extend real exhausted world `tests/control/criteriaReview.test.ts`: use `markGroupsDone`, assert `cause: system-settled`, `summary.state === 'done'`, `summary.systemDebug.settled.state === 'unfinished'`, `summary.card.firstFailure` has no synthetic action, no child task-attention and original parent flag remains. Existing justified and ordinary blocked tests stand; add active/stop/recovery counterexamples. Run test against base and retain each failing observation.
- [ ] In `src/control/systemDebugMark.ts` classify validated criteria-review marks as verdict or no verdict; `groupDone` uses it for the reason, keeps existing guards and ladder behavior. In `src/panel/controlViews.ts` and `controlOverview.ts`, use the same disposition for rendering a closed judge and omitting synthetic actions on its exact judge work, without erasing active/run-level or independent blockers. Board renders existing settled outcome without a new wire field. Update command/help only where the user sees this outcome.
- [ ] Run `vitest run tests/control/criteriaReview.test.ts tests/control/groupDone.test.ts tests/panel/criteriaReviewLifecycle.test.ts tests/panel/controlOverview.test.ts`, adjacent Web tests, clone proof of each branch and affected gate. Obtain independent review and merge only qualified tree. No claim that the budget now yields a verdict.
