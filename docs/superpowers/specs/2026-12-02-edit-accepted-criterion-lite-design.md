# Amending one acceptance criterion of an accepted requirement, light version (#542 criterion 3)

Status: proposed, design only. Author: Claude Opus 5.5, Orca session `b1bc857e` (subagent), 2026-12-02. Written against
Orca `main` at `de3490c8`; every `file:line` below was read at that commit. Nothing here is implemented.
**Supersedes** the proposed, never implemented `2026-11-29-edit-accepted-criterion-design.md` (all sections, including its
§9 correction and §10 follow-up). That file stays as written (Rule 13); this one is the design to implement.
Human ruling (relayed by the controller, 2026-12-02): the light version — a person amends one AC's text append-only, the
original kept and visible; an explicit review rerun then judges against the amended text; nothing already passed is
re-litigated; export/resplit of a group with an amended AC is refused for now. Principle: overall optimum, least technical
debt, as little human intervention as possible.

## 1. Problem, with evidence

- Tester #542 criterion 3: an accepted group whose review says an AC is `not-met` and no work can fix it has two exits —
  `orca group review-accept` (waive) or a new requirement. `reviewAnswers` lists exactly those for
  `not-fixable-by-work` (`groupProblemAnswers.ts:47-48`). The tester's group spent `used.tokens = 19,026,245` (reported in
  the issue, `rb-dogfood-20261127-1`; not re-measured here) before review found the AC itself wrong.
- After acceptance nothing can change an AC: `requirement revise` refuses (`requirementCommands.ts:368`,
  `requirement-already-accepted`), draft edits refuse (`:483`).
- Every review reader takes the criteria from one function: `reviewInputsOf` (`requirementReview.ts:324-345`, the latest
  chain round with a result). Its callers are the prompt (`:1029`), output classification (`:1065`), lint texts (`:1076`),
  relative passes (`:1116`) and the fix contract (`openFixTask`, `:1435`). One choke point.
- Why the 11-29 design grew to L: it allowed an edit while a review could be claimed, running or passed, so it needed
  revision pinning across claim/prepare/settle, stop accounting and "passed for revision 0" labels (its §9.2-§10.2).

## 2. Design

### 2.1 The one state in which an amendment is allowed

Only when the group's review is **`not-passed`** (`requirementReviewCommands.ts:38`, the same predicate `review-rerun`
uses). In that state no review run exists (a claim moves the review to `reviewing`; settlement writes `not-passed`), no fix
task is open (`fixing`), and the review is not due (`roundDue`, `requirementReview.ts:420-428`, is true only for
`pending`/a done fix). So nothing can read the old text mid-flight, and no revision pinning is needed: the next round is
claimed only after `review-rerun` sets `pending`, and it reads the amended text at prepare and at settlement alike.
`passed`, `accepted`, `noted`, `fixing`, `reviewing`, `pending` and "no review" are refused — this is the "nothing already
passed is re-litigated" half. Archived and closed groups are already refused by the ledger's terminal gate
(`archivedMark.ts:50-54`) for every group-targeted verb.

### 2.2 The command

```
orca requirement amend-criterion <group> --ac AC1 --text '<corrected criterion>' --note '<why>' --as-person
```

Wire verb `requirement-amend-criterion`, route `groups/<g>/requirement/criteria/amend`, CLI `access: "token"` (as
`waive-acceptance`, `work.ts:941-942`), `VERB_ACCESS` `"human-only"` (`humanOnly.ts:10`; a new verb does not compile until
classified). Rule 1 rebuttal ("revise is `any`, keep it consistent"): an amendment moves the bar a delivered group is judged
against after money was spent; that is the same class of act as `waive-acceptance` (human-only), not as `revise`
(pre-acceptance). The verb lives in the `requirement` domain because it changes the requirement, not the review.
Refusals, each with no write: `requirement-review-not-open:<state>` (§2.1, reused code); `requirement-criterion-unknown:<ac>`
naming the ids that exist; `requirement-criterion-unchanged` (text equal to the current text); empty text or `--note`, and
text over the review note's bound (`reviewNotePayloadSchema`, `webProtocol.ts:904`) are schema refusals.

