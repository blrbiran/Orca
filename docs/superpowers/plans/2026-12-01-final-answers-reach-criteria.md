# Plan: a closing round folds the last answers into the criteria (#542)

Session `eea3b4cf` (Claude Opus 5.5), 2026-12-01. Design: `docs/superpowers/specs/2026-12-01-final-answers-reach-criteria-design.md`
— **the binding text is "Revision 2" as amended by "Review of revision 2"** (both at the end of the file); §2–§4 and
"Review round 1" are history where they disagree.

Success criterion (Rule 4): on the branch, `TMPDIR=/tmp npm test` exits 0, `npm run typecheck` exits 0, and every
mutation named below is observed red in a `git clone --local` copy whose `git status` is empty afterwards.

## Tasks (TDD: each test written and seen red before the code)

1. **Schemas and mirrors.** `roundBodySchema` (`src/control/requirementSchemas.ts:88-101`) gains
   `closing: z.literal(true).optional()`; mirror in `web/src/controlTypes.ts` `RoundBodyV1`. `RequirementSummaryV1`
   (`webProtocol.ts:1679`, `controlTypes.ts:53`, built in `controlViews.ts:604-611`) carries `closing` and, for a failed
   closing round, the number of the answered round it follows. Command results `requirement-answered` and
   `requirement-revised` (`webProtocol.ts:2998,3005`; `controlTypes.ts:1130,1136`) gain optional `closingRoundNo`.
   `finished` stays `z.literal(true)` and is omitted on the closing path. Goldens for the strict schemas.
2. **Commands.** In `applyRequirementAnswer` (`requirementCommands.ts:272-311`): when the answered round has at least one
   `text` answer and would end clarification — `--finish` (path 1) or frontier-empty / chain at cap (path 2) — write
   `newRound(n+1)` with `closing: true` and queue its call in the same transaction; answer with `nextRoundNo: null,
   closingRoundNo: n+1`. Recommended-only rounds: unchanged bytes. Same rule in `requirement revise`
   (`:382-384`) for a copied row with a `text` answer. A second answer while the latest round is a drafting closing round:
   `invalid("closing-round-in-flight:<N>")` instead of `round-not-awaiting-answers`.
3. **Calls.** `prepare` (`requirementCalls.ts:426-434`) and `recordClarify` (`:344`) read `round.closing` and pass caps
   `{questions:0, glossary:0, adrs:0, rounds:<chain position>}` plus the closing note (a const in `requirementClarify.ts`,
   appended after the superseded block and before the retry block, both frames). Note text: "Closing round: the person
   has answered every question above. Rewrite the statement and acceptance criteria so that they agree with every answer,
   in the person's words where they gave their own; ask nothing; set frontierEmpty true." No new instruction version.
4. **Reads.** `requirement show` / `group brief` (`reads.ts`): drafting → `clarification closing: round N folds your
   answers into the acceptance criteria`; ready (closing round awaiting answers) → `closing round N is ready: read the
   rewritten criteria, then finish with orca requirement answer <g> --round N --finish` (this supersedes the #515
   zero-question hint, printed once); failed → `closing round N failed: the acceptance criteria are still the ones written
   before your answers in round n` with exits `orca recovery retry --group <g>` and `orca requirement consensus <g>`,
   replacing the #604 failed-round line for a closing round.
5. **Document.** `requirementDocument.ts` Rounds: a closing round is headed "closing round" (zero questions already render
   as `noQuestions`); a failed closing round is headed "closing round N failed — the criteria below predate the answers of
   round n". `WORDS` en/zh.
6. **CLI.** `src/commands/domains/work.ts:300-309`: a message for `closingRoundNo` on answered and revised
   ("round N rewrites the statement and acceptance criteria from your answers; when it lands, read them (orca requirement
   show <g>) and finish with orca requirement answer <g> --round N --finish"), `jsonBody.next = orca requirement show <g>`.
7. **Web.** Round label in `RequirementsPanel.tsx:967` for a closing round (and failed one); `web/src/locales/en.ts`,
   `zh.ts`; `web/tests/i18nPseudo.test.tsx`; `tests/panel/scanPanelText.test.ts` allow-list for new panel text.
8. **Criteria** (spec R2.5 as amended), each with its mutation:
   C1 `--finish` + text answer ⇒ closing round queued, `closingRoundNo`, no `finished` (mut: close at once).
   C2 closing result lands awaiting-answers, no consensus by Orca; then `--finish` ⇒ `consensus.roundNo === n+1`
      (mut: settlement takes consensus over a closing round by itself).
   C3 recommended-only `--finish` byte-identical answer (golden).
   C4a frontier-empty + text answer ⇒ closing round (mut: drop the frontier side); C4b chain at cap + text answer ⇒
      closing round (mut: drop the cap side); recommended-only ⇒ none.
   C5 through `recordClarify` on a `closing: true` round, a result with a question is invalid (mut: `recordClarify`
      ignores `closing`); the prepared prompt carries zero caps + note (mut: `prepare` ignores `closing`).
   C6 other rounds' prompt bytes unchanged, single and multi-directory (goldens).
   C7 show/brief lines in drafting/ready, none otherwise; #515 hint not printed twice.
   C8 second answer while drafting ⇒ `group-state-invalid` detail `closing-round-in-flight:<N>`; consensus while drafting
      still `round-state`.
   C9 failed closing round: failure line with both exits; after consensus the document has the failure heading; a landed
      closing round has none (negative case).
   C10 revise ending on a copied round with a text answer queues a closing round.

Out of scope (named in the spec): the flow host's clarify kind (`src/flow/kinds/clarify.ts`), feedback intake.
