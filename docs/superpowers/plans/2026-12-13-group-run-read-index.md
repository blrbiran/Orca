# Group run index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove repeated whole-run-table scans from an all-group snapshot without changing what a group can read.

**Architecture:** Add one ordinary SQLite index in the existing idempotent writable-open index list. No query or schema-version change, no alternate reader, and no index on mutable JSON. Old readers can ignore the index; normal writable open after a restore instates it if absent.

**Tech Stack:** SQLite, TypeScript, Vitest, Node 22.23.4, exact S14.

**Spec:** `docs/superpowers/specs/2026-12-13-group-status-boundary-design.md`, independently reviewed SQL qualification section. Separate candidate from the attention slice.

## Global Constraints

No real store, deployment, pin or journal/durability change. Preserve rowid tie order, inactive rows and their exact bytes, and malformed-body handling. Run frozen affected and actual merged-tree gates.

## Review Focus

Index visibility on writable vs read-only opens; bytes/order of active/inactive and malformed runs; exclusion of a different group; exact schema version and idempotence on writable reopen; compensation for existing state restored without a derived index.

### Task 1: Bound the actual group snapshot query

**Files:** `src/control/migrations.ts`, `tests/control/groupRunReadIndex.test.ts`.

**Interfaces:** `readGroupSnapshot(store, groupId)` and `openControlStore` unchanged. Only DDL addition `CREATE INDEX IF NOT EXISTS runs_by_group ON runs(group_id)` in `readPathIndexes`.

- [ ] Add the private lifecycle regression: seed two groups and rows in mixed lexical/insertion order. Assert the actual statement uses SEARCH and no temporary sort, rows `z-historical`, `a-active`, `m-corrupt` in rowid order, and the malformed row still decodes unsuccessful. Simulate absent derived index in a restored store, check inspect won't make it, normal open does, version and rows stable, second writable open retains the same indexed root page (not a proof of byte identity).
- [ ] Run `vitest run tests/control/groupRunReadIndex.test.ts --maxWorkers=1`. Expect the plan witness to get `SCAN runs` on old code, not a setup failure.
- [ ] Add the index and run the same file then the normal affected gate. In a separate clone remove the one SQL line and watch the same witness go red; restore clean tracked and staged diffs. Before any integration compare the candidate gate's actual tree and review the one-line DDL with its test.

## Qualification record

Orca session `83a5877c`, base f7e6a944, Node 22.23.4 and baseline product reader, private database and stock socket. `node --import tsx node_modules/.status-qualification/runs-index.mts 0 200 2000` with redirected HOME/config/data/TMPDIR in `/private/tmp/orca-status-index.aAppMX/` and exact S14. The initial `/tmp` spelling gave `unsafe-source-file`; the canonical replay exited 0. Harness and raw values are retained with the session. Off/on/on/off over the same database; 4 live groups, 0/200/2,000 archives with 3 synthetic inactive runs per archive, DELETE/FULL. Byte-identical health responses and identical run rowid order in every arm. At 200 archives the observed socket p50 ranges were 167.70–198.47 ms off, 77.16–79.63 ms on. At 2,000 archives they were 10,694.64–10,706.87 ms off, 704.88–715.81 ms on; the complete pass through `readGroupSnapshot` alone showed 9,189.34–9,506.52 ms off vs 40.15–41.01 ms on. New index occupied 30 additional used pages in that fixture. Three-autocommit insert/update/delete probe at the same durability did not show a stable write gain; no production latency/writes claim. The workload exaggerates the scan with 6,004 wide runs and some tests on the same machine overlapped the qualification; magnitude is illustrative, the indexed plan and absence of a full-table scan carry the decision. No direct hard-stop, older loaded binary or storage restore production exercise is implied.
