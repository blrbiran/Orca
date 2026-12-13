# Debug inventory read boundary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A group summary that reads a group's escalation ladder and criteria-review judges decodes only that group's debug rows, not every `sysdebug-*` body in the store.

**Architecture:** Add one non-partial expression index over `json_extract(body,'$.systemDebug.source.groupId')` at writable open, and change `debugCandidatesOf` to select by that parent expression, keeping the existing parse/validate/mark checks behind it. Drop the per-snapshot full inventory for this path; keep a request-scoped memo so `escalationsOf` + `criteriaReviewsOf` for one group issue one statement.

**Tech Stack:** TypeScript, node:sqlite, Vitest, Node 22.23.4.

**Spec:** `docs/superpowers/specs/2026-12-14-debug-inventory-read-boundary-design.md`.

## Global Constraints

Base `docs(handoff): record merged work-health slices and measured read limits`. Do not change `systemDebugGroups`, V1 `/summary` fields, `totalGroups`, recovery refusal, or the group-history snapshot path. `readSystemDebugMark` error codes unchanged. Every new branch gets a named mutation shown red. Gate is affected `npm test` under Node 22.23.4 with exact S14; typecheck and import gate 0.

## Review Focus

Invalid-JSON bodies, bodies with no `systemDebug`, wrong-kind marks, `taskId:null` marks and duplicate task rows must produce the same arrays as today. A malformed matching mark still throws where it throws today; an unrelated malformed mark is still skipped silently. The plan must show the query plan uses the new index and that N unrelated debug groups cost 0 decoded debug bodies for a request that selects one group.

---

### Task 1: Index the debug parent and read by it

**Files:** `src/control/migrations.ts` (readPathIndexes), `src/control/systemDebug.ts` (readDebugCandidates/debugCandidatesOf), `tests/control/systemDebug.test.ts`, `tests/panel/controlSummaryDebugInventory.test.ts`.

**Interfaces:** `debugCandidatesOf(store, kind, groupId)` keeps its signature and yields `DebugCandidate` in rowid order, but its SQL selects `WHERE (CASE WHEN json_valid(body) THEN json_extract(body,'$.systemDebug.source.groupId') END) = ?`. `escalationsOf` / `criteriaReviewsOf` unchanged in signature.

- [ ] Add `CREATE INDEX IF NOT EXISTS groups_debug_parent ON groups(CASE WHEN json_valid(body) THEN json_extract(body,'$.systemDebug.source.groupId') END)` to `readPathIndexes`.
- [ ] Replace the full-inventory read with the parent-selector statement; keep the same parse, `readSystemDebugMark`, `mark.source.kind !== kind` and `taskId === null` skip conditions. Keep rowid order.
- [ ] Add a request-scoped memo keyed `(kind, groupId)` so two calls in one read scope issue one statement; outside a scope, compute each call (the existing snapshot-scope test asserts this).
- [ ] Test: `EXPLAIN QUERY PLAN` of the parent statement contains `SEARCH groups USING INDEX groups_debug_parent` for both kinds.
- [ ] Test: on a fixture with unrelated, wrong-kind, malformed-JSON, malformed-mark, no-task, duplicate-task and archived rows, `escalationsOf`/`criteriaReviewsOf` equal the pre-change arrays (use the existing `controlSummaryDebugInventory` golden).
- [ ] Test: with N unrelated archived debug groups, one selected-group summary decodes 0 bodies whose parent is not selected (`installControlReadCounters` groupParses on `groups:sysdebug-*`), and the selected group's own rows are still decoded.
- [ ] Mutation: drop the `WHERE` (back to full read) → the boundary test decodes unrelated bodies and goes red; change the selector expression to omit `json_valid` guard → malformed-JSON fixture throws (or the index plan test fails) and is red.
- [ ] Run affected `npm test`; typecheck 0; import gate 0. Commit `perf(control): read a group's debug inventory by its parent (#646)`.

### Task 2: Merge and re-gate

- [ ] Fast-forward into `main` after verifying ancestry; run the affected gate again against the actual merged tree.
- [ ] If the health bench is available (`node_modules/.health-bench/debug-slope.mts`), record the `unrelated-archive-debug` arm showing `debugBodyParses` falling to the selected-group count only; note it is a fixture observation.

## Reviewed replacement (controlling; supersedes Tasks 1–2 above)

- [ ] RED: use the actual private socket `open-groups` path for a selected row and unrelated canonical debug rows with distinct bytes. Capture returned rows and positive and negative parses. Add semantic goldens including duplicate keys at each level, escaped names, over-depth and trailing NUL, plus absent-index readers. Keep the existing per-kind prefix and invalid archive behavior.
- [ ] Add `debugParentSql.ts` beside the owning module for shared fixed-prefix/parent-expression SQL. Put a two-kind partial index in `readPathIndexes`. Query by equality and NULL with `UNION ALL … ORDER BY rowid` using literal prefixes and `INDEXED BY`; retain the old prefix reader if the index is absent or not exactly the shipped definition. Share the same JS row decoder and check the JS parent again. Never cache rows across snapshots. If the compatibility branch needs whole inventory reuse keep it confined to a SQLite snapshot, not an ordinary read scope.
- [ ] Replace the previously approved plan checks with two SEARCHes on populated, skewed, analyzed SQLite data. Use clone mutations to prove plan selection, body-boundary, parity and fallback witnesses. Measure indexed mode and old read side by side with ordinary archives, unrelated debug archives, escaped/ambiguous archives and selected-group runs; also measure same-durability writes. Record that cost still scales with NULL candidates. Qualify Node 22 and Node 24, and an older writer reopening the new store.
- [ ] Run exact-S14 affected gates and import gate. If any parity check, fallback cost or writer compatibility is unresolved, preserve candidate and do not fast-forward. Never use changed diagnostics or V2 to mask a discrepancy.
