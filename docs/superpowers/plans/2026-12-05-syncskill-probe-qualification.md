# SyncSkill bounded diagnostic batch qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the healthy `remote check` can use one read-only SSH command without shifting normal command selection, bounds or refusal semantics.

**Architecture:** A single fast-path exchange with bounded metadata and raw manifest, then reuse the existing diagnosis. Any uncertainty runs the current read-only path once with no input borrowed from the batch. No sync/hash or publishing changes in this plan.

**Tech Stack:** SyncSkill TypeScript, existing POSIX SSH boundary, Vitest and local fake SSH fixtures.

**Spec:** `docs/superpowers/specs/2026-12-05-syncskill-readonly-probe-batch-design.md`, independent review disposition controls.

## Global Constraints

Changes belong in SyncSkill, with its AGENTS/CLAUDE rules. No real SSH, remote writes, new receiver command, deploy/link, auto-upgrade, deletion behavior, transport environment changes or cross-command caching. No `npm link`. Keep code branch local until reviewed and tested.

## Review Focus

Non-login Node and MD5 identity, manifest's existing login environment, length+EOF proof, no frame-injection via manifest bytes, exact diagnosis and first failure on fallback, no-remote-write positive witness.

### Task 1: Qualify bounds and parity before a production patch

**Files:** SyncSkill `src/core/transport.ts` (read), `tests/helpers/local-remote.ts`, existing remote check integration suites. Use a separate fixture/probe first; do not delete existing criteria. Source `9e3b3f11` baseline: `TMPDIR=/tmp ./node_modules/.bin/vitest run --maxWorkers=1 tests/integration/remote-config-writes.test.ts tests/integration/remote-onboarding.test.ts` exit 0, 25 tests, no skips (`/tmp/orca-659-remote-check.yMcFqz/baseline.log`).

- [ ] Count the existing SSH invocations and remote writes from the real fake transport log. Reproduce differing Node outputs with ordinary environment vs login lookup and retain the ordinary one. Prototype the non-login transport of node/MD5 plus original login manifest read. Prove short bounds before capture and EOF on manifest; legitimate whitespace, multibyte and missing-manifest arms retain outputs. Reject truncated/extra NUL fields, over-limit output, missing meta and command failure before status is produced. Report actual unsupported shells/tools as fallback; don't add a dependency to force success.
- [ ] If the experiment proves the contract without installed helpers or remote writes, implement the fast path inside `checkServer` preserving the old path as fallback; it only supplies validated candidate bytes to the shared existing node/receiver/manifest interpretation. For successful healthy current and absent manifest, assert one SSH, zero writes and same ordered checks/JSON/exit. Test fallback for old Node, malformed bytes, missing digest, absent/unreadable manifest, transport failure and unknown shell/tool; verify diagnostics and no calls that can deploy or apply. Observe specific reds for missing metadata checks and disabled optimization. If the bounded experiment cannot meet parity, stop at evidence and leave product unchanged.
- [ ] Run SyncSkill typecheck, build, unit and integration gates on the candidate and after FF. Include exact counters/commands and independent code review. A wall-clock gain is a separate matched RTT experiment, not implied by calls.

Post-pull invalidating source-hash reuse, warm push and publication are separate tasks. This plan does not reduce the warm-push round-trip count.
