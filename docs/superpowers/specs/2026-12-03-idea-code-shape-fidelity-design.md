# Function signatures the idea spells out survive clarification, or the person sees the change before accept (#640)

Status: proposed, design only. Author: Claude Opus 5.5 (implementing subagent of Orca session `74135111`), 2026-12-03.
Written against Orca `main` at `0bce3a99`; every `file:line` below was read at that commit. Nothing here is implemented.
Owner's instruction (relayed by the controller, session `74135111`): do #640 if the design is right; proposed direction
(a) a deterministic accept-time check of the code shapes the idea quotes, (b) one clarify-prompt rule.
Audit this design answers: `/private/tmp/claude-501/s/384462864444/scratchpad/audit-orca2.md` §#640 (criterion 1 valid,
criterion 2 dropped, criterion 3 narrowed to the signature-drift fixture against the deterministic check).

## 1. Problem, with evidence

- Tester #640 (group `aging-dogfood-20261203-1`, round 63): the idea said
  `` `src/aging/policy.js` exports `evaluateAging(issues, { now, staleAfterDays })` `` and
  `` `staleIds(issues, { now, staleAfterDays })` ``, `` `oldestFirst(issues, { now })` ``. Clarification round 2's statement
  named `evaluateAging` and `staleIds` in prose with no signature; none of the 19 ACs states a parameter shape. The
  delivered code is positional (`staleIds(issues, now, days)`); the object form throws. Review judged 19/19 `met`.
- Clarification is told to rewrite the whole statement each round (`requirementClarify.ts`, the answer block after `:55`)
  and to "keep identifiers, paths and code as they are" (`:55`) -- a rule about *language*, not about carrying the idea's
  contracts into the statement. Nothing asks the model to keep a signature, and nothing checks it.
- The split never sees the idea: it reads the requirement document, which carries only the statement and criteria
  (`requirementDocument.ts:61`, `requirementSplit.ts:162`).
- Review sees both texts (`requirementReview.ts:273-274`) but scores only the criteria. A signature no AC names is never
  judged. This is not a reviewer failure: the contract is not in its scored input.
- Accept (`applyRequirementDraftAccept`, `requirementCommands.ts:503`) already has two deterministic, person-overridable
  gates of the same kind: #551 refuses `requirement-full-suite-unset` unless `withoutFullSuite` (`:545-551`), and #557
  records the conflicts a person accepted (`acceptedConflicts`, `:555-561`). The CLI refuses a draft reporting split
  conflicts unless `--despite-conflicts` (`work.ts:772-775`).

Audit criterion 2 ("`void staleAfterDays` must not be judged AC6 met") is **not** taken: the tester's own answer R1.Q3
said `staleAfterDays` never affects the bucket counts, so ignoring it in `evaluateAging` implements the person's decision.
What R1.Q3 did not say is that any signature becomes positional -- that is the drift this design catches.

## 2. Design

