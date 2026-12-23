# One reader for test changes — plan

Spec: `docs/superpowers/specs/2026-12-23-one-reader-for-test-changes-design.md`.

1. `criteriaProtection.ts`: `classifyCriteriaFiles` (what `classifyCriteriaChange` reads) also answers `lost`, the files not merely added to, each with its
   signals; `frozenCheckPaths` answers the defining paths and, apart, the ones that are configuration inputs.
2. `acceptanceTestChanges.ts`: content signals shared by test files and check programs; configuration inputs are
   `test-config-changed`; `existingTestChanges(…, landings)` adds the landing comparison, `flags`, `since`.
3. `testChangeApproval.ts`: `openTestChangeFlags` (read before the tip) and `closeTestChangeFlags`, called by the one
   disposition writer, `settleTestChanges` and the waiver.
4. `groupAcceptance.ts`: pass the landings; skip the rescan when the record covers the open flags. `webProtocol.ts`: the two
   optional fields.
5. `requirementReview.ts`: `since` in the contract, its diffs in the section and in the shown check; the heading.
6. `criteriaReview.ts`: `reviewClassifiesTests`, and the skip.
7. Tests for the eight acceptance points, mutations in a local clone, affected gate and the deferred files, merge.
