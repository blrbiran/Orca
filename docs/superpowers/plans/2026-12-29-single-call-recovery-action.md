# Single-call recovery action Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make non-flow single-call recovery executable from both Web details, without quoting one amount and booking another.

**Architecture:** One settlement quote plus deterministic method witness in the domain, projected from already scoped run facts by the panel. Both Web entries render the same typed decision and confirmation; the existing recovery transaction recomputes the witness and preserves authorization.

**Tech Stack:** TypeScript, SQLite, Zod, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-single-call-recovery-action-design.md`, including its independent review dispositions.

## Global Constraints

No list/poll shape change or extra SQL read for group detail rows. No store schema change, permissions change, CLI semantic change, ccloop pin or Flow change. No legacy quote-less non-flow Web charge. Preserve ordinary retry, pending-usage and stop checks, exact replay semantics and #822's independent grant method. No paid request required. No partial integration on main while any current Web surface can send the wrong request.

## Review Focus

Quote-less Web versus CLI and Flow; same-command-revision stale amount or watermark; applying the wrong method/run before ordinary repair; malformed floor and zero increment; explicit non-settlement versus absent old response; no per-row round trip or group/list payload growth on unrelated runs.

### Task 1: Use one verified recovery action throughout

**Files:** `src/control/{singleCall,singleCallSettlement,stopIntent,webProtocol}.ts`, `src/panel/controlViews.ts`, `web/src/{RequirementsPanel,ControlGroupView,ChargeRetry}.tsx` and shared typed presentation if it eliminates repeated policy. Tests in `tests/control/singleCallDeadEnds.test.ts`, `tests/panel/readBudgets.test.ts`, `web/tests/requirementsChargeRetry.test.tsx`, and existing group detail tests.

**Interfaces:** Use a strict optional method-witness field on the acknowledged run scope of `recovery-retry`; existing unacknowledged and socket payloads keep working as the spec defines. A detail-only shared tagged decision distinguishes normal retry from accounting; the accounting branch carries the matched run ID, closure state, method options with witness, full useful evidence, or named refusal. Group detail may use a keyed map from existing decoded rows; requirement detail uses the existing keyed blocked-run read. Use panel/browser-safe DTO types; do not import Node-only protocol code into the browser runtime.

- [ ] RED: render a Tasks group with a valid blocked, unknown-usage review and verify it must not send a plain retry. On the real command path, quote-less non-flow Web charge and stale charge with unchanged revision must be refused before booking; current baseline accepts an acknowledged request with no witness. Keep the existing bound on permissions and replay. Include wrong method/run, graceful invalid optional floor, and non-accounting retry.
- [ ] Implement the witness from selected amount plus run, group, generation/attempt, usage watermark and block identity in the same domain that computes the existing quote. Introduce a named stale/required refusal. Deduplicate comparisons; require the witness only for the trusted non-flow Web channel, and check any submitted witness. A charge on the wrong kind cannot flow through ordinary recovery. Preserve the evaluate/settle ordering and run id checks; never start another job just to ask for a quote.
- [ ] Project the same tagged decision from both detail reads; in Tasks use the run already decoded and validated by the group view. No N+1 queries and no change to ordinary run details or hot list. Use the shared UI control for both entries. Do not silently fall back to charging an old format. A real non-accounting failure still has its ordinary action. Changed quote invalidates the previous UI confirmation, and existing command refusal refreshes the affected detail. Closed call uses settle-only text.
- [ ] GREEN: prove exact write amount, no writes on stale/unauthorized/no quote, replay, both Web surfaces and read budgets. Save baseline and focused test logs including intended failure and return codes. Reuse existing regression tests without weakening their assertions; if an old fixture intentionally submits Web settlement, supply the exact witness. Run affected gate with installed exact ccloop pin and verify deferred files before integration.
- [ ] Independent spec-compliance and code review, followed by affected test gate on clean integrated tree. Any unpublished artifact/production verification stays separate.
