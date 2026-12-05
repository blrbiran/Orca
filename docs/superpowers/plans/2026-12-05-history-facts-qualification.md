# History facts qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make canary fixtures and an executable oracle for stable history facts, before adding a v2 cursor or derived schema.

**Architecture:** Use the existing authenticated read registrar and canonical reader over one SQLite snapshot. Start by cataloging which canonical sources change membership, scope or diagnostic state. Keep UI and storage unchanged until that catalog and its fixtures can fail on an omitted dependency.

**Tech Stack:** Node SQLite, TypeScript, Vitest, isolated real HTTP/socket fixture.

**Spec:** `docs/superpowers/specs/2026-12-05-history-continuity-design.md`, including independent review disposition.

## Global Constraints

No product route, existing cursor, default, schema, migration or purge changes in this plan. Whole frozen input parity beats counts from a reduced fixture. Apply Orca Rules 13–18. No production DB, real provider, or lockfile changes.

## Review Focus

Readable terminal and corrupt terminal differ; invalid mark and downstream corruption go through different diagnostics; unreadable scope must not be fabricated; safe card-decoration changes must not change the oracle's stable tuple; a full suite run is not necessary for the qualification fixture.

### Task 1: Freeze the canonical fact dependencies

**Files:** `src/panel/controlHistory.ts`, `src/panel/controlViews.ts` (read only); new evidence `docs/research/2026-12-05-history-visible-sources.md`, new test `tests/panel/historyFactsQualification.test.ts`.

- [ ] Trace the SQL and file reads of `readGroupSummaryFromSnapshot` and its named refusal paths. For each read classify owner/write sites, which of key/kind/surface/project/diagnostic/decoration it controls, and whether existing journal or schema triggers advance on each writer. Mark unknowns unqualified; include child tables and no-journal paths, do not assume tagged tables have uniform effect.
- [ ] Build one frozen fixture with terminal/open/Flow rows, two repos and requirement/non-requirement cases. Measure V1 readable vs unreadable from the same snapshot as terminal history. Hold valid marks and corrupt separately group JSON, mark, entry plan/proposal and run data; report each route's actual reason and known/unknown attribution. Add a no-reset *logical* check in the oracle only for an observed live decoration change that leaves all stable facts and refusals invariant.
- [ ] `TMPDIR=/tmp ./node_modules/.bin/vitest run --maxWorkers=1 tests/panel/historyFactsQualification.test.ts tests/panel/groupHistoryRead.test.ts tests/panel/openGroupReadVerification.test.ts`; use independent clone mutations of one source or diagnostic path per criterion, witness intended reds. Run the candidate/merge affected gates and record exact test, skip, defer and exit outcomes.

A later plan selects reversible revision/index schema, includes live committed-write and old artifacts, then can implement the opt-in token and validate complete walks. This plan cannot switch Web or install a derived table.
