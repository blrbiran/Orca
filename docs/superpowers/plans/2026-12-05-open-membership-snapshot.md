# Opt-in Open Membership Snapshot Implementation Plan

> **For agentic workers:** Use `superpowers:executing-plans` for inline execution. Keep the shared classifier and consumer qualification independent from enabling a persisted writer in a deployed panel.

**Goal:** Prove a verified, complete, clean membership index can accelerate the existing open-group snapshot without changing compatibility or claiming complete deltas.

**Architecture:** One legacy candidate classifier is used by both fallback reads and backfill. A supplied verified reader mode returns a full replacement, choosing indexed IDs only within the route's read snapshot. A separate bounded maintenance task must precede enabling the producer and public switch.

**Tech Stack:** TypeScript, Node SQLite, Vitest, existing control HTTP and Unix socket.

**Spec:** `docs/superpowers/specs/2026-12-05-open-membership-cursor-safety-design.md`, incorporating the independent review (Orca session `960cbee5`, 2026-12-05).

## Global Constraints

The existing flag-off routes and V1/history wires are unchanged. Exact membership v1 DDL; do not modify schemaVersion or persist summaries. Neither task changes an authoritative row, a command receipt, or the projection sequence. All fixtures use private state and no provider credentials. No deploy or Web switch. Never mark a partial, refused, or unqualified index ready.

## Task 1: Prove the opt-in snapshot reader

**Files:** `src/panel/controlViews.ts`, `src/control/groupMembershipSchema.ts` or a dependency-light nearby membership module, `tests/panel/openGroupRead*.test.ts`.

**Interfaces:** Extract `openMarkSql` and a pure classification of the existing SQL mark result (including a lazy full-body supplier for ambiguity). Reader mode is explicit and supplied only by an owner that can certify the projection; the current production call site remains unchanged until Task 2. `readOpenGroupSummary` continues to return `{summary, groupIds, removedGroupIds}`. On an explicit certified snapshot read, ignore `since` for selection: return `resetRequired: true` with `removedGroupIds: []`. `undefined` mode preserves old results and journal deltas.

- [ ] Pin identical legacy candidate IDs for valid terminal, closed, invalid/missing mark, duplicate/escaped top-level keys and duplicate mark fields, deep SQLite-invalid JSON, and each non-null SQLite flow role. Reuse legacy test cases without weakening them. Check `summarizeGroups` still decides diagnostic detail and requirement tri-state.
- [ ] Add route-level tests for certified snapshot selection and legacy wiring. Same stale `since` before dirty, dirty fallback and after repair must never return a stale empty increment. An unknown object, missing/unfinished state, or a single dirty key selects the complete old path. Observe RED at the request boundary, not only from a missing export.
- [ ] Use the exact schema verifier plus completion and `NOT EXISTS` dirty probes inside the existing read snapshot. For a certified clean index, query `membership IN ('open','diagnostic')` and point-join current groups by ID; preserve ordering through the existing summary functions. Rethrow unrecognized SQLite failures. Assert indexed candidate query plan/range work with historical populations and measure complete route work independently.
- [ ] Contrast the real socket and HTTP on the same temporary store and check disabled bytes unchanged. Run focused and affected gates against exact ccloop pin; prove each new read branch with a clone mutation.

## Task 2: Establish that the running panel can certify and maintain the projection

**Files:** `src/control/groupMembershipSchema.ts`, bounded maintenance module, `src/panel/controlAssembly.ts`, `src/panel/server.ts`, `src/panel/controlApi.ts`, compiled drill and test fixtures.

**Interfaces:** Owner provides `advanceGroupMembership(store): result` (128 keys maximum per transaction) and one named opt-in setting wired through assembly to both transports. The result distinguishes pending batch, ready, and refused; only a proven writer/runtime pair may consume prior rows. Exact definition mismatch never overwrites data. Until runtime compatibility and rollback combination are certified, no public flag starts the writer.

- [ ] Add failure and restart fixtures: no flag installs nothing, partial/unsupported DDL leaves all bytes alone; fresh install plus first incomplete state separate from read readiness; one committed BINARY batch plus one interrupted batch resumes, including a lower-key insert and dirty starvation controls. Overlong/invalid identifiers do not advance cursor or certify state. Prove cross-runtime classification parity on the supported combinations or refuse reuse where it cannot be proven.
- [ ] Use locked transactional install and bounded pump turns, not request writes. Select/classify/write fact, clear corresponding dirty work and advance anchor together. Keep current run/command authority and release startup operation semantics. Add explicit diagnostics if it remains unready or refused. Do not add wall-clock replication or a new default policy.
- [ ] Prove before enabling any installer combination: actual previous binary open/write/reopen and offline exit, current GC coexistence, unknown schema refusal, fresh and upgrade cases on the relevant runtime, and an actual rollback distribution for a deployment. Check complete opt-in snapshot parity and measure row work, latency and writer penalty. Do not combine with exact history counts, a scoped history token or Web default in this release.

## As built — 2026-12-08 (Orca session `fe168f21`), Tasks 1 and 2 landed, defaults untouched

Both tasks are implemented; nothing is enabled by default. What differs from the text above, and why:

- **The switch is a setting, not a boot flag.** `orchestrationSettings.membershipIndex` (absent: off), added to both
  schema copies (`src/control/orchestration.ts`, `src/control/webProtocol.ts`), the CLI flag list, the descriptor row and
  the frozen CLI-registry oracle. An environment variable was the first plan and cannot work: `src/service/config.ts`
  `CAPTURED_ENV` admits only absolute paths and throws `service-path-not-absolute` for anything else, so an installed
  service could never carry an `on`. A setting also survives `orca panel install` regenerating `service.env`, and it is
  what `readOrchestrationSettings` already hands the pump for `recordPrune`.
- **One turn per pass, not a timer of its own.** `membershipStep` (`src/panel/orchestrationPump.ts`) runs inside
  `withAdmission`, after the projection pass, and calls `advanceGroupMembership` once. The setting is re-read on every
  pass (`ControlRuntime.membershipIndexEnabled`), so turning it off stops the writer without a restart. A refusal is
  written once per CHANGE of reason (the `flowFailure` shape, not `autoConfirmStep`'s every-pass shape) and a store
  closed mid-pass is written and swallowed rather than rejecting the pump's promise.
- **The read side reads the same setting once at boot** (`server.ts` `controlReads.openMembershipRead`), so the route
  and the pump cannot disagree about being on.
- **Health reports the projection's state** (`derived.membership`, optional; absent when no object was ever installed),
  because "ready" and "silently on the legacy path" are otherwise indistinguishable from the outside.
- **Not done here, and still required before any Web default**: the route is not the Web client's source (it polls
  `/summary`), so `#646e` needs the history surfaces, the counts projection and a browser/write-storm exercise. This
  slice only makes the accelerator real enough to be measured and switched off again.

Criteria: `tests/panel/membershipIndexPump.test.ts` (9) and one arm in `tests/panel/panelHealth.test.ts`. Mutants seen
red, each on its own criteria, in a `git clone --local` copy: pump ignores the setting (2), reader ignores dirty keys
(1), apply drops the stored field (2), an unreadable setting counts as on (1), the refusal line is written every pass
(1). A drain loop in the criteria was first unbounded and hung under the "apply drops the field" mutant; it is now
bounded at 64 turns and fails by name.
