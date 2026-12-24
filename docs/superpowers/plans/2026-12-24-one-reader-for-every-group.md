# One reader for every group: plan

2026-12-24 · spec `../specs/2026-12-24-one-reader-for-every-group-design.md` · base `80cd085e6`

1. **Record and scope.** `requirementReviewRecord.ts`: `scope` on the review, `reviewScopeOf`; `reviewNote` silent for it.
   `testChangeApproval.ts`: `readerCanDecide`; the decision accepts a `test-changes` round. `groupCallEnd.ts`: `settledReview` on scope.
2. **The round.** New `testChangeReading.ts`: listed requirements, prompt, response schema, classification, round and its end.
   `requirementReview.ts`: the pass claims by scope; prepare, evaluate and settle branch before any criteria read.
3. **Commands and views.** `requirementReviewCommands.ts` (re-run allowed or refused, accept and fix refused);
   `controlViews.ts` (hide while a round can decide; offer the re-run); `webProtocol.ts`; CLI and web wording.
4. **Remove the judge.** Opening, funding, settling, folding, converging, parent summary, `--derived-of`, `criteriaReviewTokens`.
   The driver archives open judges. Generated evidence, `docs/cli.md` and the skill references follow.
5. **Check.** New cases first and red; mutations of spec Acceptance 9 in a local clone; `npm test` with its deferred files run
   directly; one paid imported plan with a changed assertion, at most 1M tokens.