### 2.3 Where it is stored: append-only on the requirement block

The requirement block (`requirementRecords.ts:22-60`, `acceptedConflicts` at `:42`) gains, beside `acceptedConflicts`:

```
criterionAmendments?: [{ n: 1.., ac: "AC1", from: "<text before this amendment>", text: "<new text>",
                         note, by, at, afterRound: <review.rounds.length when written> }]
```

Absent until the first amendment, so every existing block parses and hashes as today. Written only by this command through
`applyWebCommand` (idempotent replay, one transaction with the activity row). Append-only is a code rule checked on every
write: the new array must equal the old one plus one entry, and `n` is old length + 1. `from` chains the entries: entry k's
`from` must equal the live text after entries 1..k-1 (the accepted text for the first). The reader (§2.4) verifies the chain
and fails closed (`recovery-blocked`, `requirement-criterion-amendments-invalid:<n>`) on a gap, an unknown id or a `from`
mismatch. Rejected: a hash chain over a new table — the block is already the group's authority record, read in the same
transaction as the review; a second store is a way for the two to disagree. Activity: the existing `requirement-review` kind
with `{ action: "criterion-amended", ac, n, by }` (as `rerun`/`fix-opened`, `requirementReviewCommands.ts:64`, `:83`) — no new kind.

### 2.4 Who reads the amended text

`reviewInputsOf` applies the amendments in `n` order to `latest.acceptanceCriteria` and returns, per criterion, the current
text plus `amended?: { from: <accepted text>, n, by, note }`. Because all five review callers go through it (§1), the prompt,
the expected verdict ids, relative passes and fix contracts all see the amended text with no other change. Untouched:
the accepted document, its canonical record and hashes (`requirementCommands.ts:551-553`), the clarification rounds, the
archived plan and its task contracts. Relative passes apply to amended text like any other (no exclusion, unlike 11-29 §9.2):
the person who could write the suite command into an AC can already waive the review outright, so no new authority is granted.

### 2.5 The review prompt and the views

- **Prompt** (`buildReviewPrompt`, `requirementReview.ts:273-274`): an amended criterion renders as
  `- AC1: <current text>` then `  (amended after acceptance by <by>: "<note>"; the accepted text was: "<from>". Judge against the current text.)`.
  Unamended criteria keep their bytes, so a group without amendments gets a byte-identical prompt.
- **`requirement show` / `group brief`**: one line per amendment beside `acceptedConflictLines` (`reads.ts:324`, `:886`):
  `AC1 amended #1 after review round 2 by <by> at <at>: "<from>" -> "<text>" (<note>)`. The rendered document stays the
  accept-time document; the line says so (`the document above shows the accepted text`).
- **JSON / Web**: `criterionAmendments` added to the strict requirement summary and view (`webProtocol.ts:1707`, `:2058`)
  and the hand-written `web/src/controlTypes.ts` (`:77`, `:393`) — the same four places `acceptedConflicts` took, so the
  panel's strict parse keeps working. The panel shows the same line; it gets no amend button (CLI only for now).
- **Next step**: `reviewAnswers` (`groupProblemAnswers.ts:47-48`) adds, when a not-met criterion is left to `person`, the line
  `orca requirement amend-criterion <g> --ac <id> --text '<corrected>' --note '<why>' --as-person`; after an amendment the
  command's own output names `orca group review-rerun <g> --note '<what changed>'`.

### 2.6 The rerun, and what stays refused until it runs

