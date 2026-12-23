# Split a requirement review whose answer was cut

2026-12-23 · #777 · base `0b06929fa` · the batching left open by `2026-12-22-review-failure-evidence-design.md`.

## Problem

A review answers every criterion in one JSON object. When the provider stops it at the output cap nothing is parsed, the
round is `failed`, and a rerun asks the same question again. Seen once (15 criteria, about 12 minutes); a person had to
accept the group. Successful reviews on this machine used 2.3k-3.9k output tokens, so the cap is far from the normal case,
and what filled it that time is unknown (reasoning counts too).

Raising the cap is not available: the 32k in the contract is metadata for codex; the provider's own cap applied.
Estimating size beforehand would split reviews that fit. Keeping the cut JSON would trust an answer that did not finish.

## Rule

**When a review call ends at the output cap (`isMaxOutputTokensReviewFailure`, exact), the round asks its criteria again
in two halves, and code joins them.** Nothing changes for a review that fits.

1. *Split.* In the cut call's settlement transaction, if the review is still open, the call was for the whole round and
   there are at least two criteria: claim a call for the first half (ceil(n/2), in criterion order). The conditions of a
   re-ask hold (not archived, not stopping, fundable); otherwise the round fails as today. A cut re-ask splits too.
2. *State.* `half` on the call's contract: `{ ids, rest?, first? }`. The first half carries `rest`. When it
   settles with a valid answer, whatever its verdicts, the second half is claimed with `first`: the raw criteria answers,
   their lint, summary, checkConflict, the round's test-change record and the run. No new table, state or schema; a restart
   resumes from the open call as for any call.
3. *One set of criteria.* Nothing guards the text between the halves, because nothing can change it: an amendment is
   accepted only on a `not-passed` review (`applyRequirementAmendCriterion`), and a round in halves is `reviewing`.
4. *Prompt.* The same prompt and material with all criteria listed (they give each other meaning). The two sentences that
   ask for every criterion are *replaced* by ones that name this half's ids. Coverage is checked against those ids. Test
   changes are asked in the first half only. The person's note, tips, cap and a re-ask's reasons for these ids are copied.
5. *Join.* The second half's evaluation joins the raw answers of both and classifies them with the one
   `classifyReviewOutput` over all ids; lint is per half, against the prompt that half was sent. Everything after it
   (relative pass, fix task, test-change decision) sees one answer. `round.runId` is the second call's; the test-change
   record names the first's, and so does the disposition written from it.
6. *Only a whole answer decides.* A half that fails, is cut or is invalid ends the round the way a whole call's failure
   does, and the summary names the criteria it asked. If the second half cannot be claimed, the round is `failed` and names
   the criteria nobody reviewed. The first half's verdicts are never settled alone.
7. *Bounded.* A half is not split again and not re-asked: at most four calls a round (first, its re-ask, two halves). A
   half's failed lint is shown as `unverified`, and a test path it left unclassified goes to the person, as after a re-ask.

## Boundaries

- A cut call whose usage is unknown, in a group with a finite token budget, stops at the existing unknown-usage block; it
  is not split. The rule works where the group has no token limit or the provider reported usage.
- ccloop's omp adapter reports a cut as `single-call-output-invalid` with no cause; it keeps the one re-ask and no split.
- Acceptance and delivery facts are read when each half's prompt is built. The tip is the round's, but a fact Orca records
  between the halves is seen by the second only.
- That halving is enough is an expectation, not a measurement: reasoning need not shrink with the criteria. If it does not,
  the round fails as today, two calls later.
- No change to caps, ccloop, provider settings, CLI; activity gains `result: "split"`.

## Cost

About two more review inputs, only after a cut. Alternative considered: a re-ask with "be shorter" - one line, but it
depends on the model obeying and does nothing when reasoning filled the cap.

## Acceptance

1. Three criteria, first call cut: halves of 2 and 1; both met -> one passed round, criteria in order. A not-met in either
   half -> one not-met round and one fix task naming it; a cannot-judge in one -> a cannot-judge round.
2. The halves' prompts name only their ids and never ask for every criterion; the second does not ask for test changes, and
   the first half's classification accepts them, naming its run.
3. A half cut again, answering an id of the other half, in a broken shape, or failing otherwise -> one failed/invalid
   round, no further call. One criterion -> no split. Another codex error -> no split. A cut re-ask -> split.
4. The second half unfundable -> `failed`, naming the unreviewed ids. Finite budget with unknown
   usage -> blocked, no split; finite with known usage -> split.
5. A new driver between the halves completes the round.
6. A prohibition the first half left unlisted is `unverified` in the joined round.
7. A multi-directory round's halves carry its tips.
8. Mutations that must turn a named case red: split on any failure; allow splitting a half; settle the first half alone;
   drop `first` at the join; check coverage against all ids; drop the first half's lint.

## Review record

Independent review, 2026-12-23. Taken: failed when the second half cannot be claimed (6), replaced sentences (4), the
budget boundary, raw answers joined by the one classifier (5), test-change record with its run (2, 5), the omp
boundary, the extra cases in Acceptance. Not taken: a digest of the criteria, because the state it guards against cannot
arise (3). Recorded, not changed: facts may move between halves.
