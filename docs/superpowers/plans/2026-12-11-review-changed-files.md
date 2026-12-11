# Plan: citable presented changed-file list (#689)

Spec: `docs/superpowers/specs/2026-12-11-review-changed-files-design.md`. Branch only; no push, merge, publication or
provider call. Tests run targeted (`npm test` selects by change) per Rule 18.

## Steps

1. **Material type and validation** (`src/control/reviewEvidence.ts`)
   - Export `CHANGED_FILES_NAME`, `changedFilesName(key?)`, `listHeader`, `listFooter`, `REVIEW_LIST_MATERIAL_MAX_BYTES`,
     `ReviewListMaterial`, `reviewListMaterialSchema`.
   - Manual `verifyReviewListMaterial(value, prompt)`: cap, hash, unique names, bounds, marker lines, row count and
     order, exact renderer-delimited `status path` slice, safe rows. Returns normalized material or null.
   - Add `ListSegment`/`listSegments(material, prompt)` and extend `lintCriterion` with an optional list map. A list
     citation is row-exact (`whole line` or `status path`), rejects non-single-line/control text, requires
     `line: null` (`list-line-not-null`), and unknown paths now carry `inspected-unshown:<json path>`.
   - Keep `reviewMaterialSegments` and L4 for diff/full/records unchanged.

2. **Renderer-owned offsets** (`src/control/requirementReview.ts`)
   - Rewrite `buildReviewPrompt` internally as an emitter that records indices while emitting; keep the exported
     string API and add `renderReviewPrompt` returning `{ prompt, material }`.
   - Insert the list markers around the existing `fileLine` rows for single- and multi-directory groups. Decide
     citability from structured input only: safe paths, no name collision with a real path, and material within cap.
     Non-citable lists are stated unreferenceable; unsafe rows escape only the path and stay single-line.
   - Add the metadata-only citation sentence to the prompt.

3. **Freeze at A2** (`src/control/singleCallPurposes.ts`, `src/control/driveRecord.ts`, `src/control/executionDriver.ts`)
   - `SingleCallRequest` gains optional `material`.
   - `driveRecordSchema` gains optional `reviewMaterial: reviewListMaterialSchema`.
   - `stepA2SingleCall` destructures it out of the envelope input and writes it in the same `write()` that sets
     `envelopeHash` and `prepared: true`. No other write, key, table, GC or peer field.

4. **Evaluate against the sent prompt** (`src/control/requirementReview.ts`)
   - Read `run.drive.reviewMaterial`, verify against `sentPrompt`, and merge the verified list segments only when
     verification succeeds. Missing/legacy/mismatch yields no list names.
   - Pass list segments to `lintCriterion`; keep the re-ask bound and display-only semantics.

5. **Refusal rendering** (`src/control/requirementReview.ts`)
   - `REASK_TEXT` gains `list-line-not-null`.
   - For `inspected-unshown`, decode only to validate, then re-encode and escape `U+2028`/`U+2029` and controls so the
     refusal stays one line. Bare legacy reasons still render the base text.

6. **Tests**
   - Unit (`tests/control/reviewEvidence.test.ts`): AC11 replay, name/alias rejection, exact rows and
     `list-line-not-null`, marker-like prompt text, collision, unsafe path, cap, preserved diff/full/records.
   - Integration (`tests/control/requirementReviewEvidence.test.ts`): first-call `changed-files` citation settles
     `passed`; unknown path asks again with a single-line encoded reason in the actual second prompt; second failure
     stores `unverified` and makes no third call; first activity is unchanged.
   - Run each mutation in a `git clone --local` copy and see the named criterion red (Rule 9).

## Success check

`npm test -- --run tests/control/reviewEvidence.test.ts tests/control/requirementReviewEvidence.test.ts` exits 0, and
the changed-selection `npm test` for the touched modules exits 0. Report the exact commands, commit and tree hash.
