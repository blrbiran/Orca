# Compact Group List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce group-list socket bytes without changing accepted commands, output, or summary authority.

**Architecture:** The socket route projects the validated decorated V1 summary. The existing CLI/MCP read session validates the compact envelope, performs the existing project/filter formatting and falls back only for an exact old-route refusal.

**Tech Stack:** TypeScript, Zod, Express, Unix socket, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-architecture-consolidation-next-design.md`, #648; independent review in `0e36ab9d`.

## Constraints and review focus

No SQL optimization or latency claim in this slice. No schema, HTTP public routes, auth, project resolution order, full JSON, diagnostics, field order or exit-precedence change. Include repoId for scoped output even when not requested. Preserve original key order and null versus omission. Validate full old refusal; a truncated response or wrong status never falls back. No user data or live provider.

### Task 1: Project the summary at the socket boundary

Files: `src/panel/controlApi.ts`, `src/commands/domains/reads.ts`, `src/commands/panelCommand.ts`, `src/entry/operations.ts`; compact boundary types alongside `webProtocol.ts` if needed. Test: `tests/panel/controlGroupList.test.ts` with the real socket/child harness in `controlWorkHealth.test.ts`.

- [ ] Add `lists the same scoped fields in V1 order over a smaller response`: run `orca group list --project <known> --json --fields goal,goal,stopState` against a real socket; assert exact V1 JSON parsed shape and serialized key order, absent optionals, preserved null, global diagnostics, no other-project group, only one compact list read. Compare plain text output including archive order; verify complete JSON reads exactly one V1 summary. Red on legacy path or 404 before production edits.
- [ ] Separately pin valid legacy 404 then one V1 request; wrong status/code, malformed 404 and truncated success never fall back. Invalid fields never read any list. Existing project resolution precedes field validation and retains socket/MCP credentials.
- [ ] Implement socket-only `GET /api/control/group-list?fields=...`; require a bounded allowlist of distinct `groupSummarySchema` fields, always include ID. Decorate and validate V1 once then project in original key order, retaining all top-level values. Return `schema:"orca-control-group-list-v1"` on this endpoint; validate it and recover existing V1 CLI envelope. Thread strict incomplete-response handling through the session only for this probe. Reuse formatter and client scope logic. Text requests the exact formatter fields; JSON without fields remains unchanged.
- [ ] Run the new test and existing `tests/commands/{compactReads,groupListStatus,reads}.test.ts`. In a local clone, remove repoId inclusion, loosen the route fallback, and remove strict socket response handling to see the named tests fail. Run exact-pin `npm test -- --base <parent>` and `npm run build`, review diff and commit. Record measurement boundaries without claiming computation savings.
