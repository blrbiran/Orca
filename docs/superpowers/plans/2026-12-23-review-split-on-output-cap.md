# Split a cut requirement review — plan

Spec: `docs/superpowers/specs/2026-12-23-review-split-on-output-cap-design.md`.

1. `requirementReview.ts`: one claim function shared by the re-ask and the halves; `half` read from the contract; the two
   prompt sentences; coverage and join in `evaluate`; the split and the second claim in `completeInTransaction`.
2. `requirementReviewRecord.ts`, `webProtocol.ts`, `testChangeApproval.ts`: optional `runId` on a round's test changes.
3. `tests/control/requirementReviewSplit.test.ts` for the acceptance points; the existing cut cases use one criterion.
4. Mutations in a local clone, affected gate and deferred files, merge.
