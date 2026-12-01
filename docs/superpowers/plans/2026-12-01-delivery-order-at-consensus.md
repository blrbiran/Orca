# Plan: the delivery order is agreed at consensus and the split is checked against it (#548)

Session `eea3b4cf` (implementer subagent, Claude Opus 5.5), 2026-12-01, branch `feat/548-delivery-order` off `main` at
`d393ee5d`. Design: `docs/superpowers/specs/2026-12-01-delivery-order-at-consensus-design.md` — **the binding text is the
body as amended by "Review round 1"** (that section wins). #542's closing round is on `main` already, so this branch
makes the closing-note edit (spec §2, A2).

Success criterion (Rule 4): on the branch, `npm run typecheck` exits 0 and `TMPDIR=/tmp npm test` exits 0; every
mutation named below is observed red in its own `git clone --local` copy under `/tmp/claude-mut-548-<n>`.

## Readings of the binding text (Rule 1, reversible, decided here)

- **A5 over §3/§4/criterion 3a.** The classifier treats an absent `deliveryOrder` exactly as `null`, so criterion 3's
  first half ("an output without `deliveryOrder` is invalid on the requirement host") and §4's "invalid once
  (`schema:deliveryOrder`)" are superseded. A v5 round's result therefore always carries the key (`null` when absent).
- **A2: one frame value.** `REQUIREMENT_FRAME` carries `deliveryOrder: true`; the V5 schema in `prepare`, the classifier
  option in `recordClarify` and the V5 closing note in `buildClarifyPrompt` all read that one flag. The multi frame and
  the flow/feedback hosts have no flag, so their bytes and classifiers are unchanged.
- **A3.** With an order in force, `deliveryGraphProblems` skips the #501 `delivery-graph-layer` wave check; without one
  it runs as today.

## Tasks (TDD: each test written and seen red before the code)

1. **Clarify v5 (schema, classifier, prompt).** `requirementSchemas.ts`: `deliveryOrderSchema` and
   `clarifyResultSchema.deliveryOrder` (`null | order`, optional). `requirementClarify.ts`: `CLARIFY_PROMPT_HEAD_V5`,
   `CLARIFY_INSTRUCTION_V5` (V3 + rule + answer line + rounds line), `CLARIFY_JSON_SCHEMA_V5` (`anyOf` object/null,
   required, A4), classifier option `deliveryOrder` (ids `U<i>`; duplicate key, unknown key, cycle, independent-ordered
   through the closure; `units: []` and absent fold to `null`), `earlierRounds` projects `deliveryOrder` only when the key
   is present (A1), `CLOSING_NOTE_V5`. `clarifyHost.ts`: `REQUIREMENT_FRAME` → V5 + flag. `requirementCalls.ts`:
   `prepare` sends the V5 schema for the flagged frame; `recordClarify` passes the option for it.
   `web/src/controlTypes.ts` `ClarifyResultV1` mirror. Test file `tests/control/deliveryOrderClarify.test.ts`.
2. **Document.** `requirementDocument.ts` renders `## Delivery order` after the criteria from the latest round with a
   result; `null` → the no-order line; absent → no section. `WORDS` en/zh. Test file `tests/control/deliveryOrderDocument.test.ts`.
3. **Split check.** `requirementSplit.ts`: `deliveryOrderProblems(output, order)` (§5 steps 1-5a), the serialized half
   after `buildGraph`, `validateSplitDraft` input `deliveryOrder`, A3 layer-check skip, `explainSplitReason`
   `delivery-order-` branch, `SPLIT_PROMPT_HEAD_V10`/`SPLIT_INSTRUCTION_V10`/`DELIVERY_ORDER_RULE`, v10 in the
   standing-feedback and earlier-draft `deliveryGraph` branches, `instructionVersion` widened to 10 (default).
   `requirementCalls.ts` `evaluateSplit` passes the latest chain round-with-result's order. `HEADS` in
   `tests/control/fixtures/requirementHarness.ts` gains the v5 clarify and v10 split heads. Test file
   `tests/control/deliveryOrderSplit.test.ts`.
4. **Reads.** Summary field `deliveryOrderDropped: { stated, latest }` (chain positions) in `controlViews.ts`,
   `webProtocol.ts`, `controlTypes.ts`; `requirement show` and `group brief` print the dropped-order line
   (`src/commands/domains/reads.ts`). Test file `tests/commands/deliveryOrderDropped.test.ts`.

## Acceptance criteria and their mutations (spec §9 numbering, review items folded in)

| # | Test | Mutation that must turn it red |
|---|------|------|
| 1 | v5 output stored with `U1..Un`, `after`/`independent` rewritten | store the model's keys |
| 2 | duplicate key / unknown key / cycle / A→B→C with `{A,C}` refused through `recordClarify` (retry queued) | (a) drop the cycle check; (b) independence on direct `after` only |
| 3 | flow-host and feedback classifiers refuse an output with the key; absent on the requirement host stores `null` (A5) | pass the option to every host (classifier default on) |
| 4 | goldens: V3, MULTI_V1, `CLARIFY_JSON_SCHEMA`, flow and feedback prompts, split V5..V9, multi V5/V6 unchanged; single round prompt heads v5, multi v4 | route the multi frame to V5 |
| 5 | document section; `null` line; absent → byte-identical golden; latest round's order wins | render from the first round with an order |
| 6 | consensus over a `failed` latest round checks the previous round's order | read the round named by `consensus.roundNo` |
| 7 | #548 `rb2` graph+tasks (relabelled) against the six-layer order → named missing edges; the `rb` six-layer split passes | remove step 4 |
| 8 | `U1→U3` met through a U2 task → no reason | direct `dependsOn` instead of the closure |
| 9 | `{U2,U3}` explicit edge → `extra`; overlapping paths → `serialized`; unordered-ungrouped → free | (a) every unordered pair independent; (b) ignore implicit edges |
| 10 | `U4` missing → `unit-missing`; no graph → `graph-missing`; extra unit → none | require equal unit sets |
| 11 | `null` and absent → today's reasons on existing fixtures | treat `null` as an empty order needing a graph |
| 12 | hand-back: invalid → next draft queued, v10 `earlier-draft` carries `deliveryGraph` and reason with meaning; exhausted → `requirement show` prints reason, meaning and `revise` | (a) `explainSplitReason` null for `delivery-order-`; (b) v10 out of the `deliveryGraph` branch; (c) v10 out of the standing-feedback branch (A8) |
| 13 | `apply-parallel --all` that drops an order edge → `draft-edit-invalid:delivery-order-missing:…` | `evaluateSplit` passes no order |
| 14 | closing round's order is the one checked after `--finish` | read the order from the latest round that asked questions |
| 15 | dropped-order line prints for chain `object → null`, not when only a superseded round had one | scan all rounds instead of the chain |
| 16 | a multi group's clarify never asked for / refused for the key; its split never gets a `delivery-order-` reason | pass the option for a multi group in `recordClarify` (A9) |
| A1/A10 | the `rounds` block carries the previous order; multi/flow prompt bytes and the multi closing note unchanged | drop it from `earlierRounds` |
| A3 | with an order, `delivery-graph-layer` is not reported; without one it is | run the layer check regardless |

Verification: `npm run typecheck > <log> 2>&1`, `TMPDIR=/tmp npm test > <log> 2>&1` (affected gate, Rule 18), each read
back whole; its selected/skipped/deferred lines copied verbatim into the report.
