# Web History Operation Preparation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow existing command receipt and card flows to work independently of history list presence.

**Architecture:** Keep V1 as the list source while switching post-receipt reads to group identity. Make no new permission or navigation authority. Roll the open/history defaults only after the separate server readiness gate.

**Tech Stack:** TypeScript, React, Vitest, authenticated HTTP.

**Spec:** `docs/superpowers/specs/2026-12-05-architecture-consolidation-next-design.md`, #646.

## Constraints and review focus

No default list or polling change, no new status inferred from a missing row. Command lookups by original ID; receipts, drafts and group view refresh have separate lifetimes. Existing external deep-link checks stay. Menu/bulk and Board drag are separate paths; preserve scope/auth checks and command revisions.

### Task 1: Remove full-list read from receipt recovery

Files: `web/src/App.tsx`, `web/src/controlApi.ts` only if needed, nearest uncertain-command App tests in `web/tests/`. Consume `recoverUncertainCommand(groupId, commandId)` and the existing by-ID group and requirement views.

- [ ] When target vanishes from list but lookup returns a retained success/refusal, assert original receipt resolves without requesting unscoped V1 summary and original command is never reissued. Add separate cases for absent result with current group, missing group, by-ID failure, and lookup/refresh arriving after scope changes. Keep receipt recovery and detail view effects distinguishable in assertions.
- [ ] Observe red before edits. Replace list-shaped authority in the missing-owner branch with existing by-ID reads. Check the actual error shape for an active requirement before its group view exists. Keep unresolved cases unresolved and do not erase drafts or retained receipt information if detail follows with an error. No broadened deep-link or card-action admission.
- [ ] Run focused App/command tests; resurrect the V1 fallback in a local clone and see the intended test fail. Run exact-pin affected gate, build and independent review.

### Next plan, not enabled by Task 1

Prove narrow group membership, exact terminal counts plus diagnostic parity, and history cursor continuity under unrelated live work. Then integrate opt-in browser state for Tasks, Board (including Graph) and Requirements, complete card operations and real browser flow, and flip default only after evidence. Follow `2026-12-04-group-membership-index-design.md` and reviewed next design. Do not use a full V1 pull hidden behind any of the new panels.