Two parts. Part A is code (Rule 5: comparing two texts' code spans is a deterministic transform). Part B is one prompt
rule that makes Part A's refusal rare; Part A does not depend on it.

### 2.1 What counts as a quoted code shape (v1: JS/TS call-shaped signatures)

A new pure module `src/control/ideaCodeShapes.ts` (no store, no I/O).

**Where it looks in the idea.** Only inside code: inline code spans (single or double backticks) and fenced blocks whose
info string is one of `js ts javascript typescript jsx tsx mjs cjs` (case-insensitive). Prose, untagged fences and
fences in other languages are not read.

**What it extracts.** Every occurrence, inside such code, of `NAME<generics>?(PARAMS)` where `NAME` is an identifier or a
dotted path (`a.b.c`; the last segment is the shape's key, the whole path is printed), optionally preceded by `export`,
`async`, `function`, `const NAME =` (arrow) or a method head. `if/for/while/switch/catch/return/typeof/function` as `NAME`
are skipped. `PARAMS` is split at top-level commas, respecting `() {} [] <>` and quotes.

**Shape.** Each parameter is normalised to one kind; identifier names are ignored (a rename is not a shape change):

| parameter text | kind |
|---|---|
| `a`, `a?`, `a: T`, `a = 1`, `a: T = v` | `_` |
| `{ now, staleAfterDays }`, `{ a: alias, b = 1 }: Opts` | `{now,staleAfterDays}` -- destructured **keys**, sorted, defaults/aliases/types dropped; `...rest` inside adds `...` |
| `[a, b]` | `[2]` |
| `...rest`, `...rest: T[]` | `...` |

The shape is `KEY(k1,k2,...)`, e.g. `evaluateAging(_,{now,staleAfterDays})`, `staleIds(_,_,_)`.
**A parameter that is none of these** (a number, string, `true/false/null/undefined`, an operator expression, a nested
call) means the occurrence is a call example, not a signature: the occurrence is dropped. So
`` `staleIds(issues, '2026-12-03', 30)` `` is no shape. Return types, `returning { counts }`, and bodies are not read.
At most 32 shapes per idea (first by position); more are counted and reported as `+N not checked`.

**Where it looks in the agreed requirement.** For each idea shape's `KEY`, the statement and every acceptance criterion of
the latest chain round with a result (the same round `renderRequirementDocument` and `reviewInputsOf` use) are searched
for `KEY(` at a word boundary **anywhere** in the text, backticked or not, and each hit is parsed with the same
normaliser. A whole-word occurrence of `KEY` with no `(` counts as "mentioned".

### 2.2 Outcomes per idea shape

| outcome | condition (statement + criteria) | effect |
|---|---|---|
| `kept` | at least one hit with the idea's shape, none with another, at least one hit in a criterion | nothing printed |
| `statement-only` | as `kept`, but every equal hit is in the statement, none in a criterion | warning: "no criterion names it, so the review will not judge it" |
| `changed` | a hit with a different shape (whether or not an equal one also exists) | **blocks accept** |
| `unstated` | `KEY` mentioned, no `KEY(...)` hit that parses | **blocks accept** |
| `not-mentioned` | `KEY` does not occur at all | warning only |
| `answered` | would be `changed`/`unstated`, but a person-authored text states a `KEY(...)` whose shape equals the one in the statement/criteria (for `unstated`: any shape for `KEY`) | warning: "changed by your answer R1.Q3" |

Person-authored text, for `answered`: on the active chain, every answer with `kind: "text"` (its words are the person's,
`requirementSchemas.ts:100`) and every ADR the person accepted (its `decision`). A `recommended` answer is the model's
words and does not count. The match is the same parser, so it is deterministic.

The tester's case: `evaluateAging` and `staleIds` are mentioned with no signature -> `unstated`; `oldestFirst` likewise.
No text answer states a signature -> accept is refused, naming all three.

### 2.3 Where it runs, and warn vs refuse

1. **Requirement view** (`controlViews.ts:2241-2249`): `requirement.ideaShapes` = the list of non-`kept` outcomes
   (absent when the idea quotes no shape, so existing views keep their bytes). `requirement show` and `group brief` print
   it beside `acceptedConflictLines` (`reads.ts:343`, `:930`) while a draft awaits review. The strict schemas take the
   field in the same places `acceptedConflicts` did (`webProtocol.ts:1725`, `:2084`; `web/src/controlTypes.ts:77`, `:397`).
2. **Accept, server-side** in `applyRequirementDraftAccept`, right after the #551 check (`requirementCommands.ts:551`):
   when any outcome is `changed` or `unstated` and the payload has no `despiteIdeaChanges: true`, throw
   `ControlError("requirement-idea-shapes-changed", "<KEY>,<KEY>,...")` (422, as `requirement-full-suite-unset`). No write.
   With the flag, the block records `acceptedIdeaShapes: { draftNo, acceptedAt, acceptedBy, entries }` (the #557 pattern),
   shown by the same `requirement show` / `group brief` line after acceptance.
3. **CLI**: `orca requirement accept <g> --despite-idea-changes` sends the flag (`work.ts:765-776`; absent adds no bytes).
   The Web gets the refusal text in `en`/`zh` locales and, like `requirement-full-suite-unset`, no "accept anyway" button in
   v1: the text names the CLI command.

**Why refuse (with an override), not warn.** Rule 1 rebuttal, the strongest case for a warning only: a person who meant
the change pays one more command, and a false positive annoys. Against it: (i) the tester's run shows a person accepting
19 ACs without reading for a signature; a line in a long `requirement show` is exactly what was not seen. (ii) After accept
the cheap exits close: `revise` refuses (`requirementCommands.ts:370`), resplit copies the clarification unchanged, and
`amend-criterion` opens only after a review did not pass (spec 2026-12-02 edit-accepted-criterion-lite §2.1) -- that is,
after the whole group ran. A receipt warning after accept (the audit's proposal) arrives when it can no longer be acted
on cheaply. (iii) The override is one flag, recorded with who and when, as #551 and `--despite-conflicts` already do
(Rule 11). Only `changed`/`unstated` refuse: those are the cases where the agreed text demonstrably names the same
function and does not carry the idea's shape. `not-mentioned` warns because the idea often quotes an existing API it
only refers to (`` `fs.readFile(path, cb)` ``), and the check cannot tell a reference from a contract.

**The person's answers override.** A shape the person wrote themselves in a text answer or an accepted ADR is
`answered`: printed, never refused. Anything subtler (an answer in prose that implies a new signature, such as R1.Q3's
"staleAfterDays only affects staleIds") is not read -- code cannot read prose -- and costs the person one
`--despite-idea-changes`.

Access: the flag is `any`, as `requirement-draft-accept`, `--despite-conflicts` and `withoutFullSuite` are
(`humanOnly.ts:53`). Rebuttal: an agent could pass it -- but an agent can already pass `--despite-conflicts`; making this
one human-only and not that one would be the inconsistency Rule 7 forbids. Recording `acceptedBy` keeps it auditable.

### 2.4 User-facing text

Refusal (CLI, one line per shape, then `next:`):

```
draft 2 is not accepted: the idea spells out 3 function signature(s) the agreed requirement changes or leaves out
  evaluateAging: idea `evaluateAging(issues, { now, staleAfterDays })`; the statement names evaluateAging with no signature
  staleIds: idea `staleIds(issues, { now, staleAfterDays })`; the statement names staleIds with no signature
  oldestFirst: idea `oldestFirst(issues, { now })`; AC8 names oldestFirst with no signature
next: orca requirement revise g1 --round 2 --file <answers.json>   (to keep them: answer with the idea's signatures; include every round id: answers:R2.Q1, ...)
  or: orca requirement accept g1 --despite-idea-changes   (the changes are what you want; recorded with your name)
```

A `changed` line reads `idea ... ; AC3 says \`staleIds(issues, now, days)\``. Warnings, in `requirement show`:
`idea signature not in any criterion: evaluateAging(...) (the statement keeps it; the review judges criteria only)`,
`idea signature not mentioned: fs.readFile(path, cb) (not checked further)`,
`idea signature changed by your answer R1.Q3: staleIds(issues, { now }) -> staleIds(issues, now)`.
The `revise` line uses the existing form and id list of `reads.ts:427` (Rule 11); every other printed command works when
copied. Why not `amend-criterion`, which the controller's brief suggested: it is refused before a review exists
(`requirement-review-not-open`), so at accept time it would never work.

### 2.5 Part B: the clarify rule (instruction version 6)

New `CLARIFY_INSTRUCTION_V6` / `CLARIFY_INSTRUCTION_MULTI_V3` = v5 / multi v2 with the head bumped and one rule added
after "Keep identifiers, paths and code as they are." (`requirementClarify.ts:55`):

> When the idea writes a function signature in code, keep it exactly in the statement and name it in at least one
> acceptance criterion, unless a person's answer changes it; when an answer changes it, write the new signature in the
> statement and say which answer changed it.

`clarifyHost.ts:38` and `:43` select v6 / multi v3. V3, V5, MULTI_V1, MULTI_V2, the flow frame and the closing notes
keep their bytes (the closing round carries the instruction, so it gets the rule with no change to `CLOSING_NOTE`).
This does not contradict ":40 do not ask about naming": it is preserving, not asking.

## 3. Relation to #542

#542 was about the agreed criteria not matching what the person said: its closing round (spec 2026-12-01
final-answers-reach-criteria) folds the last answers into the criteria, and amend-criterion (spec 2026-12-02 lite) is
the exit once a review has not passed. The human ruled "本轮不做" (not this round) on an exit for wrong criteria
**between accept and run**. This design adds no such exit and needs none: it moves detection to **before** accept, where
the existing `requirement revise` is the exit. A drift found only after accept keeps today's exits (review-accept,
amend-criterion after a not-passed review, or a new requirement). #641 (the fixture's README vs CLI) is a fixture defect,
not Orca's (audit §#641); nothing here addresses it.

## 4. Non-goals

- Languages other than JS/TS call-shaped signatures: Python `def f(a, *, b)`, Go, Rust, shell commands, CLI flags.
  Untagged fences. Each is a later extension of the extractor, not of the gate.
- Return shapes, types, exported names, file paths (the issue's suggestion 1 lists them; paths are already checked by
  the split's own hints). Overloads beyond "any equal hit and no different hit".
- Judging whether an implementation uses a parameter (audit criterion 2, dropped §1).
- A review-prompt section for `acceptedIdeaShapes` (review already receives the idea; its prompt keeps its bytes).
- An "accept anyway" button in the panel; drafts' own `requirementConflicts`; flow-engine clarify hosts.

**Honest false positives / negatives.** False refusals: a statement that writes the same function with *more*
documentation in the parens (`evaluateAging(issues, options)` meaning the same object) reads as `changed` (`_` vs
`{...}`); a dotted reference whose last segment collides with an unrelated statement word. False passes: a signature
only in prose or an untagged fence; a change the statement makes without ever naming the function (`not-mentioned`,
warning only); an answer that changes the shape in prose (it refuses, so that one is a false refusal, not a pass).

## 5. Files

`src/control/ideaCodeShapes.ts` (new: extract, normalise, compare); `src/control/requirementCommands.ts` (accept gate and
record); `src/control/requirementRecords.ts` (`acceptedIdeaShapes`); `src/control/webProtocol.ts` (payload flag,
summary/view fields); `src/control/errors.ts` (`requirement-idea-shapes-changed`: 422); `src/panel/controlViews.ts`
(`:638`, `:2247` projections); `src/commands/domains/work.ts` (flag, refusal hint, `next:`);
`src/commands/domains/reads.ts` (lines); `src/control/requirementClarify.ts`, `src/control/clarifyHost.ts` (v6);
`web/src/controlTypes.ts`, `web/src/locales/{en,zh}.ts`. Tests: `tests/control/ideaCodeShapes.test.ts` (new),
`tests/control/requirementAccept.test.ts`, `tests/commands/` (one CLI case), `tests/control/clarifyPromptGolden.test.ts`.

## 6. Acceptance criteria

Gate `npm test` (Rule 18) with these selected; temp control dirs only (Rule 17); each mutation in a `git clone --local`
copy under `/private/tmp`, seen red (Rule 9).

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| C1 | The #640 fixture (idea above verbatim; statement naming the three functions in prose; ACs AC4/AC6/AC8 as in the issue): accept is refused `requirement-idea-shapes-changed:evaluateAging,staleIds,oldestFirst`; the draft stays `awaiting-review`, the group body is byte-equal. | Return no outcome for `unstated` (treat "mentioned" as kept). |
| C2 | Same idea, statement `staleIds(issues, now, staleAfterDays)`: outcome `changed` for staleIds, refused; with the idea's exact signatures of all three in the criteria (staleIds in AC8): `kept`, accepted. | Compare `NAME` only, not the parameter kinds. |
| C3 | `{ now, staleAfterDays }` vs `{ staleAfterDays, now }` and `opts: { now }` renamed params are equal; `{ now }` vs `{ now, staleAfterDays }` is `changed`. | Do not sort keys / drop keys from the shape (one mutation each). |
| C4 | A span with a literal argument (`staleIds(issues, '2026-12-03', 30)`) yields no shape; prose and a `sh` fence yield none; a `ts` fence does. | Accept literal parameters as `_`; read every fence. |
| C5 | `--despite-idea-changes` accepts; the block has `acceptedIdeaShapes` with the actor; `requirement show` prints it after accept. | Drop the record write. |
| C6 | A text answer stating `staleIds(issues, now, days)` turns `changed` into `answered`: accepted without the flag, warning printed. A `recommended` answer with the same text does not. | Count `recommended` answers as the person's. |
| C7 | An idea with no code shape: accept result, view and `requirement show` output are byte-identical to before (golden on an existing accept fixture). | Emit `ideaShapes: []` unconditionally. |
| C8 | `not-mentioned` and `statement-only` warn in `requirement show` and do not refuse. | Make `not-mentioned` refusing. |
| C9 | The CLI refusal prints the per-shape lines and both `next:` commands; the `accept --despite-idea-changes` line, run as printed, succeeds. | Drop the flag from the payload. |
| C10 | Clarify golden: v6 / multi v3 contain the rule; the requirement and multi frames select them; V3, V5, MULTI_V1, MULTI_V2 bytes unchanged. | Leave `clarifyHost.ts` on v5. |

Rule 9 note for C1: the refusal assertion runs on the accept command's result, after the call; nothing asserted before
the call reads back the fixture's own values.

## 7. Open questions

None blocking. Recorded choices the human may overturn: refuse-with-override over warn (§2.3); `not-mentioned` only
warns; the panel has no accept-anyway button in v1.

## Review resolution

Revision 1, 2026-12-03, Claude Opus 5.5, Orca session `74135111`, on spec commit `156a3d3b` (code base `0bce3a99`).
The controller chose the reviewer's simpler v1. This section governs implementation wherever it differs from the first draft.

1. **Compare sets per key.** Keep the full dotted name as the key. If the statement or any AC contains a comparable
   shape, refuse only when none of the comparable shapes matches any of the idea's shapes for that key. An additional
   differing shape beside an equal one warns (`mixed`). An equal shape found only in the statement also warns
   (`statement-only`). A named function with no comparable shape warns (`unstated`), including `KEY()` and literal call
   examples. If the function is absent, warn (`not-mentioned`). The original #640 omission fixture therefore warns before
   accept, and an explicitly positional variant refuses. A bare identifier parameter and a named parameter annotated
   with an inline object type both represent one positional slot. Compare keys only for explicit destructuring.
2. **Limit extraction.** In idea code spans and supported JS/TS fences, require an explicit destructured object or two
   or more parameters. Ignore literal arguments and unsupported parameter expressions. In agreed text, parse call-shaped
   occurrences with the same grammar, including unary signatures, either quoted or bare. Count bare mentions for dotted
   or camelCase names and quoted mentions for other names. An English word or a member name on another object cannot
   supply a comparison. The explicit change is the only refusal case because the grammar cannot infer intent.
3. **Answer authority.** Drop `answered`. A change written in an answer can be carried into the statement by clarification.
   The explicit override is the way past a refusal. Keep the single clarify rule in §2.5.
4. **Revision guidance.** Choose the latest answered active-chain round with a question, skipping closing and superseded
   rounds. Put its number, required answer and decision IDs, and the `revise --round N --file <answers.json>` template in
   the CLI hint. Explain that revising withdraws consensus and requires another clarification call and split. With no such
   round, explain that the person can accept explicitly or open a corrected requirement. Pin the path through a closing
   round with a fake agent and verify the corrected split can be accepted.
5. **Combined CLI retry.** Build the accept line from the invoking mode and flags, adding every applicable acknowledgement
   for the reviewed draft. Use the live view's unset-suite fact and split conflicts, plus the signature findings. Keep
   `--as-person`, `--project`, `--control-state-dir` and any already supplied acceptance flags. Use a fresh command ID and
   revision lookup for the retry. Test all three gates together.
6. **Output channels.** Place explanations and templates in `hint`. `next` contains only runnable, shell-quoted commands,
   including the accept retry. Use the same requirement view the invocation read to resolve the draft.
7. **CLI reads.** `requirementShow` and the group brief formatter each render pending findings and recorded overrides. A
   refused attempt reports the expected and found shapes and the criterion or statement where each differing shape appears.
8. **Web.** Display findings on the current draft in both locales. Reuse the split-conflicts dialog. The first click opens
   it when any signature blocks or the draft reports split conflicts. The confirmation sends `despiteIdeaChanges: true`
   only when signature findings block. Warnings alone still accept in one click.
9. **Prompt and generated files.** Export `CLARIFY_PROMPT_HEAD_V6`. Update `requirementClarify.ts` and `clarifyHost.ts`,
   test files `agentWalk`, `requirementE2E`, `dirRequirementE2E`, `dirRequirementOutOfRepo`, `multiDirOverview`,
   `deliveryOrderClarify`, `clarifyPromptGolden`, and fixtures `requirementHarness.ts` and `clarifyPromptGolden.txt`.
   Mark each affected criterion with the approved `// Ruling:` comment. Pin both live frames and keep earlier instruction
   constants. Run `npm run gen:cli-docs` for the requirement reference, CLI docs and generated skill version as applicable.
10. **Record lifetime.** Store blocking findings at override with draft number, actor and time. Remove any stale prior
    record on a clean accept. Resplit excludes `acceptedIdeaShapes` when it copies clarification to the new group.
11. **ADR source.** Accepted ADRs and recommended answers carry model-authored text. The check reads neither answers nor ADRs.
12. **Regression and mutations.** Replace §6 with the table below. Each listed mutation is run independently in a local clone.
13. **Grammar boundaries.** Trailing commas and `$` identifiers are supported. Delimiter scanning respects quoted strings,
    nested groups and generic commas, and distinguishes `=>` from a default assignment. Scope is simple call-shaped
    signatures, including named declarations and methods. Complex binding patterns and syntax beyond the scanner are skipped.
    A renamed API, full-width parentheses, or reordered positional names can escape detection. Identifier-only call examples
    can still look like signatures. A named `options` variable may represent the same object as a destructuring pattern.
14. **Projection cost.** Compute pending findings only for the latest draft awaiting review. Omit the field for no findings,
    before draft review, and after acceptance. The accepted record is a separate optional field. The 32-shape limit applies
    to distinct normalized idea shapes in source order. Expose the number skipped as a warning.

| Check | Expected behavior | Mutation to see fail |
|---|---|---|
| Explicit drift | #640 object-to-positional refusal leaves the draft and requirement body intact. | Skip the server guard. |
| Original omission | #640 prose-only fixture shows `unstated` before acceptance and accepts. | Refuse `unstated`. |
| Equal plus different | Keeping one matching shape and quoting another warns and accepts. | Classify `mixed` as blocking. |
| Migration | Idea quotes old and new shapes and the agreement keeps the new one. | Compare only the first shape for the name. |
| Empty and literal calls | `f()` and `f(1, 2)` are mentions and do not block. | Treat zero arity or literals as comparable shapes, independently. |
| Examples and prose | Unary examples in TS fences, signatures outside code and unsupported fence languages must accept. | Remove the idea eligibility, inline-code or language check independently. |
| Dotted identities | `other.map(a,b)` cannot change `api.map(a,{b})`. | Match bare last segments instead of full keys. |
| Statement only and absent | Each warns and accepts. A shape kept in an AC is silent. | Flag statement-only or absent as blocking, independently. |
| Normalization | Object key order is immaterial and a missing key differs. Typed positionals, nested type delimiters, trailing commas and `$` names compare. | Drop sorting or drop the key comparison. |
| Cap | A 33rd distinct shape is reported as unchecked. | Remove the extraction cap. |
| CLI retry | Three gates on one draft produce one retry carrying the actor and required flags. | Omit each acknowledgement or the actor flag independently. |
| Revise | A closing round follows the last revisable round. Run revise on the round named by the hint and accept the corrected split. Ungrillable drafts explain that no such round exists. | Select the last round without checking that it has questions. |
| Views | Pending and accepted lines appear in show and brief. A clean read has no optional findings field. | Remove each renderer or project empty findings. |
| Override and resplit | Confirmed Web override sends the flag, persisted actor and findings survive reads, a resplit does not inherit them. | Omit the Web flag, record write or resplit exclusion independently. |
| Prompt | V6 and multi V3 carry the preservation rule and stable respective framing. | Leave either host on its previous frame. |

### Reviewed refinement — affirmative declarations and a pinned CLI acknowledgement

Claude Opus 5.5, Orca session `74135111`, 2026-12-03; independent review of `85ef266b` and the controller's follow-up.
This narrows the blocking rule in Review resolution items 1–2 and replaces item 5's fresh revision lookup for signature
acknowledgements. The first draft and first review resolution remain unchanged above.

- A parsed call-shaped occurrence alone never blocks. The conflicting evidence must be a named `function` declaration at
  the head of a valid JS/TS quote. The quote must stand alone in its statement or criterion, optionally introduced by
  `Export`, `Declare`, or `Signature:` and followed only by punctuation. Code comments, strings, nested calls or function
  expressions, negative prose, and blockquoted fences do not supply blocking evidence. The parser deliberately does not
  infer intent from general prose, function uses, arrows or methods. With no affirmed declaration or equal shape, a
  mention stays advisory. A matching idea shape anywhere still prevents refusal. Suppressing false refusals is worth
  missing declarations written in richer prose; the prompt still asks for preservation.
- An emitted CLI retry carrying `--despite-idea-changes` also carries `--if-revision <commandRevision>` from the same read
  that supplied the reviewed draft. It keeps the panel scope and identity but uses a fresh command ID. A revision or
  feedback changes that revision; a stale retry refuses rather than acknowledging its replacement. If the view does not
  carry a usable revision, omit that retry. This reuses the existing ledger precondition and needs no protocol addition.
- Keep-positive: an explicit positional `export function staleIds(issues, now, days)` still refuses the #640 object form.
  Must-accept: plain and negative calls, nested assertion, and a blockquoted shell fence. A printed retry on an unchanged
  draft succeeds; simulating a newer draft and revision must refuse. Mutate declaration gating, quote boundaries and
  the revision argument separately in a local clone to verify these cases.
