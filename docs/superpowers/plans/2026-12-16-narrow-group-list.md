# Narrow default group list Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `group list --json` switches to a versioned inventory which avoids full summaries for retained terminal history.

**Architecture:** Add one socket route that composes existing membership and live terminal facts in the same read snapshot. Shared protocol shaping is reused by the old-server fallback; `--full`, V1 field projection, and text keep their legacy paths.

**Tech Stack:** Node 22, TypeScript, SQLite, Express socket, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-16-narrow-group-list-design.md` (independent review disposition controls qualification).

## Global Constraints

- No changes to V1 `/summary`, CLI text, `--fields`, Web deltas, persistence, ccloop pin, or live panel.
- After complete old 404 only, read and validate a complete V1 summary and project it, preserving its unreadable diagnostics.
- Use live terminal facts to determine `repoId`; do not rely on the derived chip table for project assignment.

## Review Focus

- Terminal inventory does not read deeper facts; active prerequisite reads are allowed and unrelated archives must not be read.
- Wire order, unique rows and exact counts are strict; scopes retain diagnostics.
- Legacy missing route only, malformed success and other errors fail; V1 when explicitly requested is byte-identical.
- Dirty/current membership, archived vs closed, and malformed archived contents retain their separate meaning.

### Task 1: Default contract and compatibility fallback

**Files:** `src/control/webProtocol.ts`, `src/control/terminalCounts.ts`, `src/panel/controlApi.ts`, `src/commands/domains/reads.ts`, `tests/panel/controlGroupList.test.ts`, affected CLI goldens and `skills/orca-control/references/group.md`.

**Interfaces:** `groupListCurrentResponseSchema`; a pure `groupListCurrentBody(snapshot, groups)` computes ID order and three totals; `liveTerminalGroupRows(store)` returns `{groupId,repoId,state}` rows from `liveKeys`. Socket route name `group-list-current`, no query params; the CLI applies project scoping and recomputes totals using the shared body helper.

- [ ] Add a real socket test: `g` plus archive and closed examples, default visits only `group-list-current`, terminal fields exact, project-scoped totals, unknown archive details not provable, full uses `summary` with byte-identical body. Test validated missing route parity for healthy snapshots, diagnostic preservation for damaged old history, other errors and incompatible options. Add payload comparison for a multi-archive fixture; terminal-only corrupted canonical history triggers full diagnostics but not a cold-run read under compact.
- [ ] `TMPDIR=/tmp node_modules/.bin/vitest run tests/panel/controlGroupList.test.ts --maxWorkers=1 --reporter=dot` observes RED on existing default/route.
- [ ] Implement the strict independent wire and fallback adapter, snapshot route and legacy `--full`. Move pre-existing full-output criteria onto explicit `--full` without weakening them; cite the default cut. Document it where callers learn the flags.
- [ ] Re-run focused plus `npm test -- --base <candidate-parent> --maxWorkers=2 --force`. Check real selected paths, size and tests; candidate review and named clone checks before fast-forward. Verify actual merged main from independent clone, or retain the candidate and any failures if the gate does not qualify.
