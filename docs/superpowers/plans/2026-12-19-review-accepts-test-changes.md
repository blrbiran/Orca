# Plan: the requirement review accepts the test changes it can explain (#721)

> 2026-12-19 · spec `docs/superpowers/specs/2026-12-19-review-accepts-test-changes-design.md` (Revision 2 decides) ·
> branch `feat/review-test-changes-20261219`

## Task 1 -- the rule and the writer (new leaf `src/control/testChangeApproval.ts`)

- `MAX_REVIEW_TEST_PATHS = 40`, `REVIEW_TEST_CHANGE_PRINCIPAL = "orca-requirement-review"`, `TEST_CHANGE_UNDO_HOW`.
- `reviewTestChangeDecision(record, review)`: null when the record is not a pending record with paths; else
  `{accept: true, round}` or `{accept: false, roundNo, blockers}` (R2-R8 of the spec, revision 2).
- `writeTestChangeDisposition(store, groupId, field, expect {tip, digest}, disposition)`: read-modify-write of the body,
  refuses (ControlError, the existing codes) a record that is not pending or whose `(tip, digest)` moved; writes
  `result = pendingResult`, the disposition, drops `reviewBlockers`, one activity row.
- `settleTestChanges(store, groupId, field)`: the site-2 entry -- consume `keptTestChangeDisposition` (S6), then the
  review decision (tip field only), writing either the disposition or `reviewBlockers`.
- Tests: `tests/control/testChangeApproval.test.ts` (unit, crafted bodies).

## Task 2 -- the review round (`requirementReview.ts`, `requirementReviewRecord.ts`)

- Claim (`:628`) and re-ask (`:1122`): contract `testChanges {digest, paths, weakeningSignals}` when the tip record is
  pending for this tip.
- `prepare`: test-change section after named files (<= 40 paths), whole per-file text diffs not already in the main
  diff within their own budget; `testChanges` optional in the response schema; `outputSchema` admits the key.
- `evaluate`: per-path facts (`not-text`, `shown`) and the parsed classification -> `settled.testChanges`.
- `completeInTransaction`: re-ask reason `test-changes-unclassified`; `round.testChanges`; site-1 decision after
  `saveReview`; the activity row names `testChanges: accepted | left-to-person`.

## Task 3 -- acceptance writes and carry (`groupAcceptance.ts`, `groupAcceptanceCommands.ts`, `deliveredAcceptance.ts`)

- Site 2 at both `saveAcceptance` callers, inside the same `deps.write`.
- `recheck-acceptance` keeps a disposition aside; person `accept-test-changes` uses the shared writer.
- Delivered: scan-time byte check, settle-time recheck of the tip disposition, carry in `classifyDeliveredAcceptance`;
  kept disposition consumed at the delivered save.

## Task 4 -- contracts and views

- `webProtocol.ts`: the four new optional fields (N4). `groupAcceptanceRecord.ts` types.
- `verbs.ts`: accepted-by-review line, per-path reasons (the note), undo line, blockers line; header text.
- Web: `en.ts`/`zh.ts` result word; `ResultsConclusion.tsx` accepted-by line when it fits without new imports.

## Task 5 -- criteria, gate, mutations

- New: #721 E2E (`acceptanceTestChangesE2E.test.ts`), unit rule tests, prompt/evaluate tests (cap, not-text, shown),
  recheck carry (person), delivered carry and its settle-time refusal, view lines.
- Rewrite only what the new behaviour changes (expected call counts after the new re-ask, header text).
- Rebase on `main`, then `TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/orca-pin-ccloop-1218/dist/cli.js npm test -- --base main`.
- Mutations in a `git clone --local` copy: drop R4, R6, R8/not-text, the cap, site 2, the kept disposition, the settle
  recheck; each must turn a named criterion red.
