# Multi-directory requirements: the frozen delivery order is checked through each task's `unit` (#548 remainder)

Status: proposed, design only. Author: Claude Opus 5.5, Orca session `b1bc857e` (subagent), 2026-12-02. Written against
Orca `main` at `de3490c8`; every `file:line` below was read at that commit. Nothing here is implemented.
Extends `2026-12-01-delivery-order-at-consensus-design.md` and **replaces its §8** ("Multi-directory requirements: out of this
slice … named for a later slice (multi split v7 with a `deliveryGraph`, then the same check)") and its criterion 16 (a multi
group never reports a `delivery-order-` reason); that file stays as written (Rule 13).
Human ruling (relayed by the controller, 2026-12-02): **option B** — each multi-directory task carries a `unit: U<i>` label
referencing the frozen order's units, and the existing order check runs over the tasks' dependency closure; no new graph
object. Principle: overall optimum, least technical debt, as little human intervention as possible.

## 1. Problem, with evidence

- Single-directory rounds state the order: the requirement frame carries `deliveryOrder: true` and clarify v5
  (`clarifyHost.ts:38`); the classifier numbers units `U<i>` and an omitted key carries the previous chain round's order
  forward, an explicit `null` means "no stated order" (`deliveryOrderOf`, `requirementClarify.ts:156-182`).
- Multi-directory rounds do not: `MULTI_DIR_FRAME` is `CLARIFY_INSTRUCTION_MULTI_V1` with no `deliveryOrder`
  (`clarifyHost.ts:40`, chosen at `:49`), and `MULTI_V1` is v3's text (`requirementClarify.ts:77-80`). So a person who writes
  "Layer 2 after Layer 1" in a multi-directory idea gets no Delivery order section and no check.
- Even with an order, nothing could check it: the multi split output has tasks with `dependsOn` only
  (`multiSplitTaskSchema`, `requirementSchemas.ts:160-170`; `multiSplitOutputSchema`, `:171-172`), and
  `evaluateMultiSplit` calls `validateMultiSplitDraft` with no order (`requirementCalls.ts:494-495`), while the single path
  passes `deliveryOrder: latest.deliveryOrder` (`:535`).
- The check itself needs only task ids, `dependsOn` and a task→unit map: `deliveryOrderProblems`
  (`requirementSplit.ts:890-911`) reads `output.tasks[].{taskId,dependsOn}` and `deliveryGraph.units[].{unit,taskIds}`
  (`orderUnitTasks`, `:867-870`); the scheduled ("serialized") half reads the built graph (`:1011-1020`).

## 2. Design

### 2.1 Clarify: the multi frame states the order (clarify multi v2)

`CLARIFY_INSTRUCTION_MULTI_V2 = CLARIFY_INSTRUCTION_V5.replace("for one software repository", "<MULTI_V1's sentence>")` — the
same one-sentence replacement `MULTI_V1` makes on v3 (`requirementClarify.ts:77-80`), so its head reads version 5 and it
carries v5's Delivery order rule, answer line and `rounds` line (`:91-96`). `MULTI_DIR_FRAME` becomes
`{ instruction: CLARIFY_INSTRUCTION_MULTI_V2, contextName: "project-overview", deliveryOrder: true }`. Everything else follows
from the frame flag with **no new code**: prepare sends `CLARIFY_JSON_SCHEMA_V5` (`requirementCalls.ts:432-434`), the
classifier gets the option and the previous chain order (`:346-351`), the closing round uses `CLOSING_NOTE_V5`
(`requirementClarify.ts:289`, `:324`), the document renders the section from the latest round with a result
(`requirementDocument.ts:65-68`), and the dropped-order line prints (`reads.ts:332-334`).
Omission rules are therefore exactly the single-directory ones: key omitted ⇒ previous chain round's order kept; explicit
`null` or `units: []` ⇒ "no stated order"; a round written before this (multi v1) has the key absent ⇒ no order, no check.
`CLARIFY_INSTRUCTION_MULTI_V1` keeps its bytes (a call already prepared keeps its frozen envelope).

### 2.2 Split: multi instruction v7 with an optional per-task `unit`

