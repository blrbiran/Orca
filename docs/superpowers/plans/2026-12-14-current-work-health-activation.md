# Current-work Health Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stock status can ask a compatible socket for current work without building the all-history summary.

**Architecture:** Reuse one synchronous open reset, selected overview and shared fold, with one independent blocker authority scan. Negotiate V2 before unchanged V1 and legacy paths, without new authoritative persisted state.

**Tech Stack:** Node 22.23.4, SQLite, TypeScript, Express socket, Vitest, exact S14.

**Spec:** `docs/superpowers/specs/2026-12-14-current-work-health-activation-design.md`, including independent review disposition. Session `0a258309`, baseline `chore(checkpoint): orca-dev-bf2df192, level 559295 of 1000000 (T1 330000, T2 450000, band 2)`.

## Global Constraints

No Web, V1, all-field list or doctor contract change; no production panel, provider, dependency repin, cross-request cache or persisted status. A default switch is contingent on isolated correctness and cost qualification. Use targeted frozen-candidate and merged-tree affected gates.

## Review Focus

Valid clarifying and closed archives, malformed secondary authority, incomplete scan while a separate confirmation is actionable, noncanonical absence, second defaults getter changing, repeated blocker SQL and unrelated archive evidence.

### Task 1: Scope socket facts and compatibility

**Files:** `src/control/workHealth.ts`, `src/panel/controlApi.ts`, `src/panel/controlOverview.ts`, `src/panel/controlViews.ts`, `src/control/migrations.ts` if the blocker lookup needs an index; `src/commands/status.ts`, `tests/panel/controlWorkHealth.test.ts`.

**Interfaces:** `workHealthV2Schema` has the shared counters and confirmations, `schema:'orca-control-work-health-v2'`, `unreadableGroups`, `blockersIncomplete`; no `totalGroups`. `readCurrentWorkBlockers(store, currentIds)` returns `{blockers, blockersIncomplete}` using the canonical row decoder and archive validation. `status` requests V2 only in the existing compact status scope; V1 readers retain exact outputs.

- [ ] Add named route/CLI red tests. A healthy scoped reply returns `openGroups` and no all-history count; mixing valid blockers with invalid rows and selected issues keeps known warnings; readable terminal archives exclude, missing or broken required authority cannot. Prove a valid clarifying archive does not require plan/proposal and only the canonical absence negotiates V1. Preserve old assertions by keeping their fixture on old-peer emulation by default.
- [ ] Extract the existing fold without changing its V1 results. V2 selects through the reset's membership, samples defaults once, shares overview/summary and decorates confirmation. Skip overview's duplicate global-only detail in this internal selection. Validate the returned V2 response strictly. In one snapshot scan blockers independently and inspect each eligible excluded owner once, keeping the exact refusal/count rules from the spec.
- [ ] Keep CLI panel and work on one promise and use the shared V1 formatter for existing reasons. Only strict `404` with `commandErrorBodySchema` and `route-not-found` moves V2 → V1. Add dedicated incomplete and current-scope output; do not hide true confirmation or return healthy for incomplete inspection.
- [ ] Run `node_modules/.bin/vitest run tests/panel/controlWorkHealth.test.ts tests/panel/controlSummaryDebugInventory.test.ts --maxWorkers=1 --reporter=dot`. Verify whole-selected failure, incomplete scan, valid global, ref-owner mismatch, open/verified mode, Web rejection, V1 detail and fallback sequences. Observe the per-group blocker SQL query plan and require indexed lookup under high blocker count.

### Task 2: Qualify the default

**Files:** Extend the existing private health/debug workloads without altering archived evidence; record commands/results in a research note or this plan's dated append.

- [ ] With equivalent private sockets on the exact same candidate, compare V1/V2 at fixed current work over ordinary history, ordinary/ambiguous debug, selected runs and excludable archive blockers. Count real decisions/query work and report complete timed endpoint and stock CLI samples. Exercise the actual selected-mode fallback and correct count diagnostics; do not imply constant time for ambiguous or selected history.
- [ ] Clone mutation witnesses for narrower selection, preserved blockers/unknowns, single-snapshot observation, and strict fallback. Use full unfiltered logs and restored index/worktree diff byte counts. Run `npm test -- --base <pre-product base> --maxWorkers=3 --force --cache=false --fsModuleCache=false` and `node scripts/check-imports.mjs`. After qualified `--ff-only`, repeat affected gate from the same pre-product base on the merged tree. A missing/disqualifying witness leaves the switch unlanded.
