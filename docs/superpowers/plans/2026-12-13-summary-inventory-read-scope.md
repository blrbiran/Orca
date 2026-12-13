# Summary inventory reuse Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Avoid repeated scans of the same debug inventory within one proven read snapshot (#646).

**Architecture:** Scope inventory by the token of `readOnlySnapshot`. Both debug readers use one selection and grouping rule; per-parent evaluation stays live within the snapshot.

**Tech Stack:** TypeScript, node:sqlite, Vitest, private-socket A/B fixture.

**Spec:** `docs/superpowers/specs/2026-12-13-summary-inventory-read-scope-design.md` (review disposition controls).

## Global Constraints

Do not change V1 membership, `totalGroups`, blocker handling, error semantics or archives. Do not add a transaction to existing routes. Do not launch against the installed panel or shared user data. No ccloop pin change.

## Review Focus

- Same synchronous scope, different SQLite snapshots: fresh inventory each time.
- Noncanonical ID, duplicate task row and wrong parent: preserve only correctly owned rows in rowid order.
- Malformed debug marker is skipped; malformed archive on a selected judge still blocks that parent.
- Valid archive membership cannot stand in for a readable summary; an unreadable group's blocker still counts.
- No extra billing, configuration or release changes.

### Task 1: Inventory reuse and qualification

- [ ] Add `tests/panel/controlSummaryDebugInventory.test.ts` using the stored fixture and `installControlReadCounters`. In a real `readOnlySnapshot` summary over two or more eligible groups assert exactly one execution of each named `GLOB … ORDER BY rowid` query. Assert ordered parent-specific judge/ladder outputs and bound SQL on a second snapshot. Use a separate autocommit scope with a committed change between reads to require a fresh lookup. Add the invalid selected judge and unreadable archived-blocker witnesses.
- [ ] First run: `vitest run tests/panel/controlSummaryDebugInventory.test.ts --maxWorkers=1 --reporter=dot`; the count oracle must fail in the old reader without requiring new production code.
- [ ] Introduce `readSnapshotOf(store: object): object | undefined` and `withReadSnapshot<T>(store: object, read: () => T): T` in `src/control/readScope.ts`. `src/control/store.ts` wraps the callback of the existing `readOnlySnapshot` only, between `BEGIN` and `COMMIT`. In `src/control/systemDebug.ts` select by kind with the unchanged SQL, parse once, group by source group, and weakly key by snapshot token. Outside it keep live selection. Keep both evaluators and external APIs.
- [ ] Rerun the focused file; in a disposable local clone separately remove each kind's reuse to see its own count go red, restore and record both diff byte counts. Run the original work-health and reader tests and independent code review.
- [ ] Run baseline and candidate in separate private #646 benchmark clones, Node 22.23.4 and exact S14. Compare byte/refusal parity, SQL counts and median latency; retain raw logs and exits. If a fixture is missing or timing benefit is not established, report that and do not claim route-level speedup.
- [ ] Run `npm test -- --base <candidate-parent> --maxWorkers=1` with the exact S14 build and private test roots. Show diff, commit only the reviewed product/spec/tests; merge with `--ff-only` only if the candidate gate is green, then run the corresponding affected gate from the merged tree.