The rerun is the existing `review-rerun` (`requirementReviewCommands.ts:57-68`), unchanged: `not-passed` → `pending`, the
driver claims a round, all criteria are judged on the same tip against the current text. Until a round settles after the
latest amendment (`review.rounds.length === afterRound` of the last entry):
- `review-fix` is refused `requirement-review-stale:amended` before any task, contract or reserve — the last round's
  findings were judged against the old text, and `openFixTask` would pair them with the new one (`:1435`).
- `review-accept` stays open: a waiver needs no verdict and names its own note (`requirementReviewCommands.ts:43-54`).

### 2.7 What is refused for a group with amendments ("export/resplit refused for now")

- `requirement-resplit`: already refused for any started group (`requirementResplit.ts:47`, `proposal-confirmed`), and a
  review exists only after start — structurally impossible; pinned by a test, no new code.
- Requirement export to the repository: by start it is already `done` (`webDispatch.ts:191` refuses start otherwise;
  `requirementExport.ts:251` exports only `pending`), so the exported file stays the accepted text; no new code.
- `plan-library-save` with a `group` or `requirement-draft` source (`planLibrary/commands.ts:100-121`): refused
  `requirement-criterion-amended` when the source group has amendments — the saved plan's success conditions would carry
  the accepted text, silently undoing the amendment for every reuse. New code: one check.

## 3. Rejected alternatives

1. **The 11-29 overlay (edit in any review state with revision pinning).** L-sized; every extra state needs claim/settle
   fencing and grant holds. Restricting to `not-passed` removes all of it (§2.1).
2. **Amend and rerun in one command.** Fewer keystrokes, but the human ruled the rerun explicit; and a person may amend two
   criteria before paying for one rerun.
3. **Carry earlier `met` verdicts into the rerun and ask only about amended criteria.** Needs a merge step in settlement and
   a second expected-id rule; the rerun today re-judges everything on the same tip and nothing else changes.
4. **Rewrite the frozen document/export.** Breaks the accept-time hash chain (`requirementExport.ts:256-257`); refused by ruling.
5. **New activity kind / new table.** Two registrations each (`activity.ts:54`, `webProtocol.ts`), no reader needs them.

## 4. Acceptance criteria

Gate `npm test` (Rule 18) with these cases selected; temp control dirs only (Rule 17); each mutation in a
`git clone --local` copy and seen red (Rule 9).

| # | Criterion (asserted after the operation) | Mutation that must turn it red |
|---|---|---|
| A1 | On a `not-passed` review, amend stores entry `n=1` with `from` = accepted text; `requirement show --json` has both; the accepted round's criteria and the document's `sha256`/`recordHash` are byte-equal to before. | Overwrite `acceptanceCriteria` in the round instead of appending. |
| A2 | A second amendment of the same AC has `from` = the first amendment's text; a stored chain with a broken `from` makes `reviewInputsOf` throw `requirement-criterion-amendments-invalid:2`. | Drop the chain check in the reader. |
| A3 | Each refused state (`passed`, `accepted`, `noted`, `fixing`, `reviewing`, `pending`, no review) and each bad input (unknown AC, unchanged text) refuses by its code and leaves the group body byte-equal. | Accept `passed` in the state predicate (one mutation per guard). |
| A4 | A tokenless agent and a member are refused; an owner with `--as-person` is booked as `by`. | Classify the verb `any`. |
| A5 | After amend + `review-rerun`, the prepared prompt contains the amended line with the accepted text, and the settled round's verdict ids and relative-pass texts come from the amended text. | Read `latest.acceptanceCriteria` directly at `:1065` (or `:1116`). |
| A6 | A group with no amendments gets a byte-identical review prompt (golden). | Render the amendment block unconditionally. |
| A7 | Between amend and the next settled round, `review-fix` is refused with no new work item, contract or reserve; after a settled rerun it is allowed. | Remove the `afterRound` comparison. |
| A8 | `plan-library-save` from an amended group is refused `requirement-criterion-amended`; an unamended control saves. | Drop the check. |
| A9 | `group brief` prints the amendment line with both texts, the person and the round it followed. | Drop the line from `reads.ts`. |
| A10 | `reviewAnswers` for `not-fixable-by-work` with a `person` criterion includes the amend line. | Remove it. |

