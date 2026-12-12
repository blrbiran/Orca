# Work Health Attribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Divide the already-demonstrated work-health cost into causal handler sections.

**Architecture:** A marker-only change to the real handler in a disposable clone and a private socket fixture. Measure timing and SQL separately; shipped source remains untouched.

**Tech Stack:** TypeScript and Node 22.23.4, existing `buildControlPollFixture`, real S14.

**Spec:** `../specs/2026-12-12-work-health-cost-design.md` (independent review disposition in spec).

## Global Constraints

No real store, no provider calls, no product edits outside disposable clone, no schema or API change. Use project machine-level test/bench lock, isolated process env and pinned build. Record unrun fixture arms rather than inferring coverage.

## Review Focus

The existing wall clock arm must not include extensive instrumentation; exact body comparisons per sample; section work inside the same snapshot; archive/wake workload independently proven; observed prepare/execution is not all SQLite work.

### Task 1: Run the first admissible attribution arm

- [ ] Start from exact current main in the assigned isolated clone, retain the existing probe as reference. Instrument the compact route only with nested-free `summary`, `overview`, `decorate`, `recovery`, `fold and schema` measurements plus definitive snapshot-in/out. Keep section sum reconciliation and assert all sections visited. Make timing-only and SQL-counter arms separate.
- [ ] Use real socket responses and identical data snapshot for an uninstrumented handler oracle. Verify expected archive and open population, index state, absent archive wakes, existing recovery success. Start with draft archive arm 0/200/2,000; where valid, add the settled archive contrast. Use actual compact schema+shape parity on each measured response and compare verified/live on unchanged snapshot.
- [ ] Run the isolated script and store full logs and tool primary exit. Report Node/build/base/fixtures, p50 and counted work, no throughput extrapolation. Name coverage not executed and decision from completed arms. No source change beyond scratch.
