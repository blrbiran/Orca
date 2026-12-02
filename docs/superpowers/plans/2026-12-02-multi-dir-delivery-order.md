# Plan: multi-directory delivery order (#548 remainder)

Spec: `docs/superpowers/specs/2026-12-02-multi-dir-delivery-order-design.md` with its Revision 1 (which wins).
Author: Claude Opus 5.5, Orca session `b1bc857e` (subagent), 2026-12-02, on `main` at `de3490c8`, branch
`feat/multi-dir-delivery-order`. Mutations in a `git clone --local` copy under `/private/tmp/claude-mut-548` only.

| # | Task | Test (file) | Mutation that must turn it red |
|---|---|---|---|
| 1 | Clarify multi v2: `CLARIFY_INSTRUCTION_MULTI_V2`, `MULTI_DIR_FRAME` with `deliveryOrder: true`. Rewrite the v4-head multi test, the multiDirOverview clarify head, the closing-round comment. | `deliveryOrderClarify.test.ts` (M1, M2, M10) | `MULTI_DIR_FRAME` without `deliveryOrder` (M1, M10); frame at `CLARIFY_INSTRUCTION_V5` (M2) |
| 2 | Schema + instruction multi v7: `unit: nonempty.optional()`, `SPLIT_JSON_SCHEMA_MULTI_V7`, `SPLIT_INSTRUCTION_MULTI_V7`, `buildSplitPrompt` multi 7 default and `carries`, prepare sends `_MULTI_V7`, null fold. Rewrite multi v6 head/schema assertions. | `multiDirDeliveryOrder.test.ts` (M2, M8, W1, W2) | send `_MULTI_V6` (W1); drop MULTI_V7 from `carries` (W2); remove the null fold (M8); `unit` in `required` (M8) |
| 3 | Validation: structural `deliveryOrderProblems`/`orderUnitTasks`, `unitView`, shared `deliveryOrderSerialized`, `validateMultiSplitDraft` + `evaluateMultiSplit` pass the order, `unit-missing` → `unit-untasked` mapping and meaning. Rewrite criterion 16's test. | `multiDirDeliveryOrder.test.ts` (M3-M7) | no order passed (M3); direct `dependsOn` (M4); unqualified write sets (M5); unmapped code (M6); null as empty order (M7) |
| 4 | Gate: `npm test` (Rule 18) in the background to a file; load-suspect reds `--rerun-failed`, labelled 「重跑，不是门」. | — | — |
