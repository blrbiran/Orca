# Scoped Tasks history browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Tasks user can open a project's Archived or Closed list and find every reachable matching card automatically without hydrating foreign cards or reviving old ones.

**Architecture:** The existing open cursor admits changes; one scoped collection consumes their IDs and has separate serial page and bounded exact-ID lanes. Navigation, command and login lifetimes do not derive from the page cursor. The existing compatibility paths remain available independently.

**Tech Stack:** TypeScript, React, Zod, Vitest/JSDOM, Node SQLite and isolated HTTP/browser fixtures.

**Spec:** [Scoped task history](../specs/2026-12-17-scoped-task-history-design.md), including the `d7b3d5` browser boundary, read against Orca `26f91d10` and independently reviewed.

## Global Constraints

No change to S14, provider, budget, schema or compatibility route behavior. Keep Board and Requirements on their existing history readers. The UI qualification flag stays off until the actual browser and old/new behavior criteria pass. Never fall back automatically to the unscoped route. Use the existing `npm test` gate for the affected patch and independent actual integration, pin identity `8f520378e0f294c2e4adaec389b2ad2537c09051`, named skips/deferrals, and mutation clones. Do not expose the real panel or data to tests.

## Review Focus

- An exact answer with a foreign, duplicate, or unexpected ID provides no absence verdict (Task 1).
- A later exact request for one ID does not spoil another ID's valid verdict in the same batch; omission fences older pages (Task 2).
- Two accepted updates batched into one React render both survive, and an old open or recovery response cannot rewind the accepted source (Task 3).
- A card's own navigation may retire the walk while its guarded detail request remains live; retired login replies never notify a new login (Task 4).
- Loading, partial failure and exhaustion remain different; the real browser sees the sparse tail without a second gesture (Tasks 4–5).

---

### Task 1: One wire validator and guarded browser read

**Files:** browser-safe `src/control/taskHistoryProtocol.ts`, `src/panel/controlHistory.ts`, `src/panel/controlViews.ts`, `web/src/controlApi.ts`, `web/tests/taskHistoryRead.test.ts`.

**Interfaces:** `TaskHistoryScope = {kind: 'archived'|'closed'; repoId: string|null}`; `TaskHistoryRead = TaskHistoryScope & ({cursor: string|null} | {ids: readonly string[]})`; `fetchTaskHistory(read, isCurrent, signal?): Promise<TaskHistoryV1 | typeof STALE_CONTROL_READ>`. Infer the card, diagnostic and reply DTO from a single schema. Keep stable ASCII ID, bounded authoritative fields, and the existing server encoding.

- [ ] Add transport criteria: a scoped first page sends `kind=archived&repoId=repo-a&limit=100`; exact `a,b` sends no cursor or limit. Reject e.g. a Closed result for Archived, a card/diagnostic collision, foreign project, exact unasked `c`, reset/continuation on exact, or a non-empty reset before producing a usable result. A deferred retired body is the stale sentinel and cannot emit a login notification; current login refusal is the positive control.
- [ ] Observe red with `cd web && ../node_modules/.bin/vitest run tests/taskHistoryRead.test.ts`.
- [ ] Move shared schema to the browser-safe module, preserve single decoder and untouched wire. Implement through existing `controlGet` request guard. Require mode, echoed scope and one verdict per public ID.
- [ ] Re-run browser and `npm test -- tests/panel/taskHistoryRead.test.ts`; mutation of response binding and guard must be caught.

### Task 2: Scoped collection and two request lanes

**Files:** `web/src/taskHistory.ts`, `web/tests/taskHistory.test.ts`. Consume the transport and a resolved `TaskHistoryScope`, accepted source `{epoch,generation,changeSeq}`, and accepted `OpenHistoryChange` with open and non-open IDs. Produce one `TaskHistoryOpening` with operations to consume an accepted change, retry, mark a successful local command, retire, and render rows, diagnostics and status. Keep an opening identity outside the snapshot and a distinct walk lifetime on reset.

