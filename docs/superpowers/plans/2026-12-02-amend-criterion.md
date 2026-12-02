# Plan: amend one accepted criterion, light version (#542 criterion 3)

Spec: `docs/superpowers/specs/2026-12-02-edit-accepted-criterion-lite-design.md` (with Revision 1). Author: Claude Opus 5.5,
Orca session `b1bc857e` (subagent), 2026-12-02, on branch `feat/amend-criterion` from `de3490c8`.
Gate: `npm test` (Rule 18). Mutations only in a `git clone --local` copy under `/private/tmp/claude-mut-542`.

| # | Task | Test (file) | Mutation that must turn it red |
|---|---|---|---|
| 1 | Record: `criterionAmendments` on the requirement block (strict schema), `currentCriteria` (apply + chain check, fails closed `requirement-criterion-amendments-invalid:<n>`), `reviewInputsOf` returns amended text with `amended` | `tests/control/criterionAmendments.test.ts` (A2 unit) | drop the `from` chain check |
| 2 | Verb `requirement-amend-criterion` (protocol, VERB_ACCESS human-only, socket tier token, route, service, CLI with output naming the rerun, error codes); gate `not-passed` only; refusals unknown/unchanged; person required | `tests/control/requirementAmendCriterion.test.ts` (A1, A3, A4) | overwrite the round's criteria instead of appending; accept `passed` in the gate; skip the person check |
| 3 | Review reads the amendment: prompt line + R1.5 sentence; `review-fix` refused `requirement-review-stale:amended` until a round settles after the last amendment | same file (A5a-c, A6, A7) | `reviewInputsOf` skips amendments; prompt from accepted criteria; render the block unconditionally; remove the `afterRound` comparison |
| 4 | Copies refused: `plan-library-save` (group / requirement-draft) and `schedule-from-group` refuse `requirement-criterion-amended` | same file (A8) | drop the check in each caller |
| 5 | Views: summary + requirement view carry the field; `group brief` / `requirement show` lines; `reviewAnswers` amend line (plan, person, check-conflict) | `tests/commands/groupBrief.test.ts`, `tests/control/groupProblemAnswers.test.ts` (A9, A10) | drop the line from reads.ts; remove the amend answer |
| 6 | Panel: note under each amended criterion (en, zh) | `web/tests/requirementsCriterionAmended.test.tsx` | render nothing for the field |
| 7 | Docs: skill references, `npm run gen:cli-docs` | `tests/entry/skill.test.ts` | — |

Resplit/export (§2.7): already refused for a started group; pinned by the existing paths, no new code.
