# Current Work Action Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the default status say a person is needed only for confirmed actionable current work.

**Architecture:** Format independently the scoped actionable facts, dispatch latch, and observation uncertainty in the existing CLI formatter. Reuse the V2 work-health socket response without adding fields, queries, or a second group classifier.

**Tech Stack:** TypeScript, Vitest, SQLite, real Orca CLI over the fixture socket.

**Spec:** `docs/superpowers/specs/2026-12-17-current-work-action-design.md` (including independent review disposition).

## Global Constraints

No V1 text or wire change, new query, stored state, full gate, deployment, or repin. Test only isolated fixture roots. Observe failure before implementation, and mutate only in an independent local clone. Use eligible Node 22 and the exact S14 test artifact. Report skips and deferrals separately.

## Review Focus

- Raw blocked/stopped counts during escalation, pause and completed handoff still appear without human-action claims.
- A dispatch latch alone warns without asserting human action; legacy fallback keeps its existing warning.
- Per-group spend cap, independently reported confirmation, and an ownerless recovery blocker each independently produce the action hint.
- A mixed valid and unreadable blocker set reports the valid action and inspection uncertainty, not one in place of the other.
- Ownerless blocker guidance points to the existing Overview rather than a legacy endpoint that may refuse the row.

### Task 1: Render actionable work from authoritative facts

**Files:** Modify `tests/panel/controlWorkHealth.test.ts` and `src/commands/status.ts`.

**Interfaces:** `formatWorkHealth(health: WorkHealthFacts | WorkHealthV2): StatusCheck` remains private and unchanged. `workHealthCheck` remains its sole consumer.

- [ ] Extend the real CLI/socket tests. Check `ok work` with nonzero stopped or blocked counts and `0 needing you` for requested pause, completed handoff and escalation handling. Check latch-only `warn ... (dispatch blocked)` with no human-action sentence, and V1 fallback keeps the existing hint. Check ownerless `blockers=1`, spend cap `needsYou=1`, and a shaped confirmation-only V2 response independently produce `/waiting on a person.*Overview/`. Put a valid blocker and a malformed independent blocker in the same snapshot to preserve both action and incomplete inspection.
- [ ] Run `npm test -- tests/panel/controlWorkHealth.test.ts -t 'action or merely observed|independent current-work action|only the dispatch latch' --maxWorkers=2`. Expect failures for raw/latch false action and the old V2 recovery hint, not setup errors.
- [ ] In `formatWorkHealth`, retain the previous expression and hint on V1/summary fallback. V2 action is `needsYou > 0 || confirming.length > 0 || blockers > 0`. A latch alone or incomplete inspection warns without an action sentence; a positive V2 action hints to Overview. Preserve the facts and format text/JSON in the same path.
- [ ] Run focused checks again, then `npm test -- --base <pre-product base> --maxWorkers=2 --force --reporter=dot` with the Node 22 and S14 environment. Clone-mutate each action and non-action decision; compare both diffs to zero bytes after restoration. Request independent code review and only integrate a verified candidate with `--ff-only`. Rebuild the Web test prerequisite in the actual merged clone, run the affected gate again with the pre-merge base.
