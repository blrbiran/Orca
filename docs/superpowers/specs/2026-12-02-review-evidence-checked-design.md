# A review's `met` says what was checked, and a prohibition's `met` shows what was inspected (#544, second half)

Status: draft for independent review. Author: Claude Opus 5.5, subagent session of 2026-12-02, worktree
`.wt-orca-spec-544-560`, branch `docs/spec-544-560`. Written against Orca `main` at `73538311`
(`docs(handoff): record session eea3b4cf -- ...`); every `file:line` below was read at that commit. Nothing here is
implemented.
Inputs: tester #544 (`orca_archived_files/issue-20261023.md`, read with `issuemd show ... 544`); the first half,
`2026-11-28-review-evidence-constraints-design.md` (prompt guidance only, merged); `docs/handoff/handoff.md` §3.最新
("#544（禁止 import 变成必需检查，要设计）").
Human goal for this round (relayed by the caller): overall optimal, minimal technical debt, no deliberate human
intervention needed.

## 1. Problem and evidence

### 1.1 What the tester saw

Group `rb-dogfood-20261127-1`. The requirement said of `rb-clock` → `src/retry-budget/backoff.js`: "Imports: only
`node:` builtins, **and must not import the policy module**"; AC4 repeats "…and does not import the policy module". The
delivered `src/retry-budget/explain.js` begins `import { delayFor } from "./backoff.js"; import { normalizePolicy } from
"./policy.js";`. All 14 commands were green; `orca group brief` printed `AC4 met: src/retry-budget/backoff.js`.

### 1.2 What the record can and cannot show (read from code)

- The answer schema allows one shape of evidence: `{path, line}` (`src/control/requirementReview.ts:65-79` JSON schema,
  `:81-86` zod, stored as `CriterionVerdict.evidence` in `requirementReviewRecord.ts:17`, wire schema
  `webProtocol.ts:1911-1914`).
- Code checks only that a `met`/`not-met` names *some* evidence (`classifyReviewOutput`, `requirementReview.ts:116`).
- `group brief` prints the first evidence path only (`commands/domains/verbs.ts:606`, `:613`, `:621`:
  `${c.id} ${c.verdict}: ${c.missing ?? c.evidence[0]?.path ?? ""}`); the panel prints `path:line`
  (`web/src/RequirementReviewPanel.tsx:47`).
- The first half (merged 2026-11-28) added three guidance lines to the prompt (`requirementReview.ts:215-217`) and
  nothing a reader or code can check.

### 1.3 The defect, stated precisely

On the issue's own quoted lines, `explain.js` is the module that imports `policy.js`; nothing quoted shows
`backoff.js` importing `explain.js` or `policy.js`. So **AC4's `met` may well have been right** (AC4 is about
`backoff.js`). The defect is that nobody can tell: `met: src/retry-budget/backoff.js` is the same record whether the
reviewer read `backoff.js`'s imports, read nothing, or confused it with `explain.js`. A reviewer that is right by luck
and one that checked are indistinguishable, so the person has to re-do the check by hand (`sed -n '1,3p'`), which is
what the tester did. For a prohibition ("must not", "不得", "only X") this is worst, because the *absence* of something
is never shown by citing one location.

So the fix is **auditability with a code-checked floor**, not a second opinion:

1. every piece of evidence says what was verified there (`checked`);
2. a `met` on a prohibition must list what was inspected and every occurrence relevant to the relation, verbatim from the
   material the reviewer was shown — and code checks the listing against that material;
3. the material includes the full current content of files a criterion names, so such a listing is possible for a file
   the group only modified (today only its diff hunks are shown).

## 2. Design

### 2.1 Answer schema v2

Per criterion (new keys in **bold**; all keys required, as today, because providers' strict structured output requires
every property):

```
{ "id", "verdict", "missing", "fixableBy",
  "evidence": [ { "path", "line", **"checked"**: string } ],
  **"prohibition"**: boolean,
  **"inspected"**: [ { "path": string, "occurrences": [ { "line": integer|null, "text": string } ] } ] }
```

