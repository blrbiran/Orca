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

## Revision 2 — 2026-12-01, session `eea3b4cf` (Claude Opus 5.5), after an independent review of design + round 1

Human ruling (2026-12-01, this session, on the controller's recommendation): **the closing round never closes
clarification by itself.** A second independent review (against `c6b118ca`) found the round-1 mechanism needed a path
flag, a close inside settlement ordered after `writeRound`, and a special failure mode for path 1 ("finished, but nothing
closes"); it proposed the uniform variant below, which removes all three. Where this section and §2–§4 or round 1
disagree, this section wins. §1 (the defect) stands.

### R2.1 Mechanism

When the person ends a round with at least one `text` answer and that round would end clarification — path 1
(`requirement answer --finish`), path 2 (the round's `frontierEmpty`, or the chain at its cap) — Orca does **not** take
consensus and does **not** stop. It writes round n+1 with `closing: true` on its body and queues its call, in the same
apply transaction as the answer (`writeRound` + `queueRequirementCall`, as the ordinary next round already is: no crash
window). The closing call is an ordinary clarify call (same claim, budget, retry and recovery paths).

Its result lands like any round: `awaiting-answers`, here with **zero questions** and the rewritten statement and
acceptance criteria. The person reads them (`requirement show`, the panel) and ends clarification with the existing
exits: `requirement answer --finish` with no answers (consensus over the closing round) or `requirement consensus`.
Because the closing round has no `text` answers, finishing it never queues another closing round.

- Round-1 amendment 1 (close inside settlement) is **dropped**: settlement is unchanged.
- `closing` stays `z.literal(true).optional()` (round-1 amendment 2): no path flag is needed. Mirror it in
  `web/src/controlTypes.ts` (`RoundBodyV1`) and in the round summary the views and `requirementRecoveryLines` read.
- `recommended`-only rounds keep today's behaviour byte for byte, on both paths.
- `requirement revise` (`requirementCommands.ts`, the frontier-empty/cap copy of a round's result) follows the same rule
  when the copied round carries a `text` answer. Feedback intake is **out of scope** (its Q&A goes verbatim into the
  second triage, so it does not have the defect). The flow host's clarify kind (`src/flow/kinds/clarify.ts`, path 2
  only, its own classifier) is **deferred**, named here: it gets the same rule in a later slice.

### R2.2 Prompt

No new instruction version. `prepare` and `recordClarify` both read `round.closing` and pass the existing zero caps
(`questions: 0`, `glossary: 0`, `adrs: 0`; `caps.rounds` = the closing round's chain position, so the limits line reads
"round N of at most N") plus an appended note block in the `SUPERSEDED_NOTE` style: *"Closing round: the person has
answered every question above. Rewrite the statement and acceptance criteria so that they agree with every answer, in
the person's words where they gave their own; ask nothing; set frontierEmpty true."* The block is appended in both the
single- and multi-directory frames. A result that asks a question anyway is an ordinary invalid output under the
existing caps check and retry budget (no `closing-round-asked` rule).

### R2.3 What the command and the reads say

- Path 1's answer: `finished` is **left as it is** (strict `z.literal(true)` in webProtocol, the web type and work.ts):
  on the closing path it is omitted; the answer carries `nextRoundNo: null` and `closingRoundNo: n+1`, and work.ts
  prints its own line — *"round N+1 rewrites the statement and acceptance criteria from your answers; when it lands,
  read them (orca requirement show <g>) and finish with orca requirement answer <g> --round N+1 --finish"* — with `next`
  set to `orca requirement show <g>`. Path 2 answers the same way (with `closingRoundNo`).
- `requirement show` and `group brief` print `clarification closing: round N folds your answers into the acceptance
  criteria` while the closing round is drafting, and `closing round N is ready: read the rewritten criteria, then finish`
  once it is awaiting answers.
- A second `requirement answer` while the closing round is drafting is refused as today (`round-not-awaiting-answers`),
  but the reason names it: `closing-round-in-flight:<N>`.
- The document's Rounds section renders a closing round as a round with no questions (already `noQuestions`), headed
  "closing round"; the web panel labels it the same.

### R2.4 Cap accounting and failure

- The closing round is a chain position like any round. Once it is answered, `requirement clarify-more` works as after
  any stopped round (it requires an `answered` round). `stoppedAtCap` reads as today.
- A closing round that fails (invalid after retries, quota, call failure, or interrupted by `revise`/stop) leaves the
  latest round **with a result** as the answered round n, whose criteria predate the answers. `requirement show` and
  `group brief` say so — `closing round N failed: the acceptance criteria are still the ones written before your answers
  in round n` — and name the exits: `requirement clarify-more` (one more ordinary round) or `requirement consensus`
  (accept them knowingly). A consensus taken in that state is recorded with `provisional: true` on the consensus, shown
  in `requirement show` and the document.

### R2.5 Criteria (replace §4)

1. `--finish` with a `text` answer: no consensus; round n+1 exists with `closing: true` and a queued call; its prompt
   carries the answers, zero caps and the closing note; the answer has `closingRoundNo: n+1`, no `finished`.
   Mutation: close at once as today ⇒ red.
2. The closing round's zero-question result lands `awaiting-answers` and **no consensus is taken by Orca**; a following
   `--finish` takes consensus with `consensus.roundNo === n+1` (asserted on the consensus record, not on the document —
   the document already renders the latest round with a result). Mutation: consensus over round n ⇒ red.
3. `--finish` with only `recommended` answers: consensus at once, no new round, the answer byte-identical (golden).
4. A frontier-empty (or cap) round with a `text` answer queues a closing round; with only `recommended` answers it does
   not.
5. A closing result that asks a question is invalid under the caps check (existing retry path).
6. Other rounds' prompt bytes are unchanged, single- and multi-directory (goldens); the closing round's prompt carries
   the note in both frames.
7. `requirement show` and `group brief` print the closing lines in the drafting and ready states, and not otherwise.
8. A second answer while the closing round drafts is refused with `closing-round-in-flight:<N>`.
9. A failed closing round: show/brief print the failure line with both exits; consensus then is `provisional: true`.
10. `requirement revise` that ends on a copied round with a `text` answer queues a closing round.

## Review of revision 2 — 2026-12-01, independent reviewer against `2848d44b` (binding; folded in by session `eea3b4cf`)

Verdict "ready with amendments". All adopted; where they touch R2, this section wins.

1. **Note text** (R2.2) also requires `frontierEmpty: true` (a zero-question result with an open frontier is invalid as
   `frontier-not-empty-without-questions`, `requirementClarify.ts:154`). It is appended **after** the superseded block and
   **before** the retry block (`:231-234`), in both frames.
2. **Failure exits** (R2.4): `clarify-more` refuses a failed latest round (`requirementCommands.ts:324`). The exits are
   `orca recovery retry --group <g>` (re-drafts the failed round in place and keeps `closing`, `stopIntent.ts:806-810`) and
   `orca requirement consensus`. The failure line **replaces** the #604 failed-round line for a closing round
   (`reads.ts:353-358`), it does not sit beside it. "Interrupted by revise" and "by stop" are dropped (revise appends a
   higher row; stop must be retried before consensus).
3. **No `provisional` field.** It would clash with #557's provisional criteria (`requirementDocument.ts:9,14,58`) and
   needs four strict mirrors. Instead the document's Rounds section renders a failed closing round as "closing round N
   failed — the criteria below predate the answers of round n", so a consensus taken in that state is visible in the frozen
   document. Criterion 9 changes accordingly.
4. **Command results**: `closingRoundNo` is added to `requirement-answered` (`webProtocol.ts:2998`, `controlTypes.ts:1130`)
   **and** `requirement-revised` (`webProtocol.ts:3005`, `controlTypes.ts:1136`), each with its CLI message in
   `src/commands/domains/work.ts` (the path in R2.3 was wrong); `jsonBody`'s `next` gets a closing branch (`:306-309`).
5. **Summary**: `RequirementSummaryV1` (`webProtocol.ts:1679`, `controlTypes.ts:53`, `controlViews.ts:604-611`) carries
   `closing`, and for a failed closing round the number of round n. The ready line supersedes the #515 zero-question hint
   (`reads.ts:344-349`): it is printed once.
6. **Words**: document `WORDS` en/zh ("closing round", the failure heading), web locales `en.ts`/`zh.ts` (pseudo-locale
   test), the panel round label (`RequirementsPanel.tsx:967`) and `scanPanelText`'s allow-list.
7. **Criteria** (amend R2.5):
   - C2's mutation is "settlement takes consensus by itself over a closing round" (the old one cannot happen).
   - C4 is two cases, frontier-empty and cap, each with its own mutation (the two sides of the `||` at `:305`).
   - C5 asserts through `recordClarify` on a `closing: true` round; mutations "`recordClarify` ignores `closing`" and
     "`prepare` ignores `closing`" separately (calling the classifier with caps would only read back the test's input).
   - C7 also asserts the #515 hint is not printed a second time in the ready state.
   - C8: the refusal keeps `group-state-invalid` with the detail `closing-round-in-flight:<N>`; consensus while drafting
     stays refused as `round-state`.
   - C9: a failed closing round shows the failure line with `recovery retry` and `consensus`; after consensus in that state
     the document carries the failure heading; a negative case — a closing round that landed — carries none.