Review step, not a criterion: resplit of a started group is already `proposal-confirmed` (pin with one existing-path test).

## 5. Open questions (for the human)

None blocking. Recorded choice the human may overturn: the rerun re-judges every criterion (§3.3), so a previously `met`
criterion can come back `not-met` on the rerun, as it can on any `review-rerun` today.

## Revision 1 — review round 1 (2026-12-02, Orca session b1bc857e)

Author: Claude Opus 5.5 (implementing subagent of session `b1bc857e`), against `main` at `de3490c8`, answering the
independent review of this spec (round 1: four [MUST], four [SUGGEST], one [IGNORE]). The text above is kept as written;
where this section disagrees with it, this section is the design. Principle applied: overall optimum, least technical
debt, minimal human intervention.

### R1.1 [MUST 1] A5's mutation was a no-op — corrected

Right: amendments change text, never ids, so reading `latest.acceptanceCriteria` at `:1065` (ids only) cannot turn A5 red.
The new code is one branch: applying the amendments inside `reviewInputsOf`. A5 is restated with one mutation per consumer
whose output a test can observe:
- **A5a (prompt, `prepare`)**: after amend + rerun, the prompt actually sent contains the amended line, the accepted text and
  the R1.5 sentence. Mutations: (i) `reviewInputsOf` skips the amendments; (ii) `prepare` builds the prompt from the round's
  accepted criteria instead of `inputs.criteria`. Each must turn A5a red.
- **A5b (the reader's output)**: `reviewInputsOf(...).criteria` carries the amended text and `amended: {from, n, by, note}`.
  This value is exactly what lint (`:1076`) and relative passes (`:1116`) take; neither site gains code, so a mutation at
  them would be a mutation of unchanged code. Mutation (i) turns A5b red.
- **A5c (fix contract, `openFixTask` `:1435`)**: after a settled rerun, `review-fix` opens a task whose contract goal quotes the
  amended text. Mutation (i) turns it red.

### R1.2 [MUST 2] `schedule-from-group` also copies the archived plan — refused the same way

Right: `fromGroup` (`schedules/commands.ts:178`, `:188-190`) saves `docFromArchivedPlan(archived.plan)` into the library, and
the archived plan's `successConditions` and each task's `successCondition` carry the accepted criterion text (the traced
block, `requirementSplit.ts:561-564`, `:576`). `schedule-from-group` on a group with amendments is refused
`requirement-criterion-amended` before anything is written, exactly as `plan-library-save` (§2.7). One shared check
(`refuseAmendedSource`), called by both. A8 is extended: schedule-from-group from an amended group is refused with no
library entry and no schedule; mutation: drop the call in `fromGroup`.

### R1.3 [MUST 3] Interval model review — premise checked and found false; no code

`modelReview/run.ts:97-98` reads `requirement.document` and uses it only when it is a **string**. On every requirement block
`document` is `{ sha256, recordHash, frozenAt }` or `null` (`requirementRecords.ts:46`; written only at
`requirementCommands.ts:555`), so that branch is never taken for a requirement group: the model review is given
`goal: <statement>` and each contract's `objective.goal`, and neither carries criterion text (the traced criteria go to
`successCondition`, not `goal`, `requirementSplit.ts:567`). An amendment therefore changes nothing the model review reads,
and there is nothing to attach. Correction to §1 "one choke point": it is the single reader **of the review verdict
inputs**; the other post-acceptance places that hold criterion text are the frozen document and its export (accept-time,
kept by ruling), the archived plan and its task contracts (accept-time; copies out of it refused, R1.2), the review prompt's
plan and accepted-conflicts sections (R1.5) and the panel's requirement view (R1.6). The dead string branch in
`run.ts:98` is flagged here for its owner, not changed (Rule 3).