- `checked` — what was verified at that location, as a relation ("backoff.js imports only node:timers/promises; no
  import of policy"), never "path exists". Non-empty after trim.
- `prohibition` — the reviewer's own reading that the criterion forbids or limits something (Rule 5: classification is
  the model's). Code adds a floor (§2.3); the reviewer can widen, never narrow, the set.
- `inspected` — for a prohibition: each file or record looked at, and in it **every** occurrence bearing on the relation
  (for an import prohibition: every import/require/use line of the subject file), quoted verbatim from the material
  shown. An empty `occurrences` array means "searched this path and found none". For a non-prohibition criterion `[]` is
  allowed.

The JSON schema carries no length keywords (the current one has none, for provider compatibility). Code cuts stored
strings like it already cuts `checkConflict` (`cutUtf8`, `requirementReview.ts:992`): `checked` 300 B, occurrence `text`
200 B, at most 10 inspected paths × 20 occurrences per criterion stored; the prompt states these limits. A listing cut
by these limits is stored with `cut: true` and shown so.

Contract id: `orca-requirement-review-contract-v1` → `-v2` at both claim sites (`requirementReview.ts:451`, `:902`).

### 2.2 Prompt changes (`buildReviewPrompt`, `requirementReview.ts:189-264`)

- Replace the `verdict met` / `not-met` / `cannot-judge` lines (`:255-259`) with the v2 answer shape and these rules:
  `checked` names the relation verified at that location; existence, size or hash alone are what they are and say so.
- Add: "A criterion that forbids or limits something (must not, never, only, 不得, 禁止, 仅 …) is a prohibition: set
  `prohibition: true`. To answer `met`, list in `inspected` every file or record you examined for it and, in each, every
  occurrence relevant to the relation, copied verbatim from the material above (for an import rule: every import line of
  the subject file). If the material does not show the subject's whole content, answer cannot-judge and name the file."
- Keep the three 2026-11-28 guidance lines (direct vs transitive; cannot-judge on verdict-changing ambiguity).
- New section **"Files the criteria name, in full at the reviewed tip"** (§2.4).
- On a re-ask (§2.5) a section **"Orca refused your previous answer for this round"** naming each failure.

### 2.3 Deterministic lint (code, in `classifyReviewOutput`)

A criterion is a **prohibition** when the reviewer says so **or** its text matches `PROHIBITION_PATTERN`, one exported
constant, case-insensitive, word-bounded for English:
`must not|mustn't|shall not|should not|may not|cannot|can't|do not|does not|don't|doesn't|never|no longer|without|only|
不得|不能|不可|不应|不允许|不准|不许|禁止|严禁|不要|勿|不再|只能|仅`. Over-matching costs the reviewer a listing; missing a
case falls back to the reviewer's own flag — so the list errs wide. It is matched against the criterion text Orca
shows (`reviewInputsOf`, `:267`), not the requirement prose.

Rules, each an `invalid` reason naming the criterion:

| # | Rule | Reason |
|---|---|---|
| L1 | every evidence item's `checked` is non-empty after trim | `checked-empty:<id>` |
| L2 | prohibition ∧ `met` ⇒ `inspected` non-empty | `prohibition-unlisted:<id>` |
| L3 | every `inspected.path` is shown material: a changed file, a named-file section (§2.4), or one of `REVIEW_RECORD_PATHS` (`:90`); multi-directory paths use the existing `<key>:<path>` form (`dirEvidence`, `:93`) | `inspected-unshown:<id>:<path>` |
| L4 | every occurrence's trimmed `text` (≥ 1 non-space char) is a substring of **that path's own segment** of the prompt — its diff block or its full-content block or its record section — not merely somewhere in the prompt | `occurrence-unshown:<id>:<path>` |

L4 reads the prompt Orca actually sent (the start envelope's `work.prompt`, read in `evaluate`,
`requirementReview.ts:942-956`); segmentation is done by one function next to the builder (`reviewMaterialSegments`)
that splits on the headers the builder itself writes, so builder and checker cannot drift silently (criterion A6).

What code **cannot** check, stated so nobody claims it: that the listing is *complete* (that would need a parser per
language, §3.1), or that a listed occurrence does or does not violate the relation. Code guarantees the `met` is grounded
in material the reviewer was shown and shows the person exactly what was looked at.

`not-met` and `cannot-judge` need no listing; if one is given, L3/L4 apply to it.

### 2.4 Material: files the criteria name, in full

Today a modified file appears only as diff hunks (`groupChanges`, `:789`), so a reviewer cannot list all of
`backoff.js`'s imports when a hunk did not touch them — L2 would push every such case to cannot-judge and a person.
New, language-agnostic, bounded:

- Tokens of the criterion texts that look like paths (contain `/` or `.` with a 1–8 char extension) are matched against
  the paths at the reviewed tip (`git ls-tree -r --name-only <tip>`; folder groups: the after-tree; multi-directory: each
  member's tip with its key). A token matches a path exactly or as its basename. Orca's own runtime files are excluded as
  today (`orcaOwnPaths`).
- Each matched text file not already shown whole (a new file's diff is whole) gets a block with its full content at tip,
  64 KiB per file, 128 KiB in total, taken from the diff budget's remainder first; a cut is stated in the block. Binary
  files are named only, as today.
- No match ⇒ no section. Nothing here parses code.

### 2.5 What happens to a lint failure: ask once more, then a named cannot-judge

1. First call of the round fails L1–L4 ⇒ the answer is refused and the round's call is **asked again once**, reusing
   `askReviewAgain` (`:890-903`, bounded by "first call of the round", group not archived/stopping, still fundable). The
   new call's contract carries `reask: [{criterionId, reason}]`, rendered as the §2.2 refusal section. Activity records
   `asked-again` with the reasons, as the shape-failure path does (`:974-976`).
2. Second failure (or ask-again not possible) ⇒ every other criterion keeps the reviewer's verdict; each failing
   criterion is stored as `cannot-judge` with `missing: "orca: <reason>"` and `claimed: <reviewer's verdict>`. The round
   then follows existing rules (any cannot-judge ⇒ round cannot-judge, `:124`; Problems with
   `requirement-review-not-passed:cannot-judge`). Whole-answer `invalid` is reserved for the existing structural reasons.

Why not straight to cannot-judge: a missing listing is usually an omission the model fixes when told; one re-ask keeps
the person out of the loop in the common case at the cost of one review call. Why not loop: one bound, already used for
shape failures, keeps cost predictable.

### 2.6 Records, views, compatibility

- `CriterionVerdict` (`requirementReviewRecord.ts:16-21`): evidence items gain optional `checked`; the verdict gains
  optional `prohibition`, `inspected`, `claimed`. **Optional** because rounds recorded before v2 lack them and must keep
  parsing; the wire schema (`webProtocol.ts:1911-1914`) and `web/src/controlTypes.ts:801` gain the same optional keys —
  the pattern #343 used for `fixableBy`.
- `group brief` (`verbs.ts:606/613/621`): `AC4 met: src/retry-budget/backoff.js:1 — checked: <checked>`; a prohibition
  adds `inspected: backoff.js (2 lines), explain.js (0)`; a downgraded one prints `cannot-judge (reviewer said met):
  orca: prohibition-unlisted`. A pre-v2 round prints exactly as today.
- Panel `RequirementReviewPanel.tsx`: the same, with the occurrences expandable.
- **In-flight calls at upgrade.** The prompt and response schema are built in `prepare` at dispatch, so a call
  dispatched after the upgrade is v2 whatever its contract id. Only a call dispatched before and answered after can
  return a v1 shape; it fails the v2 schema. If the run's envelope `work.responseSchema` is not the current schema,
  the reason is `contract-superseded` and it takes the §2.5 ask-again path; otherwise it is the existing `invalid`. No v1
  parser is kept.
- **Downgrade** (an older build reading v2 rounds) is not supported: the strict wire schema of older builds rejects the
  new keys, as it did for `fixableBy` and `relativePass`. Stated, not mitigated.
- ccloop: unchanged (the schema travels as data). No migration, no new table.
- Cross-spec: L4 makes `evaluate` a reader of `work.prompt`. The companion spec
  `2026-12-02-control-db-row-reclaim-design.md` prunes `work.prompt` only from sealed runs; `evaluate` runs at settlement,
  so it is registered there as a live-run reader.

## 3. Rejected alternatives

1. **Compute an import graph (tester's criterion 1).** Orca reviews JS/TS (ESM, CJS, re-exports, `import()`, path
   aliases, bundler config), Python, Go, Rust, shell, docs, images and folders. A correct "directly or transitively"
   graph needs each ecosystem's module resolution; a wrong graph produces a *confident* false verdict, worse than a model
   judgment shown with its evidence. It also covers one relation: prohibitions are as often "must not contain secrets",
   "must not call the network", "only touch `src/x`". And mapping prose to (subject, relation, object) is still the
   model's job. Where a prohibition is mechanically checkable, the right place is the target repository's own toolchain
   as a required check (open question Q1), not a parser in Orca.
2. **`checked` optional / prompt-only.** That is the merged first half; the tester's 39th-round recheck found no change
   in what the record shows. Strict providers also require every property, so "optional" means "nullable and ignored".
3. **Lint the `checked` text for "path exists"-like phrases.** English-phrase matching on model prose is brittle and
   trivially evaded; the structural listing (L2–L4) is checkable instead.
4. **A new verdict `met-unverified`.** Adds a state to the done gate, Problems, panel and wire schema for what
   `cannot-judge` already means.
5. **A second, prohibition-only reviewer call.** Doubles the cost of every review that has a prohibition; the re-ask
   costs a call only when the first answer was unlisted.
6. **Send every changed file whole.** Unbounded prompt growth for large groups; §2.4 sends only what criteria name.

## 4. Rollout

One branch: schema + zod + lint + prompt + named-file material + records/wire/web + brief, with the criteria below. No
data migration. Takes effect after `npm run build`, `npm run build --workspace web`, `orca panel restart`. Rounds before
the restart display unchanged. Issue #544 can move to "fixed, awaiting tester re-run" only after one real review of a
prohibition criterion has been observed (Q3); the unit criteria do not prove model behaviour.

## 5. Acceptance criteria

Gate: `npm test` (Rule 18, the selected files must include the ones named here) exits 0. Each criterion names the
mutation that must turn it red, done in a `git clone --local` copy and seen red before the criterion counts (Rule 9).

| # | Criterion (fixture, scripted reviewer answer) | Mutation that must turn it red |
|---|---|---|
| A1 | An answer whose evidence lacks `checked` is `invalid` with `schema:…checked`; an all-whitespace `checked` is `checked-empty:<id>`. | Make `checked` optional in the zod schema; separately, drop the trim in L1. |
| A2 | `PROHIBITION_PATTERN` table: every listed English/Chinese form (incl. "does not import", "只能", "仅") is a prohibition; "Adds a --json flag", "The report lists failures" are not. | Remove `不得` (and separately `only`) from the constant. |
| A3 | #544 shape: AC4 "backoff.js … does not import the policy module"; first answer `met`, `checked: "path exists"`, `inspected: []`, `prohibition: false` ⇒ activity `asked-again` with `prohibition-unlisted:AC4`; a second call is claimed for the same round. | Delete L2, or let the reviewer's `prohibition: false` override the pattern. |
| A4 | Same, second answer still unlisted ⇒ AC4 stored `cannot-judge`, `missing: "orca: prohibition-unlisted"`, `claimed: "met"`; other criteria keep their verdicts; round `cannot-judge`. | Store the reviewer's `met` on second failure; or invalidate the whole answer. |
| A5 | Grounding: `inspected: backoff.js` with occurrence `import { normalizePolicy } from "./policy.js"` — text present in the prompt only inside `explain.js`'s block ⇒ `occurrence-unshown:AC4:src/retry-budget/backoff.js`. | Check L4 against the whole prompt instead of the path's segment. (The fixture places the text in another file's block precisely so this mutation goes red.) |
| A6 | `reviewMaterialSegments(buildReviewPrompt(x))` returns one segment per changed file, named-file block and record for repository, folder and multi-directory inputs. | Rename a header in the builder only. |
| A7 | A correctly listed `met` passes: `inspected: [{backoff.js, [import … "node:timers/promises"]}]`, text in backoff.js's block ⇒ round `passed`, brief shows `checked` and `inspected: backoff.js (1 line)`. | Make L4 reject when `occurrences` is non-empty (over-strict). |
| A8 | Violation shape: subject imports the forbidden module; answer `not-met`, listing the line verbatim, `fixableBy: work` ⇒ round `not-met`, one fix task opened. | Require a listing to be empty for `not-met`. |
| A9 | Named files: a criterion naming `backoff.js` for a **modified** file whose import lines are outside the diff hunks ⇒ prompt has a full-content block containing those lines; a 70 KiB file is cut at 64 KiB with the cut stated; no path token ⇒ no section. | Drop the section; or skip files that appear in the diff. |
| A10 | In-flight: envelope `responseSchema` ≠ current and a v1-shaped answer ⇒ `contract-superseded`, asked again once; when ask-again is unavailable ⇒ round `invalid`. | Remove the superseded branch (first answer becomes plain `invalid`). |
| A11 | A pre-v2 round (no `checked`/`inspected`) parses through the wire schema and renders in brief and panel exactly as today (string equality on brief lines). | Make `checked` required in `webProtocol.ts`. |
| A12 | Shape scan (Rule 9 corollary 2): no assertion in these tests reads back a value the test itself wrote before the call under test. | — (review step; recorded in the plan). |

Not claimed by any criterion: that a real model now judges #544-like cases correctly. Q3 covers that.

## 6. Open questions

- **Q1** Should clarify/split turn a mechanically checkable prohibition into a required check in the target repo's own
  tools (an `rg`, a lint rule, a test)? It would make the constraint executable without Orca knowing the language.
  Recommendation: yes, as a separate issue after this lands; it changes the split prompt and the delivery plan, not the
  review.
- **Q2** `only`/`without`/`仅` widen the prohibition set a lot. Keep them (cost: listings and possibly re-asks) or start
  narrow? Recommendation: keep, measure the re-ask rate in the activity log for two weeks.
- **Q3** One paid real-provider review of the #544 fixture (both the compliant and the violating tip) before telling
  the tester it is fixed. Needs the human's authorization for the paid run.
- **Q4** The same `checked` field for `criteriaReview` and the final review? Out of scope here; they have their own
  schemas.
