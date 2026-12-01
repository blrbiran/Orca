# The delivery order is agreed at consensus and the split is checked against it (#548, with #501's edge half and #516a)

Status: draft for independent review, session `eea3b4cf`, 2026-12-01. Written against Orca `main` at `cb87ea06`
(`perf(control): the per-tick group passes read only the groups they could act on (#541)`); every `file:line` below was
read at that commit. Nothing here is implemented.
Inputs: brainstorm `2026-12-01-delivery-graph-source-of-truth-brainstorm.md` (option A); tester #548, #501, #516
(`orca_archived_files/issue-20261023.md`); #542 design `2026-12-01-final-answers-reach-criteria-design.md`, Revision 2 and
its review (the *closing round*).

Human rulings (2026-12-01, session `eea3b4cf`, 「按你的建议走」 on the brainstorm's three questions):
1. Option A: the clarify call outputs a structured delivery order next to the criteria; the requirement document renders
   it as a short "Delivery order" section; `requirement show` and the accept view show it, with **no** forced
   `--graph-checked` acknowledgement.
2. A requirement that states no order produces "no stated order"; the split is then free (no extra question).
3. A split whose graph does not match the frozen order is handed back automatically, with a reason naming the edge, within
   the existing retry budget; when the budget is spent the person sees the named edge and the existing `revise` exit.

## 1. The defect, read from code

The only delivery graph Orca holds is the split's own claim, `output.deliveryGraph` (`requirementSchemas.ts:124-133`).
`deliveryGraphProblems` (`requirementSplit.ts:756-846`) takes that output and nothing else, so every check is the draft
against itself: unit membership (`:762-770`), task edges inside the unit graph's closure (`:774-784`, #551), no edge inside
an `independent` group (`:786-793`, `:809-815`), wave k reaches wave k-1 (`:816-824`, skipped for the first group at
`:817`), unit order reflected in task order (`:826-837`). A model that drops an edge from **both** its unit graph and its
tasks is self-consistent and passes (#548: six layers became four, `reasons: []`; #501: "after both" lost). An extra edge
between units the person called parallel passes when the split's own `independent` omits them (#516a). The requirement's
order exists only as prose in the document the split is shown (`requirementCalls.ts:558`), and code cannot read prose.

## 2. Where the order is produced: every round, frozen by consensus

Consensus is taken by Orca over an existing round, with no call: `requirement consensus` and `answer --finish` both reach
`closeClarification` (`requirementCommands.ts:412-426`, `:435-447`), which records `consensus.roundNo` and queues draft 1.
The understanding the split and the document then use is **the latest chain round that has a result** — the criteria
(`requirementCalls.ts:510-511`, `:522`; multi `:468-469`) and the document (`requirementDocument.ts:43-44`, `:57-58`).
Because any round can become that round (a frontier-empty round, a capped round, a `--finish`, or #542's closing round),
**every requirement-host clarify round outputs a delivery order**, and the order in force is that same round's: one
source for criteria and order, by construction.

"Frozen" needs no new record: after consensus no round is written (`clarify-more` refuses, `requirementCommands.ts:322`);
`requirement revise` withdraws the consensus and marks the draft `requirement-revised` (`:372-375`); `requirement resplit`
copies the rounds (`requirementResplit.ts:77`). Rejected alternative — a copy on `consensus`: a second store of the same
fact, four strict mirrors, and a way for the two to disagree.

**Composition with #542.** The closing round is an ordinary round (R2.1) with zero question/glossary/ADR caps (R2.2); it
outputs a delivery order like any round, and the person's `--finish` on it makes it the latest round with a result, so its
order is the one frozen. The tester's #542 case ("keep Layer 4 parallel") *is* a delivery-order answer, so the closing note
(R2.2 and its review item 1) gains the words "and the delivery order": *"Rewrite the statement, acceptance criteria and
delivery order so that they agree with every answer …"*. Whichever of #542 and #548 lands second makes that edit.

## 3. Schema

Model output (clarify instruction v5, §4), a **required** key, nullable:

```
"deliveryOrder": null | { "units": [ { "key": short key unique in this answer, "name": the unit as the requirement names it,
                                       "after": [ keys of units this one must follow ] } ],
                          "independent": [ [ key, key, ... ] ] }
```

Code numbers units as it numbers questions (`requirementClarify.ts:162-168`): the i-th unit is `U<i>`, `after` and
`independent` are rewritten to ids. Stored on the round's result as
`deliveryOrder: z.union([z.null(), deliveryOrderSchema]).optional()` in `clarifyResultSchema` (`requirementSchemas.ts:56-63`),
with `deliveryOrderSchema = { units: [{ id: /^U[1-9]\d*$/, name: nonempty, after: [id] }] (1..20), independent: [[id] (min 2)] }`,
`.strict()` at every level. **Absent** = a round written before v5 (or a multi group's, §8); **null** = "no stated order".
`webProtocol.ts` imports `roundBodySchema` itself (`:7`, `:2040`), so only `web/src/controlTypes.ts` `ClarifyResultV1`
(`:269-280`) gains the hand-mirrored optional field.

Classifier (`classifyClarifyOutput`, `requirementClarify.ts:140-174`), new option `deliveryOrder: true` passed only by the
requirement host (`recordClarify`, `requirementCalls.ts:344`). Each failure is an ordinary invalid output under the existing
retry budget (`:354-356`): `delivery-order-duplicate-key`, `delivery-order-unknown-unit:<key>`, `delivery-order-cycle:<key>`,
`delivery-order-independent-ordered:<a>:<b>` (two units of one group ordered through the `after` **closure**). `units: []`
is folded to `null` (as `withoutEmptyDeliveryGraph`, `requirementSplit.ts:364-371`). Without the option the strict
`clarifyOutputSchema` (`:105-114`) is unchanged, so the flow host and feedback intake still refuse the key.

Rule 1 rebuttal ("a key the model must always write costs output on every round; only ask at consensus"): there is no
consensus call to ask in (§2), and an optional key lets a model skip it silently — exactly #548's failure shape. Required
and nullable makes "no stated order" an explicit, rendered claim the person can read and correct.

## 4. Instruction versions and prompt bytes

- New `CLARIFY_PROMPT_HEAD_V5` ("… instruction version 5.") and `CLARIFY_INSTRUCTION_V5` = `CLARIFY_INSTRUCTION_V3`
  (`requirementClarify.ts:18-70`, whose head already reads version 4, `:6`) with that head, one rule paragraph and the
  answer line for `deliveryOrder`. The rule: *"When the idea or an answer states an order of delivery — named units or
  layers, one after another, or units that may run in parallel — write it in `deliveryOrder`: one unit per named unit,
  `after` the units it must follow as stated, `independent` the groups stated to run in parallel; it replaces the previous
  one. When nothing states an order, write null; do not invent one."*
- `CLARIFY_JSON_SCHEMA_V5` = `CLARIFY_JSON_SCHEMA` (`:94-102`) plus the required `deliveryOrder` (`type: ["object","null"]`,
  the shape `finalVerification` already uses, `requirementSplit.ts:306`). `CLARIFY_HANDLER.prepare`
  (`requirementCalls.ts:425`) sends it for the single-directory frame only.
- `REQUIREMENT_FRAME` (`clarifyHost.ts:34`) points at V5. **Unchanged bytes:** `CLARIFY_PROMPT_HEAD`, `CLARIFY_INSTRUCTION_V3`,
  `CLARIFY_INSTRUCTION_MULTI_V1` (`:77-80`), `CLARIFY_JSON_SCHEMA`, the flow host (`clarifyHost.ts:68-131`) and the feedback
  host (`flow/feedback/host.ts:25-26`, `intake.ts:382`), which share the old head and schema.
- Rounds store no prompt; a retry rebuilds it at prepare. A round whose call was sent with v4 before the upgrade comes back
  without the key and is invalid once (`schema:deliveryOrder`), then retried with v5 — one retry, only for calls in flight
  across the upgrade, and loud (Rule 12) rather than a silent "absent".
- Split: `SPLIT_INSTRUCTION_V10` = V9 (`requirementSplit.ts:200-203`) with head v10 plus `DELIVERY_ORDER_RULE`: *"When the
  requirement document has a Delivery order section, `deliveryGraph` is required: name each of its units by id (U1, U2, …)
  as `units[].unit`, give each at least one task, make every task of a unit wait (directly or through other tasks) for every
  task of each unit it follows, and add no dependency, direct or through other tasks, between units it calls independent.
  You may add units of your own for work the section does not name."* The split schema is unchanged (V9's, `:298-309`).
  The v9-only branches at `:977` (standing feedback) and `:984` (hand-back carries `deliveryGraph`) also take v10.
  `SPLIT_INSTRUCTION_V5..V9` keep their bytes.

## 5. What "match" means

Input: the frozen order `O` (units `U1..Un`, `after` edges, `independent` groups) and the draft's `output`. A unit of `O`
is mapped to the split by **name equality on id**: the split unit whose `unit` is `U<i>`. The split may refine a unit into
several tasks (a unit already holds `taskIds`) and may add units `O` does not name; it may not drop or rename one.

`deliveryOrderProblems(output, O)` (new, beside `deliveryGraphProblems`; Rule 5, code only), in order:
1. `O` absent or null ⇒ `[]` — today's behaviour exactly (ruling 2; old requirements).
2. `output.deliveryGraph` absent ⇒ `delivery-order-graph-missing`, nothing else.
3. Each `U<i>` with no split unit, or one with no task ⇒ `delivery-order-unit-missing:U<i>`.
4. Each edge `U<a> after U<b>` of `O`: every task of `U<a>` must reach every task of `U<b>` through the explicit task
   `dependsOn` **closure** (`reachableDependencies`, `:745-754`), else **one** reason per edge
   `delivery-order-missing:U<b>:U<a>` (before:after). Checking direct edges of `O` suffices: if every unit holds a task,
   satisfying `a→b` and `b→c` makes every `c` task reach every `a` task, so the transitive order of `O` is contained.
5. Each pair `{U<a>, U<b>}` of one `independent` group: no task of either reaches a task of the other (explicit closure)
   ⇒ else `delivery-order-extra:U<a>:U<b>` (ids sorted); after `buildGraph`, the same with explicit ∪ implicit
   write-set edges (beside `delivery-graph-scheduled-order`, `:921-939`) ⇒ `delivery-order-serialized:U<a>:U<b>`.

Two units unordered in `O` and **not** in one `independent` group are free: the split may order them. That is deliberately
containment, not equality — equality would forbid an implementation edge the person never ruled on, and every tester case
is either a missing edge (#548, #501) or an edge between units declared parallel (#516a), both caught. Rule 1 rebuttal
("the split may then serialize what the person meant as parallel without saying so"): what the person did not say is not
in `O` and cannot be checked by code; the rendered section (§6) is where the person sees that it is not there.

Composition with the existing checks: they all still run and still keep the draft self-consistent; steps 2-4 run where
`deliveryGraphProblems` runs (`:902-904`), so their reasons go out in the same hand-back; step 5's serialized half runs
after `buildGraph`. #551's closure in `delivery-graph-edge` is unaffected: a split meeting `U1→U3` through `U2` passes both.
The first-wave skip (`:817`) stays; with an order in `O` the #548 shape is caught by step 4 (`delivery-order-missing:U1:U2`,
`…:U3:U4`). `explainSplitReason` (`:1072-1076`) gains a `delivery-order-` branch, one meaning per code. It sees only the
code, not `O`, so the meaning names the ids and points at "the Delivery order section of the requirement document".

`validateSplitDraft` (`:848`) takes `deliveryOrder` as input; `evaluateSplit` passes the latest round's (`requirementCalls.ts:510-522`).
The person's draft edits re-validate through `evaluateSplit` (`requirementDraftEdit.ts:171-172`), so an `apply-parallel`
or `drop-path` that breaks `O` is refused as `draft-edit-invalid:delivery-order-…`.

## 6. What the person reads

- **Document** (`renderRequirementDocument`): a `## Delivery order` section after the acceptance criteria, from the latest
  round with a result: one line per unit (`- U2: <name> — after U1`), then `- in parallel: U2, U3` per group. `null` renders
  "(no stated order: the split may order the work freely)". An **absent** key renders no section, so documents of rounds
  written before v5 are byte-identical. `WORDS` en/zh (`requirementDocument.ts:5-16`) gain the heading and the null line.
- `requirement show` prints the view's `document` (`controlViews.ts:2191-2193`, `:2208`; `reads.ts:409`), and the panel's
  accept view shows the same document, so both carry the section with no new view field and no acknowledgement flag
  (ruling 1). The frozen document (`requirementCommands.ts:525`) carries it into the repository export.
- **Dropped order line** (code, Rule 12): when the latest chain round's order is `null` and an earlier chain round's was an
  object, `requirement show` and `group brief` print `delivery order: round N stated one, round M (latest) states none —
  the split will be free; answer or revise if the order still holds`.
- Hand-back reasons are already printed per draft with their meanings (`reads.ts:379`); an exhausted draft already names
  `requirement revise` (`reads.ts:361-370`, `split-validation-exhausted`, `requirementCalls.ts:544`). No new exit.

## 7. Cost

Clarify: every single-directory requirement round's output grows by one object (null when nothing is stated). Split: one
rule in the prompt; a mismatch spends at most the existing `MAX_AUTO_RETRIES` (2) split calls (`requirementCalls.ts:536-541`).
No figure is given here: the growth is to be read from the usage records of the first paid dogfood (Rule 14). The spend
it avoids is the tester's: a full group run (#548) before review finds the order wrong.

## 8. Multi-directory requirements

Out of this slice. A multi group's split has no `deliveryGraph` (`multiSplitOutputSchema`, `requirementSchemas.ts:151-152`;
`requirementCalls.ts:554-556`), so a frozen order could be rendered but never checked — a section that looks enforced and
is not. Multi groups keep `CLARIFY_INSTRUCTION_MULTI_V1`, no `deliveryOrder` key, no section. Named for a later slice
(multi split v7 with a `deliveryGraph`, then the same check).

## 9. Acceptance criteria

Each is a test that must be seen red under the named mutation (Rule 9), mutations in a `git clone --local` copy.

1. A v5 round's valid output is stored with ids `U1..Un`, `after`/`independent` rewritten to ids. Mutation: store the
   model's keys ⇒ red.
2. The classifier refuses a duplicate key, an unknown key, a cycle, and two units of one `independent` group ordered
   **through a third** (A→B→C, `{A,C}`), each with its own reason, through `recordClarify` (retry queued). Mutations: drop
   the cycle check ⇒ red; check independence on direct `after` only ⇒ red on the A→B→C case.
3. On the requirement host an output without `deliveryOrder` is invalid; the flow-host and feedback classifiers still
   refuse an output **with** it. Mutations: make the key optional for the requirement host ⇒ red; pass the option to every
   host ⇒ red.
4. Goldens: `CLARIFY_INSTRUCTION_V3`, `_MULTI_V1`, `CLARIFY_JSON_SCHEMA`, a flow-host and a feedback-host prompt,
   `SPLIT_INSTRUCTION_V5..V9`, multi V5/V6 are byte-identical; a single-directory round prompt starts with the v5 head and a
   multi round's with the v4 head. Mutation: route the multi frame to V5 ⇒ red.
5. Document: an object renders the section after the criteria; `null` renders the no-order line; an absent key renders a
   document byte-identical to today's golden. Mutation: render from the first round that has an order instead of the latest
   (fixture: round 1 orders U1→U2, round 2 makes them parallel) ⇒ red.
6. The split is checked against the order of the latest chain round **with a result**: consensus over a `failed` latest
   round uses the previous round's order. Mutation: read the round named by `consensus.roundNo` ⇒ red (it has no result).
7. #548 regression: the tester's `rb2` `deliveryGraph` and tasks verbatim, against a six-layer `O` written from the
   requirement, return `delivery-order-missing:U1:U2` and `delivery-order-missing:U3:U4`; the `rb` (six-layer) split passes
   with no `delivery-order-` reason. Mutation: remove step 4 ⇒ red.
8. Closure: `O` has `U1→U3`; the split's U3 tasks reach U1 only through a U2 task ⇒ no reason. Mutation: direct
   `dependsOn` instead of the closure ⇒ red.
9. Independence: `O` groups `{U2,U3}`; a task edge U3→U2 ⇒ `delivery-order-extra:U2:U3`; an overlapping target path
   instead ⇒ `delivery-order-serialized:U2:U3`; U2, U3 unordered in `O` and **not** grouped, split orders them ⇒ no reason.
   Mutations: treat every unordered pair as independent ⇒ red on the free case; ignore implicit edges ⇒ red.
10. Coverage: `O`'s U4 missing from the split ⇒ `delivery-order-unit-missing:U4`; no `deliveryGraph` ⇒
    `delivery-order-graph-missing`; an extra split unit `setup` ⇒ no reason. Mutation: require the unit sets equal ⇒ red.
11. No stated order and old rounds: with `deliveryOrder: null`, and with the key absent, `validateSplitDraft` returns
    exactly today's reasons on the existing split fixtures. Mutation: treat `null` as an empty `O` that requires a graph ⇒ red.
12. Hand-back: a mismatching draft goes `invalid`, the next is queued with `autoRetry + 1`, and its v10 prompt's
    `earlier-draft` block carries `deliveryGraph` and the reason **with** its meaning; after the budget the draft is `failed`
    `split-validation-exhausted` and `requirement show` prints the reason, its meaning and the `revise` line. Mutations:
    `explainSplitReason` returns null for `delivery-order-` ⇒ red; leave v10 out of the `:984` branch ⇒ red.
13. A draft edit (`apply-parallel --all`) that drops an edge `O` needs is refused `draft-edit-invalid:delivery-order-missing:…`.
    Mutation: `evaluateSplit` passes no order ⇒ red.
14. With #542 landed: a closing round's output carries an order, and `--finish` on it makes the split check against the
    closing round's order (fixture: round n has U3→U4, the closing round puts them in parallel). Mutation: read the order
    from the latest round that asked questions ⇒ red.
15. The dropped-order line prints when the latest chain round is `null` after an object, and not when only a **superseded**
    round had one. Mutation: scan all rounds instead of the chain ⇒ red.
16. A multi group's split never reports a `delivery-order-` reason and its clarify output schema has no `deliveryOrder`.

## 10. Out of scope

- Multi-directory requirements (§8).
- The flow host's clarify kind and feedback intake (their own frames and classifiers; no split behind them).
- The split's self-consistency without a frozen order: #548 criterion 2 (`delivery-graph-independent-not-a-layer`), the
  first-wave skip at `requirementSplit.ts:817`, and #501's "compare declared waves with `buildGraph().layers`". Ruling 2
  makes a split with no stated order free; with an order, §5 replaces them.
- Judging whether a unit's tasks do the unit's work (prose; Rule 5). A split can satisfy `O` with a hollow unit.
- `finalVerification` in `O` (the split's existing field and check stay as they are).
- #516b (review-fix tasks for plan-level not-met) and #547.
- Asking a clarifying question when no order is stated (ruling 2).

## 11. Open questions for review

1. Required-nullable `deliveryOrder` as `type: ["object","null"]` in the clarify response schema has not been exercised
   on both agents (claude, codex); the first paid round must show it accepted, or the fold of §3 must also take a missing key.
2. Unit cap of 20 is a guess at a bound, not a measured one; a requirement naming more is refused and retried.
3. Whether `independent` groups in `O` should also be required to appear as the split's `independent` (today they need not:
   §5 checks the tasks directly).

## Review round 1 — 2026-12-01, independent reviewer against `f1755fb2` (binding; folded in by session `eea3b4cf`)

Verdict "ready with amendments". All adopted; where they touch the text above, this section wins.

- **A1 — the next round sees the order.** `earlierRounds` (`requirementClarify.ts:182-193`) projects the earlier rounds the
  model reads; it gains the round's `deliveryOrder` **only when the key is present** (multi-directory, flow and v4 rounds
  keep their bytes), and V5's `rounds` description line says so. Without it every round, including #542's zero-question
  closing round, re-derives the order from prose.
- **A2 — gated by frame.** The `deliveryOrder` option in `recordClarify` is derived from the same frame value that picks V5
  and the V5 schema (`clarifyHost.ts:47`), so a multi-directory round is never asked for, nor refused for lacking, the key.
  #542's closing note gains "and the delivery order" in the single-directory frame only.
- **A3 — one wave check.** When the consensus round states an order, the §5 order check **replaces** the #501
  `delivery-graph-layer` wave check (`requirementSplit.ts:816-824`); without an order the #501 check runs as today. v10's
  rule tells the model not to copy the requirement's parallel groups into `independent`.
- **A4 — schema spelling.** The key is sent as `anyOf: [{object…}, {type: "null"}]` (the shape codex already receives for
  optional objects via `strictSingleCallSchema`), required, so `stripOptionalNulls` keeps an explicit null. Claude's
  acceptance of it is unmeasured (open question 1 stands).
- **A5 — no fixture migration (controller simplification).** The schema sent to the model requires the key; Orca's
  classifier treats an **absent** key exactly as `null` ("no stated order"). The 131 existing clarify fixtures therefore
  stay valid, and no criterion is rewritten for this.
- **A6** — v10's rule reads "when the requirement's Delivery order section lists units" (the `null` line is a section too).
- **A7 — criterion 7's fixture** is written from the tester's actual requirement text (units as the requirement names
  them, with a written relabel table to U-ids), and the expected reasons are computed from that order; the
  every-task-reaches-every-task reading must accept the tester's correct `rb` split, asserted alongside.
- **A8** — criterion 12 gets a mutation for the standing-feedback branch (`requirementSplit.ts:977`) as well as `:984`;
  `instructionVersion` widens to v10; `HEADS` (`tests/control/fixtures/requirementHarness.ts:39`) gains the v5 clarify and
  v10 split heads.
- **A9** — criterion 16's mutation: "pass the option for a multi-directory group in `recordClarify`".
- **A10** — new criteria: the `rounds` block carries the previous order (mutation: drop it ⇒ red; multi and flow prompt
  bytes unchanged, goldens); the multi-directory closing-note golden is unchanged by #548.
- **Serialized reason text** names the way out when two parallel units must write one file: an integration unit after
  both (otherwise the only exit is `revise`).
- **In-flight calls**: a clarify round already at its retry limit when this ships fails instead of retrying; criterion 11
  uses fixtures without a `deliveryGraph`.
- **Sequencing**: implemented after #542 lands on main (same files).
