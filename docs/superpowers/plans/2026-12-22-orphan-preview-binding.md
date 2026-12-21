# Orphan Preview Binding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An explicit orphan reclaim can only consume a preview for the same live store, options, groups and planned owned effects.

**Architecture:** Compute one deterministic comparison token from the existing offline plan and project it as a copyable command. An explicit socket apply matches the complete accepted plan before entering the existing scoped, narrowing executor. Automatic TTL keeps its current internal selection and does not ask for a token.

**Tech Stack:** TypeScript, Node.js, SQLite, existing local socket contract and Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-orphan-preview-binding-design.md`.

## Global Constraints

- Session `1222-feedback`, base `fbd66039e`. Isolated state and worktree; no real GC, no provider, no schema or ccloop changes.
- No newly chosen group or known outside-scope effect on stale input. No process, service or new external directory. The token is a precondition, not an authentication credential.
- Do not alter the independent TTL policy or claim filesystem atomicity. Keep old spec text, append a correction. The user authorizes rewriting necessary existing criteria.

## Review Focus

Wrong-store socket, changed revision, one filter gaining a new group, no longer seeing an exact artifact/file, old-client version, shell-quoted path, and partial execution must fail closed at the existing stage boundaries.

### Task 1: Bind the explicit plan end to end

**Files:** `src/commands/local/gc.ts`, `src/commands/domains/meta.ts`, `src/panel/controlSocket.ts`, `src/control/webService.ts`, `src/control/orphanGc.ts`, `src/control/gc.ts`, `src/control/artifactReclaim.ts`, tests `tests/commands/gcOrphans.test.ts`, `tests/panel/gcOrphansCompat.test.ts`, and focused control reclaim tests. Regenerate affected CLI help and append a correction to the prior GC spec.

- [ ] Test an unfiltered plan that gains a second eligible group before apply (no rows, files or export removed); separately change a listed revision. Follow the scoped text command in a two-group fixture, and prove the unrelated group is preserved. Reject a missing token and an old valid `expectFk` request before reaching the service. Add a pure fixture for same groups under different scope/store, and check a truncated text preview does not give blanket apply. Run the test files before implementation; failures must show missing token or the wrong effective scope.
- [ ] Implement `ifPlan` for previews and `--if-plan` for explicit apply only. Compare versioned store identity, registry source, normalized options, group/revision/owner keys and planned owned effects; compare in the panel, before narrowing. Use the existing socket route with a strict new payload or a clean v2 route that refuses the old payload before mutation. Keep the CLI preview read-only and issue no full CLI rescan on apply. A real restored/replaced DB must not match an old plan at the same path.
- [ ] Use the existing file planner with a synchronous final authorization step after async preparation, and stable allowed identities in subsequent stages. Bind planned file and registration identities; do not touch a registration outside the selected owners. Keep orphan-specific missing-artifact cleanup scoped and exclude expiration of unrelated exports from explicit apply. Abort or hold if inputs change, always keep later stages within the matched selection. If there are guard windows the fixtures do not cover, record them explicitly and avoid a release claim that relies on them.
- [ ] Run focused tests, generated CLI docs check, and `TMPDIR=/tmp ORCA_CCLOOP_BIN=<verified pin dist/cli.js> npm test -- --base fbd66039e --reporter=dot --maxWorkers=4`; capture full output and run truly deferred files if selected by policy. Verify new branches catch a disabling change in local clone, then diff and cached diff byte-count zero. Review before commit/fast-forward. Do not stage dependency symlinks or local `.worktrees` logs.
