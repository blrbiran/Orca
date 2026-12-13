# Work health narrow-read qualification implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify the V1 read boundary through the socket and eliminate one discarded history enumeration.

**Architecture:** Keep the production health fold and the existing summary/recovery validators. Exercise their boundaries with the production socket handlers in a synthetic store, and independently count ID enumeration in the summary implementation.

**Tech Stack:** Node 22.23.4, SQLite, TypeScript, Vitest, exact S14 ccloop.

**Spec:** `docs/superpowers/specs/2026-12-13-work-health-narrow-read-qualification-design.md`, including the independent review disposition.

## Global constraints

Keep V1 response fields, diagnostics, health severity, read isolation, recovery authority, and existing product readers. Use no live panel, migration or fake green. Work and tests run in an isolated repository copy. Run mutation witnesses in a separate local clone and verify both Git diffs are empty after restoring.

## Review focus

- Terminal membership can survive an invalid plan or secondary dependency. Its blocker must remain visible when V1 cannot read the group.
- A stricter overview ownership check can reject a group whose summary is usable. Health then uses `groupProblem`.
- A malformed unrelated presentation record can refuse a whole read. Recovery must not run after a fatal summary failure.
- The indexed path may silently fall back. Positively observe actual index and live paths in the witness.
- A delta with a valid cursor must retain its Flow filter; a reset must still enumerate all groups once.

### Task 1: Pin the compatibility boundary

**Files:** `tests/panel/controlWorkHealth.test.ts`, using the current socket setup and the fixture patterns in `tests/panel/controlSummaryDebugInventory.test.ts` and `tests/panel/membershipWriterQualification.test.ts`.

- [ ] Seed a limited open group plus two independently readable archives with group blockers. Record `totalGroups=3`, `openGroups=1`, `blockers=0`. Remove only the unique plan from the first archive and assert `2/1/1` plus its group-local refusal. Restore the plan and make the other archive's proposal noncanonical with leading whitespace. Assert `2/1/1`, `proposal-noncanonical`, and continued readability of the unaffected archive. Compare compact and the legacy fallback with fixed time and static state between reads. Witness the mode in SQL before counting an indexed result.
- [ ] Keep the persisted work-item key and mutate only its ownership in a review group with a recorded unfunded requirement-review problem. Assert the overview issue, no matching `unreadable` in summary, absence of `needsYou` and health `needsYou=1` through problem fallback. If using a different existing review fixture, record its literal problem code.
- [ ] Add an archived pending-decision body that is malformed while group membership/plan still hold. Assert identical fatal summary and compact response, and no recovery-only query after the refusal. Keep the existing tests for validated recovery refusal and the zero blocker fallback.
- [ ] Run `./node_modules/.bin/vitest run tests/panel/controlWorkHealth.test.ts tests/panel/controlSummaryDebugInventory.test.ts --maxWorkers=2`. These are characterization cases. In a separate clone, witness each proposed shortcut by applying it in isolation (discarding an archive blocker by membership, suppressing problem fallback, skipping the failure-producing reader). Restore and compare both diffs in bytes.

### Task 2: Remove the duplicate full membership enumeration

**Files:** `src/panel/controlViews.ts`, `tests/panel/controlViewOrder.test.ts` or `tests/panel/controlWorkHealth.test.ts` where the observable SQL trace can be reused.

- [ ] Add an actual query-count witness to full and force-complete requests, with at least one eligible group. Each executes the all-group IDs query once. Include a covered delta whose selection excludes a Flow group and a non-full call whose stale cursor resets to the full universe. Reject extra scans independently of data equality. Run it on the old tree and observe the full/forced count fail.
- [ ] In `readControlSummaryScoped`, represent full/forced selection as one `allGroupIds(store)` call. A non-null cursor goes through `readProjectionChanges`; only a reset uses `allGroupIds`, otherwise continue using `withoutFlowGroups`. Preserve `changeSeq` and `resetRequired`.
- [ ] Run the focused tests, same final cases in both modes, and the ordinary exact-S14 affected gate `npm test -- --base <preceding revision> --maxWorkers=2 --force --cache=false --fsModuleCache=false`. Retain complete logs and repeat the affected gate on the merged product tree. Track the saved ID scan by statement and returned rows. Whole-route performance claims require a paired private-socket measurement; leave the deployed path and format alone.
