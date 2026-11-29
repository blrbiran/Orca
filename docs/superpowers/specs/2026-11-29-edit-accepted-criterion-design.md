# Specification: editing one acceptance criterion after a requirement is accepted

> 2026-11-29 · Orca · status: **proposed** · tester #542 (its third part)
>
> The #557/#542 work already records a draft's own reported AC conflicts (`acceptedConflicts`) and shows them through the
> frozen document, `group brief` and the review prompt. What it did not add is the exit a person needs when the AC
> itself is wrong: **edit one criterion on an accepted requirement**, with the old text kept.

## 1. The situation this serves

The tester answered a clarification in free text. The answer is recorded in `## Rounds`; the AC in
`## Acceptance criteria` still carries the model's recommended answer (issue #542's first half). Ten tasks complete, the
acceptance passes, and the review marks that AC `not-met` — at which point the only documented move is "open a new
requirement" and pay again.

The #557 work makes the conflict *visible*. It does not make the requirement *fixable*. This spec is the "fixable".

## 2. Goals

1. A person can replace the text of **one** numbered AC on an accepted requirement.
2. The version it replaces is kept, and every surface shows both (what it now says, what it said, who changed it).
3. A group already running against the old AC is not silently re-judged: the edit is a new fact the review sees, not a
   retroactive rewrite.
4. The exported document is a true record: it never claims the AC always said this.

## 3. Non-goals

- Editing several ACs at once, or the requirement's goal, or its delivery graph. Those are re-open / revise, and they are
  a different risk.
- Editing a **task contract** already confirmed. Out of scope; the groups' contracts are frozen.
- Auto-applying an answer's text to an AC. That is the first half of #542 and is a separate, model-assisted change.

## 4. The design

### 4.1 The stored shape

