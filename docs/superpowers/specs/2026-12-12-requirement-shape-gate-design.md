# Requirement shapes: block a silent signature drift

Issue: #640 (owner ruling 2026-12-12). The original requirement may quote a function signature. Clarification can
rewrite that shape in the agreed statement without any acceptance criterion recording it; review then judges the
criteria against the rewritten contract and passes. Owner decisions:

- Keep the API shapes a person explicitly wrote.
- Do **not** require every named parameter to affect output; a `void` parameter is not by itself a failed criterion.
- A `met` criterion that covers an explicit shape must record that the shape was not silently rewritten.

## Change

1. One shared predicate decides whether a finding blocks acceptance: `changed`, `mixed` and `unstated` do.
   `not-mentioned`, `statement-only` and `limit` stay advisory. (`unstated` includes both "the name appears with a
   different call form" and "the name appears with no comparable signature"; the tester's positional rewrite is the
   former.)
2. `requirement-draft-accept` refuses while any blocking finding exists, unless the caller passes
   `despiteIdeaChanges: true`. The refusal keeps the existing code `requirement-idea-shapes-changed` and names every
   blocking key.
3. With the override, every blocking finding is stored in `acceptedIdeaShapes` (the schema already admits every kind).
   Resplit still drops the record.
4. The CLI retry hint and the Web confirmation treat the same three kinds as blocking.
5. The review prompt gains a section listing the idea's quoted shapes and the agreed forms, with one instruction:
   when a criterion covers one of these names, its evidence must state the parameter shape found at the delivered
   location; the accepted statement's shape governs. This records shape preservation without demanding an
   output-changing use of each parameter.

## Criteria

1. An idea quoting `f(a, {b, c})` and an agreed statement giving `f(a, b, c)` (declared or not) refuses acceptance
   without the override, naming `f`; the draft stays `awaiting-review` and the stored group is byte-unchanged.
2. The same draft accepts with `despiteIdeaChanges: true` and records the finding (kind `unstated` or `changed`) under
   `acceptedIdeaShapes`; the accepted record survives a re-read and is dropped by resplit.
3. An idea whose shape the agreed text keeps (`statement-only`) or never mentions (`not-mentioned`) still accepts
   without the override.
4. Review prompt: contains the quoted idea shapes and the instruction that a covering criterion's evidence states the
   observed parameter shape; the instruction does not require every parameter to change output.
5. Regression: existing `changed` behavior, Web dialog and CLI hint tests keep passing; the advisory-only kinds remain
   visible in the requirement view.

## Test anchors

- `tests/control/requirementIdeaShapes.test.ts`: rewrite the prose-only case to refuse then accept with the override
  and record the finding; add the undeclared positional case from the tester.
- `tests/control/ideaCodeShapes.test.ts`: blocking predicate per kind.
- `tests/control/requirementReview.test.ts`: the new prompt section and instruction.
- `web/tests/requirementConflicts.test.tsx`: an `unstated` finding opens the confirmation dialog.

## Disposition after independent review

This section supersedes the broad `changed`/`mixed`/`unstated` gate above. Ordinary quoted examples remain advisory.
In addition to existing `changed` findings, require confirmation when an explicitly exported signature in the idea is
mentioned without a comparable shape in the agreement. Recognize the reported bullet form with a quoted source path
and `exports` immediately before the inline signature. Recognize a quoted declaration as explicit too. Keep ambiguous,
negative, and example contexts separate from affirmative export declarations. Extend the same affirmative export
recognition to the agreement side so an affirmative changed export blocks. When a shape is only omitted, the UI and
receipt must describe an omission without implying that an alternative signature was established. Keep interpretations
for ordinary prose, negation and mixed examples under their existing advisory treatment. A common browser-safe
predicate consumes the new optional finding field and is used by CLI, Web and acceptance. The scope is the existing
function-shape extractor and its supported syntax.

Pass the pre-existing `acceptedIdeaShapes` receipt to requirement review from the stored requirement. Explicit original
forms apply unless the human accepted an unambiguous alternate form. A confirmed omission is a recorded gap and does
not establish an alternate signature. For a criterion directly about a signature, record the observed parameter shape
in `evidence[].checked` from the presented evidence. Use the existing `missing` field when evidence is unavailable.
A behavioral criterion need not show the signature and a parameter need not affect output. This is new review guidance
and context for the existing structured response. It does not mechanically verify the reviewer's source interpretation.

Regression anchors must include the full tester-style bullet followed by prose-only consensus, override persistence,
positive and negative export contexts, and the three consumers of the gate. Existing low-confidence findings retain their
behavior. Test review prompt wiring through the review input builder if possible. Keep resplit's existing discard rule.

### Implementation review clarification (2026-12-12)

A rejected or example/test occurrence does not cancel an affirmative rewrite. When there is no affirmative rewrite,
ordinary mixed examples remain advisory. Judge quoted declarations within their line or fenced block; a directly
introduced example, legacy, reference or negative list remains advisory. A source path may use either supported
inline-code delimiter. During a rerun, build the shape context from the current criteria and use the person's current
signature criterion when it explicitly amends the accepted one. The receipt remains historical evidence.

### Markdown context follow-up (2026-12-12)

Resolve example and negation context in order, by paragraph, list item and fenced block. Soft wraps remain part of
that context; indented items inherit the introducing item's context. An ordinary heading (such as “Tests API”) is
not itself an example. Affirmative declarations still require local quote syntax, and paths do not identify keys.
Stop collecting after the first distinct idea shape beyond the 32-shape cap. The advisory overflow count is now a
lower bound, not a count of the rest of the input.

### Sentence and container boundary (2026-12-12)

A differing affirmative declaration takes precedence over equal or advisory references for the same name. Without an
affirmative rewrite, mixed examples remain advisory. Negation and example cues are sentence- and container-scoped over
supported references: inline quotations, quoted declarations in supported fences, and quoted paths immediately followed
by `exports` and a quoted signature. A soft wrap does not end a sentence. A direct introductory lead-in expires at its
Markdown container boundary. The scanner does not infer the object of negation in arbitrary prose or carry it across
sentences. The review prompt gives guidance; it does not mechanically verify a reviewer's interpretation.

The cap warning is a lower bound: only retained shapes and repetitions seen before the first overflow contribute evidence.
A later unchecked repetition cannot establish that a retained shape was affirmatively declared.

The fixtures cover a `For reference:` list item with a nested blockquote followed by a fence in the same item:
the example scope resumes after the quote. They also cover the bare `staleIds(issues, {now = "a. b"})`
shape: sentence boundaries supply context without cutting the signature or its default value.
