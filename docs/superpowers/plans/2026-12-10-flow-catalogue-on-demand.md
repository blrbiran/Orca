# Flow Catalogue On Demand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate catalogue subprocesses from flow passes that do not use the installation catalogue.

**Architecture:** The kernel resolves the ordered catalogue for fresh starts with declared roles. Only roleless work asks for the live default when opening its child. The panel supplies the on-demand read, reports failed reads without reusing stale results, and no longer gates the whole pump on it. The profile and dispatch authorization paths remain independent.

**Tech Stack:** TypeScript, Vitest, ccloop control CLI at the installed pin.

**Spec:** `docs/superpowers/specs/2026-12-07-four-repository-refactor-master-design.md` §9.17.H, after independent review.

## Global Constraints

No cross-repo/wire/store changes, interval tuning, TTL, cached answers, or revised launch checks. Keep all test data private under relocated paths. Existing assertions that encode eager refresh or an idle outage witness may change under the operator's explicit this-round test ruling; preserve unrelated checks and each real dedup/recovery witness. Mutation outside the topic worktree only in a local clone. Use the affected gate, not the release suite.

## Review Focus

1. Cold explicit/scheduled start must not rely on a primed catalogue; an exact replay does not list a second time.
2. Existing child progress and unrelated Flow work continue when no catalogue is needed.
3. Roleless work selects current default, and its retry after a catalogue failure must not open two children or charge the pool twice.
4. Scheduled starts distinguish peer outage (interrupted, retry) from genuine no matching role (a refusal).
5. Healthy demand clears outage deduplication; no idle subprocess is needed to prove recovery.

### Task 1: Move the read to the two existing consumers

**Files:** `src/flow/{kernelBase,kernel,refusal,flowCommands}.ts`, `src/flow/kinds/{registry,work}.ts`, `src/panel/{flowAssembly,orchestrationPump}.ts`; add criteria in `tests/flow/flowPassFailureOnce.test.ts` and `tests/flow/flowCatalogueDemand.test.ts`. Remove obsolete refresh priming and spy wiring at the direct test callers enumerated by `git grep refreshAgents -- tests`.

**Interfaces:** Change `FlowDeps.agents()` to `ReadonlyArray<AgentCandidate> | Promise<ReadonlyArray<AgentCandidate>>`; `KindContext.agents?()` uses the same sync/async shape for its existing narrower `{ agent, model }` rows. `PanelFlow` exposes only `deps`. `FlowCatalogueUnavailable extends Error` carries the diagnostic, not a `FlowRefusal` or `ControlError`; explicit flow command handling maps it to the existing `flow-profiles-unresolved` refusal, whereas the scheduler retains its `starting` fire for retry.

- [ ] Add idle count (zero on three completed passes), clean demand and deduplicated outage/recovery criteria on an assembled private port. Add a real kernel fixture proving first role lookup awaits the current entries and replay does not read; prove a no-role start alone does not list. For roleless work, inject a one-read failure then a new default, verify no child opened during the failed selection and one matching child and one draw after recovery; a work step with a frozen explicit role does not list during advancement.
- [ ] Run new tests against the pre-change implementation and observe missing demand/idle subprocess assertions fail. Do not replace the historical outage witness with a `listAgents` stub that never reaches the production assembly.
- [ ] Implement async `resolveRoles` only for nonempty roles; await it from `startFlowRun` after replay, before writes. Await the existing work fallback at its existing preparation point (draw and base copies are keyed by the same execution, already replay-safe). Never introduce a second readiness predicate. Use `input.port.listAgents()` in `createPanelFlow` to supply the order and defaults, deduplicate its named diagnostics per assembly, clear only on successful demand. Keep flow-pump logging for actual advance failures and its schedule/confirm/start/wakes ordering. No change to child confirmation or ccloop authorization.
- [ ] Re-run the new criteria and touched old criteria; add a targeted real-pin E2E run with only fake agents. Observe regressions from reintroducing eager reads or substituting a frozen/empty catalogue in a clone. Verify `npm test -- --base <frozen-base>` plus `node scripts/check-imports.mjs`, then have the patch reviewed. Compare idle call count and Flow caller count with the named baseline; do not interpret summed calls as elapsed time.
- [ ] Commit on the topic and use `merge --ff-only` only from a clean, still-ancestral main after the combination gate. Re-run affected and imports on the landed product tree. Record deferred and skipped cases explicitly.
