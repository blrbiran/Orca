# Group Membership Rollback Qualification Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Determine whether a previous Orca build can safely plan artifact reclamation with candidate membership side tables present.

**Architecture:** Exercise the unchanged compiled store opener, group writer and dry-run planner using an isolated SQLite store. Install only experimental DDL in the drill; the product never installs or consumes it.

**Tech Stack:** Node.js SQLite, compiled Orca JS, assertion-only synthetic drill.

**Spec:** `docs/superpowers/specs/2026-12-05-four-repository-production-architecture-design.md` §§3, 7.1 and `docs/superpowers/specs/2026-12-04-group-membership-index-design.md`.

## Global Constraints

No normal-path schema, wire, CLI or Web changes. No real endpoint, real user DB or file deletion. Pin the rollback build to baseline `bc43b5a2`; record the input build and observation commits. Run on Node 22 and 24 if available. Only apply experimental DDL under the store's exclusive lock in transactions. Retain the authoritative post-install write across opt-out.

## Review Focus

A successful old opener does not imply old GC parity; a BLOB is not automatically opaque to the old GC. Prove the artifact is reclaimable without the experimental row. A rollback demonstration must retain an authoritative write accepted after installation, not restore an older file. The drill covers only the compatibility seam, not old supported command replay, indexed read parity, cursor replacement, resumable backfill or a production opt-in release.

### Task 1: Three-arm rollback drill

**Files:** `docs/research/2026-12-05-membership-rollback-drill.mjs`, `docs/research/2026-12-05-membership-rollback-results.md`.

**Interface:** `node docs/research/2026-12-05-membership-rollback-drill.mjs <baseline-dist-directory>` exits nonzero when any measured invariant is false. Output states each arm's planned IDs/hold reasons, observed dirty membership and authoritative sentinel after unsubscribe/rollback.

- [ ] Seed a retired group and run with an artifact whose ID contains the group ID as a bounded token. Observe the real dry-run planner name it as reclaimable without derived rows. Seed an unreferenced or differently named control if necessary to distinguish whole-plan failures.
- [ ] Install a plain text-key membership side table with a populated row and a body-change dirty trigger; close/reopen using the old build. Exercise the old real canonical group writer under the store transaction; prove it commits and dirties the derived key. Compare the old GC dry-run with baseline. Attempt parity first; see raw membership key make the parity assertion fail on the named artifact. Check BLOB alias separately in the same fixture.
- [ ] Keep the finding as an explicit negative control (present state is held). Under the existing service lock and one transaction, remove only experimental triggers/tables. Reopen with the old build, verify the post-install write remains, the experimental objects are gone, schema version unchanged, integrity check passes, and the GC plan is equivalent to baseline. Mutations omitting the responsible input/removal must fail their named checks in a local clone where needed.
- [ ] Re-run the drill on the installed supported Node versions and retain unfiltered outputs. Document exact command/build, observed results and exclusions. No claim that product index is ready; the next plan must implement and qualify the opt-out or prove an encoding is old-GC-transparent.
