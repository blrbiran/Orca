# A person's last answers reach the acceptance criteria (#542)

Status: design, first draft for independent review. Session `94b2f66d` (Claude Opus 5.5), 2026-12-01, on Orca main
after `perf(driver): the per-tick run scan selects live runs in SQL…`.
Scope: tester #542 (free-text answers in the last clarification round never reach the acceptance criteria).

## 1. The defect, read from code

A clarification round's result carries the model's understanding: `statement` and `acceptanceCriteria`
(`requirementSchemas.ts:60`), written **before** the person answers that round's questions. The person's answers are
recorded on the round (`applyRequirementAnswer`, `requirementCommands.ts:291-295`; a `text` answer keeps its words,
a `recommended` one copies the model's recommendation). The **next** round's call is what reads those answers and
writes a new understanding.

So the answers of the **last** round answered never reach any understanding. That happens on three paths:

1. `requirement answer --finish` closes clarification in the same transaction (`#251`, `requirementCommands.ts:298-302`):
   consensus is taken over the round just answered, whose criteria predate its answers.
2. The round's `frontierEmpty`, or the round cap, ends clarification with no next round (`:305-308`); a later
   `requirement consensus` takes the same stale understanding.
3. `closeClarification` on an `awaiting-answers` round records no answers at all (`:442-445`) — that one is the
   person's choice to stop without answering and is **not** changed here.

Tester's measured case (`rb-dogfood-20261127-1`): R1.Q1 answered in free text ("keep Layer 4 parallel, give rb-json
its own file"), `--finish`; AC1 still said "rb-json serialized after rb-report, editing report.js". Ten tasks ran green,
review judged AC1 not met and `not-fixable-by-work`; the only exit was a new requirement.

A `recommended` answer changes nothing (the criteria were written assuming it), so only a round with at least one
`text` answer is affected.

## 2. Design

**When the round that ends clarification (paths 1 and 2) has at least one `text` answer, Orca runs one more clarify
call before consensus — a *closing round* — whose only job is to fold the answers into the understanding.** No new
questions are asked; the person is not asked anything again.

- The closing round is an ordinary round (`newRound(n+1)`, the same call, budget and recovery paths as any round) with
  `closing: true` on its body. Its prompt is the existing clarify prompt plus one instruction line (a new clarify
  instruction version, older versions keep their bytes): *"This is the closing round: rewrite the statement and
  acceptance criteria so they agree with every answer above; ask no questions; set `frontierEmpty` true."*
- When the closing round's result arrives Orca does not wait for answers: a result with **no questions** closes
  clarification exactly as `--finish` does today (consensus over the closing round). A result that asks questions anyway
  is handed back once as invalid (`closing-round-asked`), as any invalid output is; a second one is treated as no
  questions (its questions are recorded as open, `openQuestions`, the same field `closeClarification` already fills).
- `--finish` with only `recommended` answers, and a frontier-empty round with only `recommended` answers, keep today's
  behaviour byte for byte (no extra call, no extra spend).
- The command's answer for path 1 says so: `finished: true` becomes `finished: "after-closing-round"` with the closing
  round's number, and `requirement show` / `group brief` print `clarification closing: round N folds your answers into
  the acceptance criteria` until it lands. (A recommended-only finish keeps `finished: true`.)

Cost: one clarify call, only when the person wrote an answer in their own words in the last round — the case where
skipping it is known to produce a wrong criterion.

## 3. Not in this design

- Editing an accepted criterion after the split (#542 criterion 3) is the proposed
  `2026-11-29-edit-accepted-criterion-design.md`, waiting for the human; this design removes the most common way a
  criterion gets out of step, it does not add the edit exit.
- Detecting a contradiction between an answer and a criterion without a model call (code cannot read prose).

## 4. Criteria

1. `--finish` with a `text` answer: no consensus yet; round n+1 exists with `closing: true` and a queued call; its
   prompt carries the answers and the closing line. Mutation: close at once as today ⇒ red.
2. The closing round's no-question result closes clarification: consensus `roundNo` is the closing round; the document's
   criteria are that round's. Mutation: take consensus over round n ⇒ red.
3. `--finish` with only `recommended` answers: consensus at once, no new round, the command answer byte-identical to
   today (golden).
4. A frontier-empty round with a `text` answer queues the closing round; with only `recommended` answers it does not.
5. A closing result that asks questions is handed back once (`closing-round-asked`); the second closes with them recorded
   in `openQuestions`.
6. Older clarify instruction versions' prompt bytes are unchanged (golden).
7. `requirement show` and `group brief` print the closing line while the closing round is in flight, and not otherwise.

## Review round 1 — 2026-12-01, independent reviewer against `16d676ae` (binding; not yet implemented)

Verdict "ready with amendments". The diagnosis stands; the mechanism needs these before a plan is written:

1. **Close inside settlement.** `recordClarify` runs inside `settleRequirementCallInTransaction` before the call's run
   is closed, so `closeClarification`'s `call-in-flight` guard always refuses there, and settlement re-saves the group
   it read earlier. Split `closeClarification` into an unguarded core that mutates the settlement's own group object;
   a criterion pins that the consensus survives settlement.
2. **Schemas.** `roundBodySchema` and its web view are strict: `closing: z.literal(true).optional()` (absent on every
   other round), mirrored in `web/src/controlTypes.ts` and in the summary projection that `requirementRecoveryLines` reads.
3. **Leave `finished` as it is** (strict `z.literal(true)` in webProtocol, the web type, and work.ts's message branch,
   pinned by goldens). On the closing path omit it and add `closingRoundNo`, with its own CLI message.
4. **Path 2 does not auto-close.** Frontier-empty / cap today waits for the person (consensus or clarify-more); the
   closing round there lands `awaiting-answers` with no questions (the #515 hint already prints `--finish`). Only path 1,
   where the person asked to finish, closes by itself.
5. **Use the existing zero-question caps** (`buildClarifyPrompt`/`classifyClarifyOutput` `caps` = 0 questions, glossary,
   ADRs) plus an appended note block (as `SUPERSEDED_NOTE`), instead of a new instruction version: no prompt bytes move
   for other rounds, the multi-directory instruction gets the same block, and a result that asks questions is an ordinary
   invalid output under the existing retry budget (no new `closing-round-asked` rule).
6. **Cap accounting.** State whether the closing round counts toward the chain cap (`limitsLine`, `stoppedAtCap`,
   `clarify-more`'s `roundsGranted`).
7. **Failure exits.** A failed closing round (invalid, quota, call failure) leaves consensus over a round with no result;
   say so in `requirement show` and mark the criteria provisional. A closing round held on budget is `drafting`, outside
   `CONSENSUS_ROUND_STATES`; name its exits (stop → interrupted).
8. **Scope.** `requirement revise` (frontier-empty/cap at `requirementCommands.ts:382`), the flow host
   (`src/flow/kinds/clarify.ts`) and feedback intake (`src/flow/feedback/intake.ts`) have the same defect: include them
   or scope them out explicitly.
9. **Goldens**: multi-directory instructions, strict schemas, and the document's Rounds section (a closing round renders
   as a round with no questions; the web panel needs a closing label).