- **Schema.** `multiSplitTaskSchema` gains `unit: deliveryUnitIdSchema.optional()` (`/^U[1-9]\d*$/`,
  `requirementSchemas.ts:61`). Optional and never defaulted, so every stored multi draft parses and hashes as before
  (`requirementDraftHash(plan, output)`, `requirementCalls.ts:498`). `SPLIT_JSON_SCHEMA_MULTI_V7` = `_V6`
  (`requirementSplit.ts:338`) plus `unit: str` in the task properties, not required — the shape `loopPlan` already has.
  Codex makes optional keys required-nullable (#358, `requirementSplit.ts:343-347`): `evaluateMultiSplit` folds a task's
  `unit: null` away before the schema, beside `withoutEmptyConflicts` (`requirementCalls.ts:473`).
- **Instruction.** `SPLIT_INSTRUCTION_MULTI_V7` = `_V6` (`:278`) with head "… instruction version 7." plus one rule after
  `PARALLEL_RULE` and one answer-line key:
  *"- When the requirement's Delivery order section lists units, give each task that does a listed unit's work `unit`: that
  unit's id (U1, U2, …). Each listed unit needs at least one task. Make every task of a unit wait (directly or through other
  tasks) for every task of each unit it follows, and add no dependency, direct or through other tasks, between units the
  section says run in parallel; Orca checks the draft against that section. A task doing work the section does not name has
  no `unit`."* — the single v10 rule's words (`SPLIT_DELIVERY_ORDER_RULE`, `:210-213`) with `unit` for `deliveryGraph`.
  `buildSplitPrompt` accepts multi `7` and defaults to it (`:1045-1048`); `carries` (`:1059`) includes `MULTI_V7`; prepare
  sends `_MULTI_V7` (`requirementCalls.ts:569`). The earlier-draft block already sends `tasks` whole (`requirementSplit.ts:1064`), so a hand-back
  shows each task's `unit` with no branch. `MULTI_V5`/`V6` keep their bytes.

### 2.3 Validation: the same function over a derived unit map

1. `deliveryOrderProblems` takes a structural input `{ tasks: {taskId, dependsOn}[]; deliveryGraph?: {units: {unit,
   taskIds}[]} }` instead of `SplitOutput` (type-only change; the single path passes the same object).
2. `unitView(output: MultiSplitOutput)` builds `deliveryGraph.units` by grouping tasks on `unit`; when **no** task has a
   `unit`, `deliveryGraph` is absent.
3. `validateMultiSplitDraft` gains `deliveryOrder?: DeliveryOrder | null` and runs
   `deliveryOrderProblems(unitView(output), order)` beside its other pre-graph reasons; `evaluateMultiSplit` passes the
   latest chain round's order (the same `latest` it already reads, `requirementCalls.ts:480-482`).
4. The serialized half (`requirementSplit.ts:1011-1020`) moves into a shared `deliveryOrderSerialized(graph, view, order)`;
   the multi validator calls it after its `buildGraph` (`:731`), whose implicit edges are already per-directory
   (`qualifiedWriteSetOf`), so two units are "serialized" only by overlapping paths in one directory.
5. Draft edits re-validate through `evaluateSplit` (`requirementDraftEdit.ts:167-172`), so a multi `apply-parallel` that drops
   a needed edge is refused `draft-edit-invalid:delivery-order-missing:…` with no extra code.

Semantics are §5 of the 12-01 spec unchanged: containment, not equality; units the order neither orders nor groups are
free; tasks without `unit` are the split's own work. No `independent` and no `finalVerification` in the multi output (the
order's parallel groups are checked against the tasks directly, as in single v10).

### 2.4 Reasons

