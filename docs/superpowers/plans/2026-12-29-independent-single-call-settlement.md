# Independent Single-Call Settlement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let legitimate single-call grant accounting proceed without treating malformed optional observed usage as money or hiding the run.

**Architecture:** Derive independent typed options from already-loaded run facts; use validated amounts and optional floor evidence in admission, receipts and read projections. Preserve existing wire and storage shapes and command-level authority.

**Tech Stack:** TypeScript, SQLite, Zod, Vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-28-recovery-and-reclaim-diagnostics-design.md`, Correction #822 and its independent review disposition.

## Global Constraints

No database migration, extra list SQL or provider run. Keep existing run identity, stop, usage watermark, owner threshold (250,000 non-flow tokens), flow grant exception, automatic unmetered behavior, and review retry strategy. Append named spec corrections and use isolated fixtures. Work session `a3636ab9`, base `4b98804ba`.

## Review Focus

Malformed positive evidence in the old summary; malformed non-token amount without a quote; current no-option response with no old summary charge; valid zero incremental floor and missing floor; an otherwise-unreadable run is not made readable by removing optional evidence.

### Task 1: Settle by independent options

**Files:** `src/control/singleCall.ts`, `src/control/singleCallSettlement.ts`, `src/control/usageSettlementSchema.ts`, `src/panel/controlViews.ts`, `src/flow/spend.ts`, `web/src/RequirementsPanel.tsx`; tests `tests/control/{singleCallDeadEnds,observedFloorSettlement}.test.ts`, `web/tests/requirementsChargeRetry.test.tsx`.

**Interface:** Decode optional floor as missing/invalid/valid from `unknown`. `singleCallSettlementQuote(run)` produces block, decoded evidence, grant result with validated work/handoff shapes and owner requirement, and an independent observed result with total, increment, or a refusal. `runRetryCommand` and the recovery note consume the result of the same derivation. Keep the current detail wire shape `{grantTokens, floor}` and the old summary schema. No grant receipt may contain unvalidated floor evidence.

- [ ] Replace the superseded malformed-floor test: same blocked run, floor `{tokens:500,extra:true}`, floor refused unchanged, large agent grant refused, owner grant charges exactly 600,000 once and clears unknown with a valid `usageLowerBound:null` receipt. Report the usable owner command before the operation. Verify the raw malformed evidence is preserved and the run can be read after settlement. Add malformed-floor small-agent case to the existing small-grant fixture.
- [ ] Cover missing floor, invalid non-token grant amount, and zero floor increment. Use the clarify/read fixture to assert a negative/extra-key floor never appears in summary or detail, while the valid grant remains. Add a Web case for a current explicit no-method detail, with no old charge key, which renders no plain retry. Keep unrelated run-validation and legacy fallback controls.
- [ ] Run the changed tests against the baseline and observe each failing outcome before implementation. Use `TMPDIR=/tmp npm test -- tests/control/singleCallDeadEnds.test.ts tests/control/observedFloorSettlement.test.ts` and `(cd web && ../node_modules/.bin/vitest run tests/requirementsChargeRetry.test.tsx)` with output captured separately.
- [ ] Implement the pure option calculation; use both amounts fully parsed for grant and current floor operands for observed settlement. Keep mandatory guards, select only the requested method, and write the validated receipt in the existing transaction. Normalize optional observation on the persisted read projection without discarding the source field. Generate recovery next/note once per row; project a current detail even if the legacy charge is absent. Only fall back to the legacy response when the current detail is absent. Let the flow grant display use the validated projection without introducing a flow floor action.
- [ ] Re-run the changed tests; cover any neighboring use of run views with the existing `readDegrade`, `readBudgets`, `flowCallSettlement`, CLI refusal and usage evidence suites. Demonstrate the independent failures for unconditional floor rejection, bypassed validation of an amount, unchecked receipt/display and plain retry on a current no-method response where not already witnessed by baseline RED.
- [ ] Run the affected gate using a build of the exact pinned ccloop and a base earlier than the patch. Directly run gate-deferred non-release-only files and name release-only omissions. Independent code and React review before commit/integration. Fast-forward only after the gate is read; re-run the affected gate from a clean local clone of the integrated tree before publication.