### R1.4 [MUST 4] The amend line is offered for `plan` criteria too

Right: the tester's case was `AC1 (plan)`, and §2.5 offered the line only for `person`. Rule: `reviewAnswers` adds
`orca requirement amend-criterion <g> --ac <first left id> --text '<corrected criterion>' --note '<why>' --as-person`
whenever the last round left any not-met criterion to the plan or a person (`left.length > 0`), in every shape that lists
them: `not-fixable-by-work`, the general branch (`check-conflict` beside a plan criterion), and the person-only
`check-conflict` early return (`:46`). Position: after `requirement open` (when present), before `review-accept` — amend is
cheaper than a new requirement but does not hide it. A10 gains a plan case, a person case and a check-conflict case;
mutation: remove the line (one per branch it is added to is the same line, built once).

### R1.5 [SUGGEST 5] Old criterion text elsewhere in the same prompt — annotate, do not rewrite

Chosen: keep the plan section and the accepted-conflicts section byte-for-byte (they are the accepted plan and the
person's accept-time decision — historical facts), and when any amendment exists add one line right after the criteria:
`Criteria marked amended were changed after acceptance; where the accepted plan or the accepted conflicts below quote a
criterion's accepted text, the current text above decides.` A group with no amendment gets no such line (A6 golden).
Asserted in A5a. Rejected: substituting the amended text inside each task's success condition — string surgery on a
record that is supposed to show what was accepted.

### R1.6 [SUGGEST 6] Projection writers and the panel — accepted

`controlViews.ts:637` (summary's `requirement`, read by `group brief` through `field(body, "requirement")`) and `:2244` (the
requirement view, read by `requirement show`) both carry `criterionAmendments`; without them the strict schemas would pass
but the lines would be missing (A9 covers both readers). `RequirementsPanel.tsx:920` renders each amended criterion with its
current text and one note under it (`requirements.criterionAmended`, en and zh); a web test asserts it in both languages and
its absence without amendments; mutation: render nothing for the field.

### R1.7 [SUGGEST 7] "Append-only checked on every write" — claim narrowed

Chosen: the only writer is the amend command; it builds `old + one entry` with `n = old.length + 1` and `from` = the live
text. The read-side chain check (A2) catches a gap, an `n` out of order, an unknown id or a `from` mismatch, and fails closed.
It cannot detect a truncated tail (dropping the last entries leaves a valid chain); accepted, because every other writer of
the block spreads it unchanged (`{ ...group.requirement, ... }`), and each amendment also leaves a `requirement-review`
activity row (`criterion-amended`) that a truncation would contradict. No per-write check is added.

### R1.8 [SUGGEST 8] Folder and multi-directory groups — stated

A folder or multi-directory group's not-passed round settles as `noted` (`settledReview`, `requirementReview.ts:550`), and a dir
flow group's review is `not-run`; both are refused by the §2.1 gate (`requirement-review-not-open:noted` / `:not-run`). Those
groups never get this exit; their way out stays `review-accept`. A3's `noted` case pins it.

### R1.9 [IGNORE 9] Agreed

An amendment followed by a rerun whose call fails stores a round with `criteria: []`; `rounds.length` has then moved past
`afterRound`, so `review-fix` is allowed on a round with no verdicts — the same as after any failed round today.

### R1.10 Error codes and one test-count change

New durable codes (409 unless noted): `requirement-criterion-unknown` (422), `requirement-criterion-unchanged`,
`requirement-review-stale`, `requirement-criterion-amended`, `requirement-amend-person-required` (the command checks
`settlingPersonFor` as `waive-acceptance` does, so A4's "booked as `by`" is the person, never the agent principal).
The new route is a requirement route, so `tests/entry/skill.test.ts` "keeps the requirement rows together" goes 11 -> 12 under
this design's ruling (human, relayed by the controller 2026-12-02); flagged in the implementation report for the human.
