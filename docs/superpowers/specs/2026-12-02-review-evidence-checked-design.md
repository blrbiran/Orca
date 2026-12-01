# A review's `met` says what was checked, and a prohibition's `met` shows what was inspected (#544, second half)

Status: Revision 1 (review round 1) applied in place; implementation on the same branch. Author: Claude Opus 5.5, subagent session of 2026-12-02, worktree
`.wt-orca-spec-544-560`, branch `docs/spec-544-560`. Written against Orca `main` at `73538311`
(`docs(handoff): record session eea3b4cf -- ...`); every `file:line` below was read at that commit. Nothing here is
implemented at that commit; the Revision 1 section at the end records what review round 1 changed and why.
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

## 2. Design (as revised by review round 1)

### 2.1 Answer schema

Per criterion (new keys in **bold**; every key required, as today, because providers' strict structured output requires
every property):

```
{ "id", "verdict", "missing", "fixableBy",
  "evidence": [ { "path", "line", **"checked"**: string } ],
  **"prohibition"**: boolean,
  **"inspected"**: [ { "path": string, "occurrences": [ { "line": integer|null, "text": string } ] } ] }
```

- `checked` — what was verified at that location, as a relation ("backoff.js imports only node:timers/promises; no
  import of policy"), never "path exists".
- `prohibition` — the reviewer's reading that the criterion forbids or limits something (Rule 5). Code adds a floor
  (§2.3); the floor can widen, never narrow, the set.
- `inspected` — each file or record looked at and, in it, every occurrence bearing on the relation, verbatim from the
  material shown. `occurrences: []` means "searched and found none". `[]` is allowed for a non-prohibition.

Limits (in the prompt; code keeps the first ones and marks the stored criterion `inspectedCut: true` when it drops or
shortens any): 3 inspected paths × 6 occurrences × 120 B of `text`; `checked` 300 B. Lint (§2.4) runs on the **uncut**
answer; only the stored copy is cut. `REVIEW_MAX_OUTPUT_TOKENS` is raised from 16,000 to 32,000 (a ceiling, not a spend):
criterion A13 builds the worst-case answer (15 prohibitions at every limit) and asserts its JSON is under 2 bytes per
token of the cap, the stated design assumption, so a breach is seen in the gate, not assumed away.

No contract-id bump: the id (`orca-requirement-review-contract-v1`) is written at `:451` and `:902` and read nowhere.

### 2.2 Prompt

- The `verdict met` / `not-met` / `cannot-judge` lines (`:255-259`) gain the v2 shape and: `checked` names the relation
  verified; existence, size or hash alone are what they are and say so.
- Added: "A criterion that forbids or limits something is a prohibition: set `prohibition: true`. Whatever the verdict,
  list in `inspected` every file or record you examined for it and, in each, every occurrence relevant to the relation,
  copied verbatim from the material above (for an import rule: every import line of the subject file); an empty list
  says you searched and found none." The first version's "answer cannot-judge if the material does not show the
  subject's whole content" sentence is **not** added (it would route ordinary cases to a person).
- The three 2026-11-28 guidance lines stay.
- New section "Files the criteria name, in full at the reviewed tip" (§2.5).
- On a re-ask (§2.6), a section "Orca refused your previous answer for this round" naming each reason.

### 2.3 Prohibition floor (code)

A criterion is a prohibition when the reviewer says so **or** its text matches `PROHIBITION_PATTERN` (one exported
constant). Revised after measuring it on the 32 distinct criteria stored locally (`requirement_rounds`, see Revision 1,
544-5): English `must not|mustn't|must never|shall not|should not|may not|do not|does not|don't|doesn't|never|unchanged|
no existing`, Chinese `不得|不应|不允许|不准|不许|禁止|严禁|不要|只能|不(?:修改|改动|改|引入|依赖|调用|导入|写|删除|新增|包含)`,
with `不仅` excluded. Dropped as too noisy: `only`, `without`, `no longer`, `cannot`, `仅`, `不再`, `不可`, `不能`, `勿`.
On the 32 local criteria it flags exactly the two real prohibitions ("本次工作不修改 web/src …" and "test/cli.test.js and
test/notes.test.js are unchanged …") and not "仅 owner 可用的控件 … 为什么不能操作"; that table is criterion A2.

### 2.4 Lint (code) and what it does to a verdict

| # | Rule | Reason code |
|---|---|---|
| L1 | every evidence item's `checked` is non-empty after trim | `checked-empty` |
| L2 | prohibition ∧ `met` ⇒ `inspected` non-empty | `prohibition-unlisted` |
| L3 | every `inspected.path` names shown material: a segment of the prompt (§2.5) or one of `REVIEW_RECORD_PATHS` (`:90`); multi-directory paths keep `<key>:<path>` | `inspected-unshown` |
| L4 | every occurrence's `text` is found in **that path's own segment**: whitespace runs collapsed on both sides; one leading diff marker (`+`/space) stripped from the quote; a trailing `…` or `...` makes it a prefix match; in a diff segment only `+` and context lines count (a quoted removed line does not); a full-content or records segment counts every line | `occurrence-unshown` |

The **segments** come from the prompt Orca sent (`work.prompt` of the run's start envelope, read in `evaluate`):
- each file's slice of a diff, starting at its `diff --git a/P b/P` line (P recovered by splitting the header in half,
  valid because renames are off), keyed `P` or, under a `Directory <key> (…)` heading, `<key>:P`. The diff is now run
  with `-c core.quotePath=false`, so non-ASCII paths are written raw; a path git still quotes (one with `"`, `\` or a
  control character) has no segment and its listing is unverified, never refused;
- each named-file block (§2.5), keyed by its path;
- one records segment — the "What Orca recorded beyond the diff" lines and the acceptance-baseline lines — serving every
  `orca:*` path.

Code guarantees only that a listed path is shown material and that each listed occurrence is in it. It does **not**
guarantee completeness (an empty listing of a shown path passes; the brief prints "backoff.js (0 lines — reviewer found
none)") nor that an occurrence does or does not violate the relation.

**Effect** (Revision 1, 544-1/-7/-9): a lint failure never stops a group and never changes a verdict.
1. On the round's **first** call, an answer that is `invalid` (any existing structural reason) **or** that has a lint
   failure on a `met` criterion is asked again once through `askReviewAgain` (bound: exactly one run per round work item,
   `:892`; shared with the shape re-ask; at most one extra paid call per round). The new call's contract carries
   `reask: [{criterionId, reason}]` (copied by `askReviewAgain` like `note`), rendered as the refusal section.
2. Otherwise — a second call, ask-again not possible, or failures only on `not-met`/`cannot-judge` criteria — every
   verdict stands; each failing criterion is stored with `unverified: [reason codes]`, and occurrences that failed L4 are
   dropped from the stored listing. Structural `invalid` on the second call keeps today's path (Problems, `why:
   invalid`).

`unverified` is display only: no new verdict, state, `why`, or Problems row; the done gate, automatic fix and
`settleNotPassed` (`:1024`) read verdicts as before.

### 2.5 Material: files the criteria name, in full

A modified file appears only as diff hunks (`groupChanges`, `:789`), so without this L2 would leave `backoff.js`'s
untouched import lines unlistable.
- Path-like tokens of the criterion texts (containing `/`, or ending in `.<1–8 alnum>`) are matched against the paths at
  the reviewed tip (`git ls-tree -r -z --name-only <tip>`) exactly or by basename; Orca's own runtime paths are excluded.
- Order: criterion order, then path. Each matched text file is shown whole at tip unless the diff already shows it whole
  (status `A` and the diff not cut). 64 KiB per file, 128 KiB in total, a cut stated in the block; binary files are
  skipped (a NUL byte). This budget is separate from the diff's.
- Repository and folder groups only. A multi-directory group gets no named-file section in this version (Revision 1,
  544-10): its listings for files the hunks do not show end `unverified`, which is display only.
- Each block: `=== Full content at the reviewed tip: <path> ===` … `=== end of <path> ===` (the segment key).

### 2.6 Records, views, compatibility

- `CriterionVerdict` (`requirementReviewRecord.ts:16-21`): evidence items gain optional `checked`; the verdict gains
  optional `prohibition` (`true` only), `inspected`, `inspectedCut`, `unverified`. Optional because earlier rounds lack them; the
  wire schema (`webProtocol.ts:1911-1914`) and `web/src/controlTypes.ts` gain the same optional keys.
- `group brief` (`verbs.ts`): every round that lists criteria prints `checked` after the first evidence path; a
  prohibition adds `inspected: <path> (<n> lines)` per path, `(0 lines — reviewer found none)` for an empty one, and
  `(cut)`; an unverified criterion adds `unverified by Orca: <reasons>`. The **passed** branch (`reviewLines`,
  `verbs.ts:595`), which printed no criteria, now prints the prohibition criteria with the same lines (544-8).
- Panel `RequirementReviewPanel.tsx`: `checked` after each evidence item; the listing; the unverified reasons.
- The automatic fix task's findings (`fixTaskContract`, `:1112`) quote a not-met prohibition's listed occurrences, so
  the fixer sees the offending line.
- An older build reading new rounds is not supported (strict wire schema), as for `fixableBy`.
- ccloop unchanged; no migration.
- Cross-spec: `evaluate` now reads `work.prompt`; `2026-12-02-control-db-row-reclaim-design.md` registers it as a
  live-run reader (it runs at settlement; prompts are pruned only from sealed runs).

## 3. Rejected alternatives

1. **Compute an import graph (tester's criterion 1).** Orca reviews JS/TS (ESM, CJS, re-exports, `import()`, path
   aliases, bundler config), Python, Go, Rust, shell, docs, images and folders. A correct "directly or transitively"
   graph needs each ecosystem's module resolution; a wrong graph produces a *confident* false verdict. Prohibitions are
   also "must not contain secrets", "only touch `src/x`", "不修改 web/src". Mapping prose to (subject, relation, object) is
   still the model's job. A mechanically checkable prohibition belongs in the target repository's own toolchain as a
   required check (deferred, Q1).
2. **Prompt-only / optional `checked`.** That was the first half; the tester's recheck found no change in the record.
3. **Lint `checked` prose for "path exists".** Brittle and trivially evaded; L2–L4 are structural.
4. **Route a lint failure to cannot-judge** (this spec's first version). It stops the group for a person and suppresses
   the automatic fix of the other criteria (`:124`, `:1040-1041`) — against the goal of no deliberate intervention.
5. **A new verdict or state** (`met-unverified`). Done gate, Problems, panel and wire schema for a display fact.
6. **A contract-id bump with a superseded-answer branch.** The id is never read; one re-ask rule covers an in-flight
   old-shape answer like any other invalid first answer.
7. **A second, prohibition-only reviewer call; sending every changed file whole.** Cost without a matching gain.

## 4. Rollout

One branch with the criteria below; no data migration. Takes effect after `npm run build`, `npm run build --workspace
web`, `orca panel restart`. Earlier rounds display unchanged. #544 may be reported "fixed, awaiting re-run" only after one
real review of a prohibition criterion is observed (Q3).

## 5. Acceptance criteria

Gate: `npm test` (Rule 18) exits 0 with these files selected. Each mutation is made in a `git clone --local` copy and
seen red (Rule 9).

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| A1 | An answer without `checked` is `invalid` (`schema:…checked`); a whitespace `checked` on a `met` is `checked-empty`. | Make `checked` optional in the zod schema; drop L1's trim. |
| A2 | `PROHIBITION_PATTERN` on the 32 measured criteria flags exactly the two real prohibitions; `不仅`, "read-only", "仅 owner 可用 … 不能操作" are not flagged; "must not import", "不得", "禁止" are. | Remove `不(?:修改…)`; or re-add `仅`. |
| A3 | #544 shape: AC4 `met`, `checked: "path exists"`, `inspected: []`, `prohibition: false` on the first call ⇒ activity `asked-again` with `prohibition-unlisted:AC4`; a second call is claimed; its contract carries `reask`. | Delete L2; or let `prohibition: false` override the floor; or drop `reask` in `askReviewAgain`. |
| A4 | Same on the second call ⇒ round `passed`, AC4 stays `met` with `unverified: ["prohibition-unlisted"]`; brief (passed branch) prints the unverified line. | Turn the unverified criterion into cannot-judge; or drop the passed-branch lines. |
| A5 | Grounding: `inspected: backoff.js` quoting a line present only in `explain.js`'s diff slice ⇒ `occurrence-unshown` for AC4. | Match L4 against the whole prompt. |
| A6 | A quoted **removed** (`-`) line of the path's own slice does not satisfy L4; whitespace/`+`-marker/trailing `…` variants of a present line do. | Count `-` lines; drop the normalisation. |
| A7 | L3: an inspected path not in any segment nor a record ⇒ `inspected-unshown`. | Delete L3. |
| A8 | Segments: a non-ASCII path's diff slice is found (`core.quotePath=false`); a multi-directory slice is keyed `<key>:P`; records segment serves `orca:acceptance`. | Drop `-c core.quotePath=false`. |
| A9 | Not-met prohibition with one bad occurrence ⇒ verdict kept, fix task opened, bad occurrence dropped, `unverified: ["occurrence-unshown"]`, no re-ask; the fix goal quotes the good occurrence. | Invalidate on not-met lint; or omit the occurrence quote from the findings. |
| A10 | Ask-again impossible (second run already on the work item) ⇒ unverified flags, no third call. | Remove the bound. |
| A11 | Named files: a criterion naming `backoff.js` (modified, import lines outside the hunks) ⇒ full-content block; criterion order then path; a 70 KiB file cut at 64 KiB with the cut stated; total stops at 128 KiB; no token ⇒ no section. | Drop the section; or skip files present in the diff. |
| A12 | Pre-v2 rounds parse through the wire schema and print in brief exactly as before; a `cut: true` listing prints `(cut)`. | Make `checked` required in `webProtocol.ts`; or drop the `(cut)` marker. |
| A13 | Worst-case answer for 15 prohibition criteria at the limits serializes under 2 × `REVIEW_MAX_OUTPUT_TOKENS` bytes. | Raise the limits to 5 × 8 × 160 B (the first revision's). |

Review steps, not criteria: the Rule 9 corollary-2 scan (no assertion reads back a value the test wrote before the
call under test), recorded in the plan.

## 6. Open questions

- **Q1 (deferred by the controller)** Turn mechanically checkable prohibitions into required checks at split time.
- **Q2** Measure the re-ask rate from activity after two weeks; narrow or widen the floor then.
- **Q3** One paid real-provider review of the #544 fixture before telling the tester it is fixed (needs the human).
- **Q4** `checked` for `criteriaReview` and the final review: out of scope.
- **Q5** Named-file material for multi-directory groups.

## Revision 1 — review round 1 (2026-12-02, same session, Claude Opus 5.5)

Review: `scratchpad/review-544-560.md` of the coordinating session (independent reviewer). Controller decision: v1 is
the final review shape for this issue; turning prohibitions into required checks is deferred (Q1). The body above was
edited in place (the spec was not yet on `main`); the first version is in this branch's first commit (`de8d3e42`).

| Finding | Resolution |
|---|---|
| 544-1 BLOCKER lint ⇒ cannot-judge stops the group | Lint never changes a verdict; `unverified` flags, display only (§2.4). The cannot-judge prompt sentence dropped (§2.2). |
| 544-2 BLOCKER segments relied on headers that do not exist | Segments from git's own `diff --git` lines with `core.quotePath=false`, Orca's own named-file markers, one records segment (§2.4). Unsegmentable paths ⇒ unverified, not refused. |
| 544-3 L4 matching | Whitespace collapse, one marker stripped, `…` prefix, `+`/context only, lint on uncut text (§2.1, §2.4); A6. |
| 544-4 empty listing passes | Stated; rendered "(0 lines — reviewer found none)" (§2.4, §2.6). |
| 544-5 keyword floor noisy | Measured on 32 local criteria; list revised (§2.3); A2 uses that table. |
| 544-6 output size | Limits 3 × 6 × 120 B and the cap raised to 32,000 tokens (implementation: 5 × 8 × 160 B at 16,000 failed the A13 bound); A13. |
| 544-7 not-met lint | Keep verdict, drop bad occurrences, flag; no re-ask (§2.4); A9. |
| 544-8 brief passed branch prints nothing | Passed branch prints prohibition criteria (§2.6); A4. |
| 544-9 contract bump / superseded branch | Cut; one re-ask rule for any invalid or `met` lint failure on the first call (§2.1, §2.4). Old A10 removed. |
| 544-10 missing criteria | L3 → A7; `reask` copy → A3; fallback → A10; ordering/budget → A11. Multi-directory named files deferred (Q5) instead of a budget split. |
| 544-11 NITs | Fix findings quote occurrences (A9); old A12 relabelled a review step; `(cut)` → A12. |
