# Dependency-aware orphan reclaim implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reclaim eligible orphan groups automatically without leaving a dependency component permanently split across batches.

**Architecture:** Existing holder readers expose directed facts to a pure batch selector. Manual authorization and the guarded effects pipeline remain shared; the selector does not grant extra authority. Record actual daily deletion counts in the row transaction.

**Tech Stack:** TypeScript, SQLite, Node, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-28-orphan-reclaim-batches-design.md`

## Global constraints

- Preserve TTL, daily cadence, three observations, hard daily limit 200, normal batch target 10, explicit preview/token behavior and existing holds. No schema, ccloop pin, published protocol, or config schema change.
- A failed or interrupted partial effect is never counted as a group deletion. No production-store writes or paid use for verification.
- All observations use bounded isolated fixtures. Verification logs contain real exit status and are read in full. Do not publish intermediate slices independently.

## Review focus

- Shared rows and reciprocal references are indivisible, unlike one-way edges (Task 1).
- An outbox root can become unknown, although the group that owned it is gone (Task 2).
- File refusal and failed artifact removal can leave a still-live reader (Task 3).
- An old run's sole age evidence can disappear before restart (Task 3).
- Re-entry after row commit must not reset daily capacity; insufficient remaining room must not stop unrelated work (Tasks 1 and 3).

### Task 1: Relational closure and automatic units

**Files:** `src/control/orphanBatch.ts` (pure scheduling), `src/control/orphanReclaim.ts` (facts), `src/control/orphanAuto.ts` (call site), `tests/control/orphanAuto.test.ts`.

**Interfaces:** `OrphanPlan` optionally carries `facts` with directed row dependencies and per-group export weights. `selectOrphanBatch(groups, facts, room)` returns selected groups and deferred/oversized units. A group or an artifact node may have directed successors, but only group nodes count toward size. The selector iterates stable ready components independently of application; a retained owner keeps its successors.

- [ ] Add production automatic-pass fixtures: 11 joined groups, one export for 11 groups/10 shared rows, FK check empty; 12-group reverse-sorted directed chain emits the parent before its target and all groups are eventually removed; one 201-group indivisible unit does not stop a singleton. Keep ten-independent-plus-one pacing coverage.
- [ ] Run `node_modules/.bin/vitest run tests/control/orphanAuto.test.ts`, see the shared-chain and ordered-chain assertions fail on the original implementation, not on fixture setup.
- [ ] Return the existing row scanner's directed facts after holds; compute SCCs without recursion and without converting one-way edges into two-way dependencies. Only ready components from the pre-batch state are packed. Defer a unit too large for today's remaining room, hold a unit bigger than the daily capacity, and allow one over-ten component to occupy an otherwise empty batch. Do not perform a new scan per node or edge.
- [ ] Re-run `tests/control/orphanAuto.test.ts` and `tests/control/orphanReclaim.test.ts`.

### Task 2: Artifact facts and bounded preparation

**Files:** `src/control/artifactReclaim.ts` (actual holder and content facts), `src/control/orphanGc.ts` (observed scope, shared planner, cost), `src/control/orphanBatch.ts`, `src/control/orphanAuto.ts`, `tests/control/orphanAuto.test.ts`.

- [ ] Add production automatic-pass fixtures for a target whose ID sorts before the artifact owner, a transitive artifact cycle, a retained external artifact and two otherwise independent groups with outbox and direct run roots to the same artifact. Show the old selection fails to make progress on the artifact-only cycle when it straddles the target and does not orphan retained evidence.
- [ ] Collect content keys through the existing artifact index/traversal, extended to include the planner's candidate keys. Keep artifact vertices; propagate holder holds along the same edges, incorporating all roots. Offer a reverse edge for a removable outbox-owned root when its surviving receipt would become unknown. Keep global/pinned roots, unknown ones, retirement guards, and non-scope diagnostics conservative. Do not invent edges by parsing formatted skip strings. Reuse selected row and artifact facts for repeated reads only while stable; explicit apply still uses its scoped approval. Retain conservative effects re-checks.
- [ ] Classify per-unit volume using existing prepared file and artifact inventories and row observations, counting shared weights at most once where cheaply possible (a conservative overestimate is acceptable). Default internal envelope: 20,000 owned rows, 100 top-level effects and 128 MiB of planned data; calibrate with a temporary file-and-artifact fixture, documenting if more conservative constants are needed. These bound observed work, not filesystem entries or panel latency. Explicit scope is unchanged. Check the actual prepared automatic scope before effects and ensure diagnostic size categories use the same limits. An over-limit or unknown unit defers without blocking unrelated work.
- [ ] Verify the new cases plus `tests/control/artifactReclaim.test.ts`, `tests/commands/gcOrphans.test.ts`, `tests/panel/gcOrphansCompat.test.ts`.

### Task 3: Failure boundaries and release evidence

**Files:** `src/control/gc.ts` and `src/control/artifactReclaim.ts` (narrow fail-fast hooks only for auto orphan callers), `src/control/orphanGc.ts`, `src/control/orphanAuto.ts`, existing GC tests and the three handoffs.

- [ ] Add witnesses for a file refusal that prevents later effects, failed file removal and retained artifact referencing another group, directory mtime-only evidence after interruption, and one controlled failure after row transaction but before pass bookkeeping. Confirm real non-mutation of dependent rows/files and budget across re-entry. Scheduled pause or pin changes must not broaden scope.
- [ ] Fail closed before effects on mtime-only artifact retirement without durable evidence. On partial failure stop admitting later automatic effects in this batch, keep the group rows, and give the pass a reason to try unrelated units without replaying a known failure. Preserve manual rules. Move the automatic count into the existing export/delete transaction callback and make pass closure depend on runnable units, not list length. Preserve successful effects and tell the truth about partial state.
- [ ] Run the targeted cases. Prove a restoring-old-selection mutation in a local clone; use matching tests for each later guard. Run the focused affected gate `TMPDIR=/tmp ORCA_CCLOOP_BIN=<verified pinned clone>/dist/cli.js npm test -- --base <basis commit>` with isolated external state; record receipt and run named deferred files before a fast-forward. Rerun on final integration tree. Compare 10 versus 11 light units and a heavier shape containing files/artifacts; record counts, timing ranges, failures and environment exclusions. Get a read-only whole-diff review before main integration.
- [ ] Preserve the run ledger and update the three handoffs without a moving HEAD id. Check each remote directly at close; only authorized pushes of confirmed content, no fallback to bypass a denial. Leave production activation for separate review if the test-store comparison is unavailable. Report dates and missing evidence explicitly.