Shared codes, same meanings: `delivery-order-missing:<before>:<after>`, `delivery-order-extra:<a>:<b>`,
`delivery-order-serialized:<a>:<b>`. Two multi-only codes, because the existing meanings name `deliveryGraph`
(`deliveryOrderMeaning`, `requirementSplit.ts:1162-1163`) and `explainSplitReason` sees only the code:
- `delivery-order-unit-missing` → `delivery-order-no-task-unit` when no task has a `unit` ("the section lists units, but no
  task names one in `unit`; set `unit` on the tasks that do each listed unit's work");
- `delivery-order-unit-missing:U<i>` → `delivery-order-unit-untasked:U<i>` ("no task has `unit: U<i>`; give that unit at least
  one task").
The mapping is in the multi caller; the single-directory codes and meaning bytes do not change. A wrong `unit` (an id the
order lacks) is an extra unit, free — as an extra single-directory unit is.
Hand-back, retry budget and exhaustion are the existing ones (`recordSplit`, `requirementCalls.ts:541-563`;
`MAX_AUTO_RETRIES`); an exhausted draft already names `requirement revise`.

### 2.5 Flow hosts: not applicable

The flow clarify step has its own instruction and schema (`flowClarifyInstruction`, `clarifyHost.ts:72`;
`flowClarifyJsonSchema`, `:131`), never sets `deliveryOrder`, and no split follows it (`rg "deliveryOrder|buildSplitPrompt|evaluateSplit" src/flow`:
no match). Feedback intake likewise. Their bytes do not change.

## 3. Rejected alternatives

1. **A multi `deliveryGraph` object (the 12-01 §8 sketch).** A second place the task→unit map lives, plus self-consistency
   checks to keep it agreeing with `dependsOn`; ruled out (option B).
2. **Put `U<i>` in `labels`.** Labels are a checked system vocabulary (`SYSTEM_LABELS`, `labels.ts:16`); mixing ids in breaks that check.
3. **Require a `unit` on every task.** Forbids setup/integration work the person never named; the single path allows it.
4. **Reword the shared meanings to be shape-neutral.** Changes single-directory hand-back bytes for no single-directory gain.

## 4. Acceptance criteria

Gate `npm test` (Rule 18) with these cases selected; mutations in a `git clone --local` copy, each seen red (Rule 9).

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| M1 | A multi round's valid output stores `deliveryOrder` with ids `U1..Un`; an omitted key keeps the previous chain round's order; an explicit `null` stores `null`. | Leave `deliveryOrder` off `MULTI_DIR_FRAME`. |
| M2 | Goldens: `CLARIFY_INSTRUCTION_MULTI_V1`, `SPLIT_INSTRUCTION_MULTI_V5`/`V6`, single `V10` and the flow/feedback prompts are byte-identical; a new multi clarify prompt starts with the v5 head and contains `project-overview`; a new multi split prompt starts with the multi v7 head. | Point `MULTI_DIR_FRAME` at `CLARIFY_INSTRUCTION_V5` (one-repository sentence) ⇒ red on the sentence assertion. |
| M3 | A multi draft against `O = U1→U2`: U2's task does not reach U1's ⇒ `delivery-order-missing:U1:U2`; with the edge ⇒ no `delivery-order-` reason. | `evaluateMultiSplit` passes no order. |
| M4 | Closure: `O = U1→U3`, U3's task reaches U1 only through a U2 task ⇒ no reason. | Use direct `dependsOn`. |
| M5 | `O` groups `{U2,U3}`: an explicit edge ⇒ `delivery-order-extra:U2:U3`; overlapping paths **in one directory** ⇒ `delivery-order-serialized:U2:U3`; the same paths in two different directories ⇒ no reason. | Build the multi graph's write sets unqualified ⇒ red on the two-directory case. |
| M6 | No task has `unit` under a stated order ⇒ exactly `delivery-order-no-task-unit`; U4 untasked ⇒ `delivery-order-unit-untasked:U4`; an extra task without `unit` ⇒ no reason; both reasons have meanings in the hand-back. | Pass the single codes through unmapped (meaning names `deliveryGraph`). |
| M7 | `O` null or absent (multi v1 rounds): multi validation returns exactly today's reasons on the existing multi fixtures. | Treat null as an empty order that requires units. |
| M8 | Codex shape: a task with `"unit": null` parses and is stored without the key; draft hash of an existing multi fixture is unchanged. | Remove the null fold ⇒ schema refusal. |
| M9 | A multi draft edit that drops a needed edge is refused `draft-edit-invalid:delivery-order-missing:…`. | Validate edits without the order. |
| M10 | A multi closing round's prompt carries `CLOSING_NOTE_V5`, and `--finish` on it makes the split check against its order. | Select the closing note by `multiDirOf` instead of the frame flag. |

## 5. Open questions

None blocking. Carried from the 12-01 spec, unchanged: claude's acceptance of the required-nullable `deliveryOrder` key
(its open question 1) is still to be read from the first paid multi-directory round's usage/call record.

## Revision 1 — review round 1 (2026-12-02, Orca session b1bc857e)

Written by Claude Opus 5.5 (implementing subagent of session `b1bc857e`) against `main` at `de3490c8`, from the independent
review `review-548.md` (round 1). The text above stays as written (Rule 13); where this section disagrees, **this section wins**.
Principle applied to every choice below (human, relayed by the controller): overall optimum, least technical debt, minimal
human intervention.

### R1.1 Scope against the ledger (MUST 1)

The ledger's issue #548 currently carries two criteria: (1) the layer structure narrated in the requirement **body** is
validated against the materialized layers, and (2) an `independent` group mixing layers is refused with
`delivery-graph-independent-not-a-layer:…`. **This spec does not close either, and neither will be done**, by earlier ruling:
- (1) is prose. 12-01 spec §10 ("Judging whether a unit's tasks do the unit's work (prose; Rule 5)") and its §1 ("code cannot
  read prose") rule it out: code checks the structured, consensus-frozen `Delivery order` section, never the narration
  (CLAUDE.md Rule 5). A narrated order the person wants enforced is written into that section at clarify (v5 / multi v2).
- (2) is the split's self-consistency without a frozen order; 12-01 §10 lists it out of scope ("Ruling 2 makes a split with
  no stated order free; with an order, §5 replaces them" — `delivery-order-extra` / `-serialized`).
What this spec covers is the **multi-directory remainder** that 12-01 §8 deferred. Whether the ledger entry is then closed as
"resolved by ruling" is the ledger owner's call, not this spec's.

### R1.2 What this supersedes, and the tests it rewrites (MUST 2)

Superseded in the 12-01 spec (that file is not edited): §8 and criterion 16 (already named in the header), criterion 4's
"a multi round's [prompt starts] with the v4 head", and review A10's / `CLOSING_NOTE_V5` doc's "the multi note is #542's"
(a multi closing round now carries `CLOSING_NOTE_V5`, through the frame flag).
Tests rewritten (each carries a comment naming this revision and why):
- `tests/control/deliveryOrderClarify.test.ts` "a multi-directory round is sent the v4 head and old schema, refuses the key…"
  ⇒ a multi round is sent the v5 head and `CLARIFY_JSON_SCHEMA_V5`, its order is stored with ids, its prompt names
  `project-overview` and the several-directories sentence.
- `tests/control/deliveryOrderSplit.test.ts` "a multi-directory group's split is never checked against an order" (criterion
  16) ⇒ the multi checks of §4 below.
- `tests/control/requirementClosingRound.test.ts:58` comment ("the multi note stays CLOSING_NOTE") ⇒ reworded: only a frame
  without `deliveryOrder` (the explicit `CLARIFY_INSTRUCTION_MULTI_V1` frame of the goldens) gets `CLOSING_NOTE`.
- `tests/control/multiDirOverview.test.ts` (clarify head v4 ⇒ v5; split schema/head multi v6 ⇒ v7),
  `tests/control/splitMultiConflicts.test.ts` (default multi prompt and the end-to-end call: v6 ⇒ v7), and the fake's head
  list in `tests/control/fixtures/requirementHarness.ts` (gains the multi v7 head; v4 and multi v5/v6 stay known).
Unchanged and still byte-identical: the goldens that pass `CLARIFY_INSTRUCTION_MULTI_V1` **explicitly** as the frame
(`deliveryOrderClarify.test.ts` multi pins and A10 round-2/closing pins; `requirementClosingRound.test.ts` C6) — the constant
keeps its bytes, only the production frame stops pointing at it.

### R1.3 Wiring criteria (MUST 3)

Two criteria are added, because without them the feature dies silently on a real agent while every validator test stays green:
- **W1.** A multi group's prepared split call sends `SPLIT_JSON_SCHEMA_MULTI_V7`: its task item `properties` contain `unit`,
  and `unit` is **not** in that item's `required`. Mutation: prepare still sends `_MULTI_V6` ⇒ red.
- **W2.** `buildSplitPrompt`'s standing-feedback carry includes multi v7: a v7 redraft after the person's feedback carries
  `feedback` and `feedbackOnDraft`. Mutation: drop `MULTI_V7` from `carries` ⇒ red.

### R1.4 Decisions on the suggestions

- **S4 (null fold) — adopted as defence in depth.** The §2.2 rationale is corrected: ccloop's codex strict projection already
  drops a `null` for a non-required key (`stripOptionalNulls`, ccloop pin `bce944a6`), and claude never writes `null` for an
  optional key. The fold of a task's `unit: null` stays, for an agent with neither projection, exactly as the single path's
  `deliveryGraph: null` fold does. M8 gains "`unit` is not in the JSON schema's `required`" (mutation: add it ⇒ red).
- **S5 — adopted.** `unit` is `nonempty.optional()` (the single path's `deliveryUnitSchema.unit`), not the `U<i>` regex: a
  wrong label ("Layer 1", "U0") is an extra unit, free (as §2.4 already says), not a schema refusal with no meaning.
- **S6 — adopted.** A task carries at most one unit (the key is one string); work of two listed units is two tasks — the
  multi analogue of `delivery-graph-unit-ambiguous`. A unit may span several directories. The v7 rule gains: "A task has at
  most one `unit`; work of two listed units is two tasks."
- **S7 — adopted.** `unitView` always returns a `deliveryGraph` (`units: []` when no task has a `unit`), so
  `delivery-order-graph-missing` never fires on the multi path and `delivery-order-no-task-unit` is **dropped**: no task with a
  unit degenerates to one `delivery-order-unit-untasked:U<i>` per listed unit. The one multi-only code is
  `delivery-order-unit-untasked:U<i>`, mapped in the multi caller from `delivery-order-unit-missing:U<i>`, with its own case
  in `deliveryOrderMeaning`. M6 becomes: no task has `unit` ⇒ exactly one `unit-untasked` per listed unit; U4 untasked ⇒
  `delivery-order-unit-untasked:U4`; an extra task without `unit` ⇒ no reason; the code's meaning names `unit`, not
  `deliveryGraph` (mutation: pass the single code through unmapped ⇒ red).
- **S8 — adopted.** A `delivery-order-serialized` reason makes multi validation `ok: false`, `layers: null`. The shared
  `deliveryOrderSerialized` keeps the single path's guard (`order !== null`, a graph present, `order.independent.length > 0`)
  and runs after `delivery-graph-scheduled-order`, so single-directory reasons keep their order and bytes; `orderUnitTasks`
  takes the same structural type as `deliveryOrderProblems`. M5's two-directory case is pinned with the same relative path
  (`README.md`) in two directories, each task's only write (so each is its own primary).
- **S9 — adopted.** M9 is dropped as a separate criterion: edits re-validate through `evaluateSplit` → `evaluateMultiSplit`,
  the code point M3's mutation already removes. Follow-up (not this spec, single-directory too): `parallelCandidates`
  (`splitParallel.ts`) ignores edges the order requires, so the panel can offer an `apply-parallel` that is then refused.
- **IGNORE 10 — wording only.** A multi v1 clarify call in flight at upgrade is classified at completion with the v5 frame
  (`recordClarify` reads the frame then); its answer has no key, so it is stored `deliveryOrder: null` and the document shows
  the "no stated order" line. Validation is the same (null ⇒ no check).
- **M10 — narrowed.** Only the prompt half is a new test (a multi closing round's prompt carries `CLOSING_NOTE_V5`; mutation:
  leave `deliveryOrder` off `MULTI_DIR_FRAME` ⇒ red). Its "`--finish` checks against the closing round's order" half reads
  the same `latest` round in `evaluateMultiSplit` that M3 exercises, and is single-path criterion 14's code; no second test.

### R1.5 Final criteria (replace §4's table where they differ)

M1, M2, M3, M4, M5 (pinned as S8), M6 (as S7), M7, M8 (plus `required`), M10 (narrowed), W1, W2. M9 dropped.
