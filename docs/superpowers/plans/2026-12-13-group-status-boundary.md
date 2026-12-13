# Request-local Group Attention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Classify a group's attention once from its existing rules without scanning previous groups' steps or publishing a failed group's partial steps.

**Architecture:** Use one per-group accumulator behind `readControlOverview` and `groupNeedsYou`. Reuse the same keyed row construction for global rows, and keep aggregate sorting and V1 validation at the existing response boundary.

**Tech Stack:** TypeScript, Vitest, Node 22, SQLite, existing private control socket and panel fixtures.

**Spec:** `docs/superpowers/specs/2026-12-13-group-status-boundary-design.md`, including independent review disposition.

## Global Constraints

No schema, writer, public wire, production configuration, pin or SQLite snapshot boundary change. No per-request cross-check against a second implementation. Use the exact S14 override. No unsafe state cleanup or real provider. The optional runs index is a separate qualification and is not part of this product change.

## Review Focus

1. An owned recovery row emitted before a malformed cap observation throws must disappear without removing unrelated or global rows; `awaitingConfirm` still comes from the independent draft reader.
2. A valid stored integration block with an empty reason must still fail final overview and decorated health validation, not become a per-group issue or a normal false-attention value.
3. Stable keys and repeated-key OR of `ownerRequired` are distinct from group-local rollback; exercise existing deduplication witnesses and keep explicit absent/false/true checks.
4. The unchanged delta must return an empty group/step/issue shape and avoid global recovery/latch work. The existing delta/reset/open and malformed-history probes stay in the gate.
5. Both classification and cleanup must avoid foreign-group steps as visible groups grow. Do not use a duration threshold to prove this property.

### Task 1: Publish group attention atomically within the overview response

**Files:** `src/panel/controlOverview.ts`; `tests/panel/controlWorkHealth.test.ts` (extend the socket fixture cases); existing `tests/panel/controlOverviewApi.test.ts`, `tests/panel/controlOverview.test.ts` and `tests/panel/membershipReadMode.test.ts` for regression.

**Interfaces:** Preserve `groupNeedsYou`, `withNeedsYouFromOverview`, `readControlOverview`, `OverviewStepV1` and socket route shapes. Inside `controlOverview.ts`, add `collectGroupAttention(store: ControlStore, source: Source, confirmDefaults: ImportDefaults | null | undefined): { needsYou: boolean; steps: OverviewStepV1[] }`. Keep the typed `Add` callback and current source/error handling.

- [ ] Build an isolated late-failure socket fixture with healthy, archived and malformed-cap groups and an ownerless blocker. First read the group successfully, then corrupt the stored group cap with its blocker present. Assert the owned step exists before, none remain for that group after, an issue still names that group and repo, and healthy/global rows stay unchanged. Check the failing draft's `needsYou` is absent but `awaitingConfirm` is `limited`.
- [ ] Add the independent whole-response empty-integration-reason socket witness. Check a nonempty reason produces the expected overview step and health; corrupt it to the empty string, assert both routes refuse and direct `groupNeedsYou` still reports `true`. No per-group-schema fallback.
- [ ] Add a real synchronous `readControlOverview` work witness: eight drafts each have one owned blocker with distinct stable keys; one late-failing draft emits one before throwing. Count iteration of actual step maps, not all maps or final sorting, with scoped/restored test instrumentation. Assert successful classification is bounded by twice the output row count and that failure cleanup does not walk a prefix of other groups' steps. Check all emitted keys and true/false/unknown examples so an empty step collection cannot pass. Confirm old-code RED on the work bound and characterization assertions still pass using Node 22 `vitest run tests/panel/controlWorkHealth.test.ts` limited to the new names.
- [ ] Build each group's rows in one local keyed accumulator; use the existing key, final row fields and owner-required OR. In `groupNeedsYou` use `collectGroupAttention` only after non-null source; do not skip subsequent rules just because one already requires attention. In the full overview append only after full collection and preserve repo/issue fields on throw. Keep global accumulation separate with the same key builder. Finish with the unchanged final response parse and sort.
- [ ] Re-run the focused files unfiltered. Use a disposable `git clone --local` to prove the prefix traversal and premature publication mutations fail by assertion; restore and verify both diff byte counts. Run the import gate and Node 22/S14 `npm test -- --base <frozen parent before product changes> --maxWorkers=2 --force --cache=false --fsModuleCache=false` on the candidate and actual merged revision; record the exact exits and scope. Commit after independent code review and fast-forward only when the candidate gate qualifies.
