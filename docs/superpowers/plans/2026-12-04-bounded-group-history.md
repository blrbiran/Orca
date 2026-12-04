# Bounded Group History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve bounded, opt-in history pages without changing a current consumer.

**Architecture:** The existing shared read registrar owns auth and snapshot lifetime. The history reader uses raw SQLite primary-key ranges for its budget, the existing terminal mark validator for membership and existing group summary for visible facts.

**Tech Stack:** Node SQLite, Express, TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-bounded-group-history-design.md`, first slice only. Orca session `8f752ce6`, 2026-12-04.

## Global Constraints

Only `GET /api/control/group-history` is new. Preserve V1, Web, CLI, DB schema and socket permission tiers. Limit 1–100, default 40. Inspect at most 128 original rows plus one lookahead, put the SQL limit before the flow predicate. Duck-typing a repository string from damaged JSON cannot classify a visible group. Never use production stores in tests.

## Review Focus

- A full range of live/flow rows yields an empty page with a usable next cursor; raw damaged keys never wedge progression.
- Scope mismatch is a 400; an issued cursor from a changed epoch/journal sequence resets without emitting data.
- A corrupt terminal group stays visible as a diagnostic, tri-state for requirements. Invalid mark and invalid JSON still reach the existing diagnostics.
- Closed and archived are separate, including a conversion made by a real command; existing V1 bytes do not change with the new reader.
- Both actual transports use their current auth. No opt-in side effects.

### Task 1: Ship the read-only endpoint

**Files:** new `src/panel/controlHistory.ts`, `src/panel/controlApi.ts`, `tests/panel/groupHistoryRead.test.ts`.

**Interfaces:** `parseHistoryQuery(query: Record<string, unknown>): HistoryQuery` throws `ControlError` with `query-invalid` for invalid request values. `readGroupHistory(store: ControlStore, epoch: string, query: HistoryQuery): GroupHistoryV1` runs inside the owner's snapshot. DTO: `schema: "orca-control-group-history-v1"`, `epoch`, `changeSeq`, `resetRequired`, `groups: GroupSummaryV1[]`, `unreadable: Array<{groupId: string; reason: string; requirement: boolean | null}>`, `nextCursor: string | null`.

- [ ] Add authenticated real HTTP tests for strict query, mixed marks and canonical repo/surface filters including corruption. For sparse paging use 128 raw live/flow rows ending with a malformed stored key, then a valid terminal group at the next key. The empty first response must have a next cursor; the second must contain the valid group alone. Cap returned groups plus diagnostics at `limit`; pre-issue an actual cursor, then change the sequence with the production close/archive handler and expect `{ resetRequired: true, groups: [], unreadable: [], nextCursor: null }`. Check V1 summary before/after a history read. Add one Unix socket case checking successful history versus invalid client header.
- [ ] Run `TMPDIR=/tmp ./node_modules/.bin/vitest run --maxWorkers=1 tests/panel/groupHistoryRead.test.ts` and observe the new route fails by 404 before implementation; build Web first for the socket fixture.
- [ ] Implement canonical base64url JSON cursor with a strict tuple matching the query except limit; bound token bytes and look up the raw BINARY anchor using rowid plus key digest (a reused rowid resets). Query fixed `LIMIT 129` on raw `groups.id` range before classification, preserve V1 `flowRoleSql` semantics by projecting its boolean `IS NOT NULL` result from the bounded subquery. Use `terminalKindOf` on parsed body; enrich only a valid requested kind, using `readGroupSummary` and existing stored requirement hint. Bind values rather than joining user data into SQL. Register route through `registerControlReadRoutes` and `readOnlySnapshot`.
- [ ] Re-run the focused file and adjacent open/read/socket suites; in a `git clone --local`, remove the anchored bound or scope and show named tests fail. Run exact-pin affected gate, `node scripts/check-imports.mjs`, build, and final branch review. Commit only the verified slice.

**Later plans:** Web membership, counters and history continuity; derived membership index; CLI projection. This plan cannot authorize Web cutover.