- [ ] Add deterministic async fixture criteria using real reducer/collection logic and controlled deferred requests. First page returns no card with `nextCursor:'next'`, tail appears with no work from the test between them. Old page at seq 9 with `a` loses to exact omission at seq 10; an exact batch with `a,b` then sees only `a` invalidated and admits `b`. A changed ID earlier than the current cursor is found. More than 32 IDs uses ≤32 per call and one exact call in flight. Non-current retry cannot send; a current page failure keeps accepted cursor/rows. A missing exact row is applied only on valid mode/snapshot/floor and ticket.
- [ ] See red via web Vitest. Implement one keyed collection; prefer stable append of normal pages and avoid whole-map writes for no-change; reconcile exact changes in the same key order. An uncovered advancing same-generation reset or epoch/generation change retires the walk. Same boundary anchor resets have a three-restart budget; subsequent retry waits for the normal retry path. Exact and page errors remain independent. Cancel with abort and guard separately.
- [ ] Re-run focused cases; mutate ticket and mask separately and see their own regressions. Measure collection update work and browser rendering separately.

### Task 3: Accepted open source and authenticated lifetime

**Files:** `web/src/controlState.ts`, `web/src/App.tsx`, `web/src/AuthGate.tsx`, `web/src/controlApi.ts`, `web/tests/openRead.test.tsx`, `web/tests/taskHistorySource.test.tsx`.

- [ ] Add red tests for two accepted open deltas in one render retaining `x` and `y`, terminal-only `removedGroupIds`, an otherwise valid wrong-cursor update doing nothing, and epoch E1 delayed after E2. Reject the older tick's side effects as well as its open/recovery state writes. Same-user relogin and token refresh must respectively retire/retain request authority.
- [ ] Add a stable AuthGate lifetime retired synchronously at an observed end; use it at the notification boundary, without discarding already-sent command IDs. Hand accepted open changes to Tasks in order (not a last-delta slot), after the same cursor logic qualifies them. Keep the existing compatibility walk and its same-App close policy.
- [ ] Re-run both files and named mutation controls for old cursor, last-delta and guard.

### Task 4: Tasks UI, detail and commands behind cutover control

**Files:** `web/src/App.tsx`, `web/src/ControlPanel.tsx`, `web/src/GroupList.tsx`, shared card presentation/action helpers only as needed, `web/tests/taskHistoryApp.test.tsx` and test-only fixture changes.

- [ ] Add red App tests for default current work issuing no task history, a scoped remembered opening issuing one request, switch A→B→A and category/section ABA dropping late replies, no read for unmapped project, and All omitting `repoId`. Add delayed first/tail and current/retired 401 cases, a projected count of 0 with an actual card, unarchive/close by exact ID, and local plus recovered receipt. Pin pending-requirement and plan-backed detail read while the tail is held. Pin eligible bulk actions passing fresh owner and revision, no next command after logout, and no old selection/responses restored. Keep Board/Requirements and both off paths as positive controls.
- [ ] Hoist the actual persisted Tasks filter to its owner, derive one opening for active section/scope/category/auth and accepted open epoch/generation. Keep one shared card presentation via a narrow display union/projection, never pretend list facts are a full summary. Scoped diagnostics own only that opening. A detail click gets its own identity; canonical by-ID reads decide routing and fresh commands. Do not promote a terminal stored `done` into Close eligibility. Fence terminal command success before detail fetch, including a recovered success, without interpolating projectionSeq into changeSeq.
- [ ] Run browser boundary cases with a specifically enabled cutover in tests and compatibility criteria with it off, inspect every amended oracle and verify its meaningful mutation.

### Task 5: Qualification and default decision

- [ ] Repeat same-snapshot dense and sparse old/scoped eager/demand comparison using a privately routed real HTTP panel and a browser. Hold network responses to measure first card, explicit late target, requests, gestures, applied cards, bytes, candidate scans and expensive reads; keep browser measurements distinct from the repository's existing socket evidence. Compare project scope, All projects, legacy Board/Requirements, and enum/diagnostic/command parity.
- [ ] Only switch Tasks default if all reviewed conditions pass, including equal gestures, automatic tail and no sparse request count regression on the named arm. Otherwise record the concrete gap; do not advertise a cutover. Run root/web build/typecheck, frozen affected gate and independent actual post-integration gate. Inspect logs and report skipped/deferred by name. Have independent reviewers cover TypeScript/React correctness and auth/API boundaries before integration.