The requirement's frozen document is versioned rather than overwritten — the same shape `ccmem` adopted for its synthesis
merges (#569) and for the same reason: overwriting is unrecoverable:

```
requirement blocks gain, once a criterion is edited:
  criterionEdits: [{
    ac: "AC1",
    from: "<text as it stood>",
    to:   "<new text>",
    draftNo, acceptedDraftNo, by, at,
    reason?: string            // optional; printed when present
  }]
```

- The **live** document renders the newest `to`.
- Every read that shows the document can ask for `--history` (CLI) / a "history" section (Web) and see each `from`/`to`
  pair with who and when.
- `requirement show --json` carries both arrays: `acceptanceCriteria` (current) and `criterionEdits`.

### 4.2 The command

```
orca requirement edit-criterion <group> --ac AC1 --text "..." [--reason "..."]   (person token)
```

- Requires the requirement to be **accepted** (`acceptedDraftNo !== null`). Before acceptance the person edits the draft
  instead; after, this is the only way.
- Requires `--ac` to name an existing criterion. It does not accept a new id — adding a criterion is a different act.
- Writes the edit, records an activity row (`requirement-criterion-edited`), and **does not touch any group, task or
  contract**.
- Refuses when the group is archived (nothing left to review against) and when a review round is mid-flight (the review
  must judge the version it read; the next round picks up the edit).

### 4.3 What the review and the surfaces do with it

- **The review prompt** gets the current text *and* the edit history, the same way it already gets `acceptedConflicts`.
  It is told explicitly: *this criterion was changed after acceptance; judge the work against the text above, and say so
  if the work matches the earlier version instead.*
- **`group brief`** prints a line per edited criterion: `AC1 edited (draft 2, by …, at …): "<old>" → "<new>"`.
- **`group show`** and the Web group card show the current text with an "edited" badge linking to the history.
- A group whose review **already passed** is not un-passed by an edit. Instead the edit is recorded and the next review
  round (which a re-run opens) sees it. Re-judging an old verdict silently is worse than leaving it stale with a visible
  badge.

### 4.4 Why versioned, not overwritten

The tester's complaint is that two records disagreed (`## Rounds` vs `## Acceptance criteria`) and nothing said which was
authoritative. Overwriting would reproduce that defect with the roles swapped. Keeping `from` means the document can
never claim a criterion always read this way, and the review prompt can tell the model that the target moved.

## 5. Where it lands

`src/control/requirement*` (the block shape and the edit command), `src/control/webProtocol.ts` (the new array, one error
code, one activity kind), `src/commands/domains/verbs.ts` / `reads.ts` (the command, the brief line, `--history`), the
requirement document renderer, `web/src/` (badge + history), and the review prompt builder in
`src/control/requirementReview.ts`.

## 6. Criteria

1. **The edit lands and the old text survives.** After `edit-criterion`, `requirement show --json` has the new text in
   `acceptanceCriteria` and a `criterionEdits` entry whose `from` is the old text. Mutation: overwrite in place → the
   `from` assertion fails.
2. **Unknown AC ids are refused by name.** `--ac AC9` on a two-criterion requirement is an error naming the ids that
   exist; nothing is written.
3. **State guards.** Refused before acceptance (the draft edit is the way), refused on an archived group, refused while
   a review round is in flight — each with its own code, and no state change on refusal.
4. **The brief names it.** `group brief` contains the `AC1 edited` line with both texts and the person.
5. **The review prompt carries both.** The prompt contains the current text and the "changed after acceptance"
   instruction; mutation: drop the history → the assertion fails.
6. **A passed review is not silently re-judged.** A group whose review passed keeps `passed` after an edit, and the
   record shows the edit pending for the next round.
7. **The export is honest.** The rendered document shows the current text; `--history` shows both; a byte comparison
   confirms nothing else in the document changed.

## 7. Honest boundaries

- This makes an AC **correctable**; it does not make the work **re-judged**. A person who edits AC1 after a review said
  `not-met` still has to run a review round (or re-run the requirement) to get a verdict against the new text. Automatic
  re-review would let an edit become a way to keep flipping the target until a round passes.
- Editing does not fix the root cause in #542's first half (a free-text answer not reaching the AC). This spec gives the
  person a way out; the automatic path stays a separate design and may be the better default once it exists.
- What the review does with the history is a **model judgement**, like `acceptedConflicts` already is. No criterion here
  can promise the model will weigh the earlier version correctly; criterion 6 pins the mechanism (the text is in the
  prompt), not the model's answer.

## 8. Review round 1 (2026-11-29): findings and decisions

An independent reviewer checked every claim above against `37a4e210`. Six findings changed the design; they are recorded
here because the implementer must not follow the earlier text.

**(a) The export chain was missing — this is the biggest one.** After acceptance the requirement view shows a **stored
canonical record**, not a re-render (`controlViews.ts:2108-2110`), whose sha256 is frozen on the block
(`requirementCommands.ts:521-527`), verified at export (`requirementExport.ts:257`), and committed as a blob whose hash
is verified (`documentCommitPath`). The export is **one-shot**: it returns "nothing" unless `state === "pending"`, and an
existing branch with different bytes is `requirement-export-conflict`, never moved.
**Decision:** the exported file stays the accept-time snapshot. `criterionEdits` lives in Orca's own records and is
surfaced through `requirement show --history` / the Web history, not by rewriting the exported document. §2 goal 4 becomes
"the export keeps saying what was accepted; the edit history is a separate, Orca-side record" — and criterion 7 is
rewritten accordingly (below).

**(b) The round record, not the block, is what readers read.** `requirementDocument.ts:58` renders
`latest?.acceptanceCriteria` from the newest **round's** `result`; `reviewInputsOf` (`requirementReview.ts:286`) does the
same; `RequirementsPanel.tsx:915` reads rounds straight from the view; `requirementResplit.ts:78` copies rounds verbatim
into a new group.
**Decision:** the edit is an **overlay**, and every one of those four readers must apply it — listed in §5. Storing
`criterionEdits` only on the block and rendering from it would leave the review and the panel on the old text.

**(c) A passed review has no next round.** `roundDue` (`requirementReview.ts:363-370`) returns false for `passed`, and
`review-rerun` refuses anything but `not-passed` (`requirement-review-not-open:passed`). §4.3's "the next round sees it"
was contradicted by the code.
**Decision:** the badge is terminal. An edit after a passed review is recorded and **visible**, and the group stays
passed. Re-opening a passed review would be the flip-the-target-until-green hazard §7 warns about. Criterion 6 is
rewritten to assert the record and the badge, not a round that cannot exist.

**(d) Guards were incomplete.** Add: stopped-group (`notStopped`, the guard every sibling verb applies), `fixing` state
(an open fix task's contract quotes the AC text at open time, `fixTaskContract`/`textOf`), and define mid-flight as
`review.state === "reviewing"` **or an active run** — a review claimed but not yet prepared builds its prompt at prepare
time from live records.

**(e) AC text is load-bearing for a code decision.** `relativePasses` / `namesCommand` (`requirementReview.ts:737-751`,
`:761-771`) converts a not-met criterion to a relative pass when its **text names the full-suite command**. So §7's "what
the review does with the text is a model judgement" is false for that path: editing an AC can change a mechanical
classification. The implementer must decide whether an edited criterion is still eligible for `relativePasses`, and say so
in the record.

**(f) Person token and registration.** `requirement revise` is **not** person-only (`panel/humanOnly.ts:62` classifies it
`"any"`) — this command is stricter on purpose and must be declared in `VERB_ACCESS` (`humanOnly.ts:10`; a new verb does
not compile until classified). The activity kind needs **two** registrations (`activity.ts:48` `ACTIVITY_KINDS` **and**
`webProtocol.ts` `activityKindSchema`), the error code needs **two** (`errors.ts` `durableCommandErrorStatuses` **and**
`v1WebErrorCodes`), and the new field must be added to three `.strict()` schemas
(`requirementBlockSchema`, `requirementViewSchema.requirement`, `requirementSummarySchema`) plus the hand-maintained
`web/src/controlTypes.ts` (`:77`, `:384`) — or old panels `recovery-blocked` on the record.

**Rewritten criterion 6 and 7:**

6. **A passed review is not silently re-judged, and the edit is visible.** A group whose review passed keeps `passed`
   after an edit; its record carries the edit and every surface shows the badge. Mutation on the badge assertion: drop
   the overlay from the `group show`/panel reader → no badge.
7. **The export is honest about what it is.** The exported document still equals the accept-time bytes (byte comparison
   against the canonical record), and `requirement show --json` carries both `criterionEdits` and the current text.
   Mutation: rewrite the canonical record → the export hash check fails.
