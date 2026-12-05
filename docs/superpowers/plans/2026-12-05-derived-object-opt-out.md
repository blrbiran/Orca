# Membership Index Exit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify removal of the membership accelerator before rolling back Orca, without replacing the database or discarding accepted work.

**Architecture:** The same service lock serializes binaries. An existing-store-only maintenance open disables migration, stale-lock takeover and staging cleanup. One SQLite transaction validates the exact owned schema and drops only its objects. Unrelated schema and authority remain in place; no audit row is written into the GC reference set.

**Tech Stack:** Node 22/24, TypeScript, `node:sqlite`, compiled Orca CLI.

**Spec:** `docs/superpowers/specs/2026-12-05-four-repository-production-architecture-design.md` §§3, 7.1; `docs/superpowers/specs/2026-12-04-group-membership-index-design.md`.

## Global Constraints

Only private synthetic state roots; no normal-path changes to storage installation, Web, ccloop pin, journal mode, or schemaVersion. Baseline source is the previous schema-27 build at `bc43b5a2`; tagged older builds are not proven targets. Follow the affected gate with an explicit immutable base and the independent exact ccloop pin. Do not ship opt-in open reads on this evidence alone.

## Review Focus

1. `DROP TABLE` can cascade into authoritative data: validate exact DDL, refuse external triggers, views and foreign keys referencing owned names, and refuse unknown schema variants.
2. An ordinary panel open creates/migrates/sweeps: ensure the maintenance opener refuses missing or earlier schemas, never takes stale locks, and leaves staging and journal mode alone.
3. Dry-run, no-op and partial DDL failure must preserve the existing database; a committed accepted old write must survive a successful opt-out.
4. Old GC scans row values in unknown tables and `meta`, including BLOB keys. Test reclaimable and live-held artifacts separately and write no new authority records.
5. A real history token must continue before exit, then reset specifically because the panel epoch changed (same anchor and changeSeq). No hypothetical metadata epoch proves this.

### Task 1: Qualify the exact membership schema and exit operation

**Files:** `src/control/groupMembershipSchema.ts`, `tests/control/groupMembershipExit.test.ts`.

- [ ] Write and run tests of `removeGroupMembership(store: ControlStore): string[]`: drop verified membership triggers and tables, refuse different definitions under an owned name, refuse an external foreign key and case-variant dependent view, retain a similarly named unrelated table, and roll back all DDL after injected mid-transaction failure. Every test checks authoritative bytes or rows after the operation.
- [ ] Implement a closed schema manifest (`groupMembershipObjects`) for state, fact and dirty tables; insert/body-or-id-update/delete tracking; and membership index. Validate definitions against `sqlite_schema` before any DROP. Refuse non-implicit dependents by table association or conservative ASCII name matching. Hold ownership and transaction through validation and DROP. Produce no audit row. Only the rehearsal installs this manifest in this slice.

### Task 2: Existing-store maintenance entry

**Files:** `src/control/{store,paths}.ts`, `src/commands/{domains/control,local/groupMembershipExit}.ts`, `tests/commands/groupMembershipExit.test.ts`.

- [ ] Drive the registry with `control membership-exit --control-state-dir <explicit dir> [--apply]`: prove missing store is not created, previous schema and held lock are refused, preview is read-only and SQL/staging unchanged, apply only removes verified membership objects, and rerun makes no changes. Reject MCP and dispatched runs.
- [ ] Implement the opener's `maintenance: "inspect" | "write"` option and local handler. No inherited default target, lock recovery, schema migration, staging sweep, or journal-mode transition. Offline maintenance only; stdout names the affected objects. No normal-path installation.

### Task 3: Exact previous build, process interruption and cursor qualification

**Files:** `docs/research/2026-12-05-membership-exit-{drill.mts,results.md}` and Orca handoff.

- [ ] In a local clone build the exact previous source under Node 22 with the frozen lock, and exercise its compiled command entries on fresh and upgraded schema-27 fixtures. Observe old create/archive/unarchive, raw UPDATE/INSERT controls, interrupted backfill, then candidate exit and old reopen. Compare planned and skipped artifacts and full authoritative row snapshots before/after exit. No GC apply. Demonstrate the previous valid cursor continues before exit and rejects after restart with only epoch changed.
- [ ] Run the affected gate, build and import check; run missing-guard mutations in a separate local clone. Record actual commands, contexts and gaps. Independent whole-slice review before main.

## Review dispositions

The independent review rejected arbitrary prefix ownership, normal opener side effects, and a GC-visible audit record. Exact definitions, no `meta` write and an existing-store-only opener supersede the draft interfaces. The epoch criterion uses the live response, not a stored marker; an interrupted batch needs both previously committed and interrupted rows. The path remains qualification-only until old commands and rollback are proven.
