# Plan: review evidence says what was checked (#544, second half)

Subagent session of 2026-12-02 (Claude Opus 5.5). Design: `docs/superpowers/specs/2026-12-02-review-evidence-checked-design.md`
as revised by its "Revision 1".

Success criterion (Rule 4): `TMPDIR=/tmp npm test` exits 0 (typecheck included) on the branch, and every mutation below is
observed red in a `git clone --local` copy, the worktree's `git diff`/`git diff --cached` 0 bytes.

## Tasks (TDD)

1. **Schema** — `requirementReview.ts` JSON schema and zod: `checked`, `prohibition`, `inspected`; stored
   `CriterionVerdict` (`requirementReviewRecord.ts`) optional `checked`/`prohibition`/`inspected`(+`cut`)/`unverified`;
   wire schema `webProtocol.ts` and `web/src/controlTypes.ts`. Tests: A1, A12.
2. **Floor** — new `src/control/reviewEvidence.ts`: `PROHIBITION_PATTERN`, `isProhibition(text)`. Test: A2 with the 32
   measured criteria as a fixture table.
3. **Segments and lint** — `reviewEvidence.ts`: `reviewMaterialSegments(prompt)`, `matchOccurrence(segment, text)`,
   `lintCriterion(...)` (L1–L4). `groupChanges`' diff runs with `-c core.quotePath=false`. Tests: A5–A8.
4. **Classification** — `classifyReviewOutput` gains an optional `prompt`; returns per-criterion lint failures;
   `evaluate` reads the envelope prompt. `completeInTransaction`: first call + (invalid or `met` lint failure) ⇒
   `askReviewAgain` with `reask`; else store `unverified`, drop failed occurrences, cut to limits. Tests: A3, A4, A9, A10,
   A13.
5. **Prompt** — answer-format lines, prohibition instruction, refusal section from `contract.reask`, named-file section
   (`namedFiles(repo, tip, criteria, changedFiles, truncated, excluded)`, single-directory groups). Test: A11.
6. **Views** — `verbs.ts` brief lines (all branches incl. passed), `RequirementReviewPanel.tsx`, fix-task findings quote
   occurrences. Tests: A4, A9, A12.

## Mutations

| Criterion | Mutation |
|---|---|
| A1 | `checked` optional in zod |
| A2 | remove the `不(?:修改…)` alternative |
| A3 | delete L2 / drop `reask` in `askReviewAgain` |
| A4 | turn an unverified criterion into cannot-judge / drop the passed-branch lines |
| A5 | L4 against the whole prompt |
| A6 | count `-` lines |
| A7 | delete L3 |
| A8 | drop `core.quotePath=false` |
| A9 | omit occurrences from the fix findings |
| A10 | remove the one-re-ask bound |
| A11 | drop the named-file section |
| A12 | make `checked` required in the wire schema |
| A13 | raise the listing limits |
