# Open Group Read Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose an opt-in open-only group summary without reading archived work/run snapshots or changing existing clients.

**Architecture:** The existing projection journal is the delta authority; current membership determines whether each changed id is a row, an unreadable row, or a removal. Share the summary reader and the overview-derived flags with V1. The first slice changes no schema and leaves the Web consumer on V1 until its history surfaces have a bounded replacement.

**Tech Stack:** TypeScript, SQLite, Express, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-architecture-consolidation-design.md` §3.2–3.3. Orca session `66b77ad6`, 2026-12-04. Independent review preceded this plan.

## Global Constraints

Preserve `/summary`, `/groups`, `/group-ids`, auth and socket tiers. No production data or schema change in this slice. Existing `archivedMarkOf` is the authority; a malformed mark or body is an unreadable group, not an archive. A full open membership scan is allowed in the first slice; it must not decode archived plans, work items, or runs. Do not claim history-independent full reads until the index and its compatible rollout are measured. Keep legacy fallbacks narrow.

## Review Focus

- A removal must not make a corrupt archive mark invisible. Keep the same unreadable reason as V1 for malformed archive marks.
- A complete refresh after a gap or future cursor contains only open rows and diagnostics, not history or tombstones.
- Reopen uses the existing command and returns a normal upsert without duplicating the row; close and archive use the same removal transport.
- An unchanged cursor still carries the current `dispatchBlocked` flag. The route cannot use the absence of changed ids as evidence about globals.
- Shared summary/overview enrichment must never independently walk archived snapshots for the opt-in route.

### Task 1: Opt-in backend read

**Files:** `src/panel/controlViews.ts`, `src/panel/controlOverview.ts`, `src/panel/controlApi.ts`, `tests/panel/openGroupRead.test.ts`.

**Interface:** `GET /api/control/open-groups[?sinceChangeSeq=N]` via `registerControlReadRoutes`. Return the V1 summary fields with `schema: "orca-control-open-groups-v1"` and `removedGroupIds: string[]`. Use the V1 cursor parser. Complete/reset means replacement, `removedGroupIds: []`. Delta means upsert `groups`, upsert diagnostics in `unreadable`, and remove the ids in `removedGroupIds`. These lists are disjoint. Disappearance or move out of scope uses the same removal signal. Leave V1 unchanged.

- [ ] Add fixture tests that call the real route: open + archived + closed + malformed marks; archive/restore and close/restore through production lifecycle commands; current/future/expired cursors; same V1 responses before and after the opt-in request. Run the file and see 404 before implementation. Mutations target lost removals, dropped diagnostics, and disconnected overview filtering.
- [ ] Reuse summary materialization for selected ids and reuse `readProjectionChanges` for delta selection. For an existing valid group that becomes terminal, never load its archived plan just to emit a removal. Evaluate archive membership with the existing strict validator; if a body or mark cannot be interpreted, keep it as a diagnostic. Supply the selected ids to the existing overview pass instead of fetching all groups again.
- [ ] Pin expensive-read work with `installControlReadCounters` over the open-full route with many archives. Check response flags and V1 parity. Run `vitest run tests/panel/openGroupRead.test.ts tests/panel/controlReadApi.test.ts tests/panel/summaryOverviewSharedRead.test.ts` plus exact-pin affected gate, dependency gate and build. Run fault variants only in local clones.

### Task 2: History-preserving consumer cutover prerequisite

**Files to inspect:** `web/src/App.tsx`, `web/src/controlState.ts`, `web/src/GroupList.tsx`, `web/src/BoardView.tsx`, `web/src/RequirementsPanel.tsx`, `src/panel/controlApi.ts`, `src/control/store.ts`.

- [ ] Before writing client code, specify the bounded history page and index rollout with immutable keyset order and project scope. Preserve the three existing history surfaces and uncertain-command lookup, and recheck old binaries can open and write after the index is present. A compatible index-only rollout must neither change archive semantics nor require restoring a backup that loses new writes.
- [ ] Verify epoch/view/cursor identity, archive removal, reopen, stale request ordering, old-server fallback only on route-not-found, archive/closed counts and diagnostics. Match authenticated real HTTP/socket responses before switching the Web default.
- [ ] For #648, reuse open membership and the same needs-you/confirm reasons for compact health, but keep archived groups and existing text/filtered/all-field JSON for `group list`. Write its endpoint and compatibility tests in its own plan; do not make CLI list inherit Web open scope.
