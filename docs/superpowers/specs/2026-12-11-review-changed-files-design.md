# The presented changed-file list is citable evidence (#689)

Status: focused re-review resolved the marker/row blockers; fixes adopted (bounded typed offsets frozen in the prepared
drive record; exact sent-prompt row slices; escaped refusal). Proceeding to plan and implementation on its own branch.
No product writes, publication, merge, push, or provider call. Author: Claude Code subagent,
2026-12-11, worktree `agent-a8944b43e598d28fe`; written against Orca `77ef7717`; every `file:line` below was read there.

Inputs: issue 689 reconstructed from the sibling `orca_archived_files/issue-20261023.md` (line 3448); the
`#544` spec `docs/superpowers/specs/2026-12-02-review-evidence-checked-design.md`; the code named below. The exact
first-round AC11 JSON is absent from this tree. The reconstruction says: AC11 was `met`; its `inspected` named
`changed-files` with occurrences `M README.md`, `M src/cli.js`, `A src/worklog/model.js`,
`A test/worklog-model.test.js`; Orca rejected it as `inspected-unshown`, asked again, and ran a second review of
129,340 tokens. This spec treats that reconstruction as the requirement and does not claim the original object is
available. Current scope is the repository's root-path authorization only; no provider call and no auth change are
part of this design.

## 1. Problem

`reviewMaterialSegments` (`src/control/reviewEvidence.ts:43-71`) builds a segment only for a file's diff slice, a
full-content block, and `orca:records`. `lintCriterion` (`:96-110`) accepts an `inspected.path` only if it finds such a
segment or a record path. The changed-file list is already in the prompt — `FILES_HEADING` and one `fileLine` per
changed file (`src/control/requirementReview.ts:183-184`, `:300-306`, `:188` in a multi-directory group) — but it has
no citable name. A reviewer that writes `changed-files` is refused even when every occurrence it lists is verbatim
from that list.

The defect is naming and validation, not missing material. The list shows membership, status, byte count and sha256
only. Recovering it by searching the prompt text is unsafe: an idea, statement, criterion, note or Git path can
contain marker-like text. The fix therefore uses renderer-owned boundaries, row-exact citations, and an escaped,
bounded refusal reason.

## 2. Design

### 2.1 Names and vocabulary

| Name | Meaning | Status |
|---|---|---|
| `P` | a changed file's diff slice or full-content block | unchanged |
| `<key>:P` | the same in a multi-directory group (`dirEvidence`, `requirementReview.ts:114-119`) | unchanged |
| `orca:acceptance`, `orca:delivery`, `orca:delivered-acceptance` | record pseudo-paths, matched exactly (`REVIEW_RECORD_PATHS`, `:111`) | unchanged |
| `orca:records` | the one internal records segment; never a citable path | unchanged |
| `changed-files` | the presented changed-file list of a single-directory group | new |
| `<key>:changed-files` | the presented changed-file list of one directory | new |

`changed-files` does not use the `orca:` record namespace: it is a file list, not a record. No other spelling is a name.
The heading text, `changed files`, `files-changed`, case variants and localized forms remain unknown paths.

### 2.2 Renderer-owned material (the authority)

No part of lint re-parses the prompt with markers. The renderer that builds the prompt also returns the material it
emitted:

- `buildReviewPrompt` keeps its string API for existing callers. A new `renderReviewPrompt(input)` returns
  `{ prompt, material }`, where `material` is
  `{ promptSha256, lists: Array<{ name, headerLine, footerLine, rows: Array<{ line, shortEnd, short }> }> }` with 0-based
  line indices into `prompt.split("\n")`. The renderer records the exact `status path` span (UTF-16 columns `[2, shortEnd)`) as it writes each complete row.
- At A2 prepare (`stepA2SingleCall`, `executionDriver.ts:1526-1544`) the request carries the material as one optional,
  typed field. The driver freezes it in the **existing run's prepared drive record, in the same transaction that writes
  `envelopeHash` and `prepared: true`**, so a dispatch can never carry a prompt whose offsets were not frozen. There
  is no new table, no new DB key, no prompt-sha-keyed canonical record, no GC path and no peer/wire key. A failed write
  fails A2; no prompt without its offsets is dispatched.
- At evaluate, `sentPrompt` (`requirementReview.ts:1030-1038`) still reads the prompt from the start envelope. The
  handler reads `run.drive.reviewMaterial` and verifies, without regex scanning:
  1. the frozen `promptSha256` equals `sha256(sentPrompt)`;
  2. the frozen serialization is within the cap (below);
  3. every list's `name` is unique, `headerLine < footerLine`, both in bounds, and those two prompt lines equal the
     exact marker strings for that name;
  4. `rows.length === footerLine - headerLine - 1`, each row's line is `headerLine + 1 + i` in order, and the
     frozen short quote and ending column agree with the row's actual boundary. Verify from the right against the
     canonical byte-count, SHA (or deletion dash), and optional binary annotation suffix, never at the next space.
     A filename may contain spaces or resemble the metadata fields;
  5. referenced prompt rows are single-line and control-free.
  Any failure, an absent field, or an unreadable one yields **no list segments**: `changed-files` is then an unknown
  list name. There is no textual fallback. A malformed optional field does not make the containing run unreadable:
  the drive read schema drops just that field, and the review consumer strictly checks its raw value independently.
  Views never expose the internal material.
- **Serialization cap:** `REVIEW_LIST_MATERIAL_MAX_BYTES` (64 KiB) over the frozen JSON. The renderer decides citable
  lists before emitting lines, so over-cap lists are rendered without a citable ID and stated unreferenceable; the
  validator re-checks the cap on read. Legacy runs and a mismatched or missing freeze fail closed as above.
- This preserves the same authority as `#544`: the sent prompt, its truncation and the settlement transaction. Diff
  truncation does not affect the list, because the list is rendered separately and completely; if a future list cap
  omits entries, only displayed records enter `material` and omissions are stated in the prompt.

### 2.3 Prompt and collision

The list stays byte-for-byte as today except for markers and one sentence. Single-directory:

```
Files the group changed (...):
=== changed-files ===
- M README.md 1234 <sha256>
...
=== end of changed-files ===
```

A multi-directory group places the analogous marked list inside each changed directory's section and names it
`<key>:changed-files`. Markers and names come from one exported constant and marker functions beside the existing
full-content markers, and from the directory key the renderer already has.

The prompt adds: "The marked changed-file list shows only that the group changed these paths, with that status, byte
count and sha256; it does not show a file's content. Cite it as `changed-files` (or `<key>:changed-files` in a
multi-directory group). A list marked not citable cannot be cited."

**Render safe.** A path containing a control character, a line break, `U+2028` or `U+2029` is never citable: its
list gets no marker and is stated unreferenceable, and that row is rendered with the path JSON-escaped so the prompt
stays single-line. Safe paths keep the existing `fileLine` text byte for byte.

**Collision with real paths.** If a changed file's path exactly equals a list name (`changed-files`, or
`<key>:changed-files`), the real file's own segment keeps the name and the list's citable name is suppressed for that
round; the prompt states that this list is not citable. This is decided from the structured `changedFiles` input, not
from prompt text, and applies whether or not that file's diff slice was clipped. The list is never allowed to shadow
a real path. A collision whose slice has no hunk row or binary summary (including a clipped header alone) cannot be
inspected even with `occurrences: []`; a shown file body keeps ordinary diff behavior.

### 2.4 Exact list citations

A list occurrence is matched against the renderer's records **and the exact sent-prompt slice**, not against joined
segment text:

- The occurrence's `text` is first stripped of one trailing `\r`/`\n`. It matches iff it is **exactly equal** to one
  of: (a) the whole recorded `line` (the exact sent-prompt line, including its leading `- ` and all verified metadata);
  or (b) the exact `status + " " + path` built from the recorded fields. The reconstructed AC11 form (for example
  `M README.md`) is form (b). No other form is accepted.
- The validator compares the recorded short quote with the exact slice delimited by the renderer, not a search or an inferred prefix. Every row is between that list's own markers in order.
- A quote that is not single-line, or that contains a control character, `U+2028` or `U+2029`, is rejected: an
  ambiguous multi-line path can never be a list citation.
- No whitespace collapse, prefix/suffix matching, case folding, `+`-marker stripping or `…`/`...` prefix reading is
  applied to a list citation. `guide.md` does not match `guide.md.bak`; a substring or a concatenation of two rows
  does not match; a wrong status or wrong metadata does not match; partial metadata (`M README.md 123`) does not
  match form (a) or (b) and is rejected.
- Every occurrence on a list citation must have `line: null`, because the list has no line numbers. A non-null line
  fails with the new reason `list-line-not-null`. A cited record not displayed by this list fails
  `occurrence-unshown`.
- L4 (`reviewEvidence.ts:79-88`) is unchanged for diff, full-content and records segments: whitespace collapse, one
  leading marker, trailing ellipsis, and `+`/context-only in diffs. The list deliberately does not inherit L4.

### 2.5 Evidence versus inspected, and preserving existing formats

- Both keys use the same list names. In `inspected`, the exact matching above applies.
- In `evidence`, a list citation is guidance only: `path` is the list name, `line` is `null`, and `checked` names the
  membership or metadata fact. It proves only membership, status, byte count and sha256, never content. No new evidence
  lint is added; the multi-directory evidence check (`:139-143`) is unchanged and accepts `<key>:changed-files` as a
  `<key>:<path>` entry.
- Record pseudo-paths keep the exact-match records segment; full-content blocks keep their markers and L4; diff slices
  keep `diff --git` segmentation and L4. None of their formats change.

### 2.6 Lint, refusal reason, and settlement

L3 (`reviewEvidence.ts:110`, `#544` §2.4) gains the verified list segments as legal shown material; its rejection is
otherwise unchanged. Lint still checks only that the cited text was shown; it never judges sufficiency or changes a
verdict. The one-re-ask bound (`requirementReview.ts:1126-1129`) and display-only effect are unchanged.

**Refusal reason.** An unknown `inspected.path` now yields
`inspected-unshown:` + a JSON string of `cut(path, 120)` (quotes and escaped contents). JSON escaping keeps the reason
single-line and covers newlines, quotes, backslashes, control characters and `U+2028`/`U+2029`; the whole reason is
bounded to 1,024 UTF-8 bytes. For a multi-directory path the whole `<key>:<path>` is encoded as one string, so no
re-splitting is needed; record and `<key>:<path>` validation keep using `dirEvidence` and the exact record set. The
renderer decodes the payload **only to validate it** (a string within the bound), then re-escapes it and wraps it in
quotes again; it never interpolates the decoded string raw. A bare legacy `inspected-unshown` or a non-JSON suffix
falls back to the existing `REASK_TEXT` line (`:71-76`) without a path, also rendered single-line. Old stored bare
reasons stay readable. The activity `reask` entry and the stored `unverified` entry carry the same bounded string.
`REASK_TEXT` gains `list-line-not-null`.

**Settlement.** The first `asked-again` activity is append-only and keeps its original reason even if a later round
passes or corrects it. On the second call, a failing criterion keeps the reviewer's verdict and is stored with
`unverified: [reason]`; `group brief` (`verbs.ts:657`) and the panel display it, and no third call is made. An invalid
second answer keeps today's `invalid` path. This is decided in `completeInTransaction`, not in the lint helper.

## 3. Malformed, duplicate and omitted material

- **Malformed:** material that fails its strict schema, has out-of-bounds or overlapping ranges, or whose lines differ
  from the sent prompt is rejected as a whole; no list name is citable that round.
- **Duplicate:** duplicate list names or two lists/rows claiming the same line range are rejected as malformed; no
  arbitrary winner is chosen.
- **Omitted:** only displayed records are citable; an omitted entry has no record and its citation fails. A future list
  omission line is stated in the prompt, and the material records the omission count for display only.
- **Missing sent prompt or material:** same as malformed — list names unknown; other segments behave as today (`#544`
  already treats an unreadable prompt as no segments).
- **Legacy or mismatch:** a run whose drive record has no frozen material (written before this change), or whose
  material does not verify, fails closed. It does not rebuild material from the prompt, the repository or the current
  group state.

## 4. Rejected alternatives

1. **Scan the prompt text for markers.** Idea, statement, acceptance criteria, notes or Git paths can contain
   marker-like text. Rejected in favor of renderer-owned line ranges verified against the sent prompt.
2. **Accept the heading or natural-language aliases.** It would guess spellings and locales and could admit material
   not shown. The prompt names one exact list.
3. **Substring or collapsed-whitespace matching for list rows.** It conflates `guide.md` with `guide.md.bak` and
   cross-row text. List citations are row-exact.
4. **Re-read git status in `evaluate`.** That validates the current repository, not what the reviewer was shown.
5. **Name it `orca:changed-files`.** It breaks the reconstructed AC11 replay and conflates a file list with the record
   namespace.
6. **Let a list citation prove contents or auto-pass a prohibition.** The list has no content.
7. **A raw path suffix after the reason code.** Colons and newlines in paths make it ambiguous and multi-line; JSON
   encoding is bounded and decodable.

## 5. Existing criteria explicitly changed

The user approved only the changes necessary to make the list citable.

| Existing criterion | Change |
|---|---|
| `#544` §2.4 L3 / A7 | Legal shown material includes verified list segments. An unknown path is still `inspected-unshown`, now with an encoded path; A7's rejection case remains. |
| `#544` A8 | The expected segment set includes a list name when the prompt presents one; material comes from the renderer, not marker parsing. |
| `#544` A4 / §2.6 and re-ask text | `inspected-unshown` carries a bounded, escaped path; old bare values still display. |
| `#544` A11 / A13 | Named-file behavior and the existing worst-case bound (15 prohibitions at the limits under 2 x 32,000 bytes) are preserved; the list adds no new output beyond the rows already shown. |
| `#689` AC2 | The "normalize the heading's natural alias" alternative is rejected; the prompt names the list exactly and unknown paths stay rejected. |
| `#689` AC3 | The prompt gives `evidence` and `inspected` the same list name; list citations are metadata-only and `line: null`. |
| `#689` AC1, AC4, AC5 | Adopted as written; AC1/AC4 use the reconstructed answer in C1. |

## 6. Acceptance criteria

Every mutation is made in a `git clone --local` copy and seen red (Rule 9). Tests drive the handler's actual
prepare/evaluate/complete path where settlement is asserted.

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| C1 | Replay and settle: the reconstructed AC11 answer settles the round `passed`; no `asked-again` activity; the stored AC11 has no `unverified`; the four occurrences match form (b). | Remove list records; or settle only the lint helper in the test. |
| C2 | Names: `changed-files` and `<key>:changed-files` pass when presented; `Files the group changed`, `files-changed`, `CHANGED-FILES` and an unknown `<key>` fail `inspected-unshown:<encoded>`; no alias is normalized. | Add alias normalization; or key every list as bare `changed-files`. |
| C3 | Exact rows: whole `fileLine` and `status + " " + path` pass; `guide.md` vs `guide.md.bak`, a substring, two rows joined, wrong status, wrong sha/bytes, and partial metadata fail. A list citation with a non-null line fails `list-line-not-null`. | Use substring/L4 matching for lists; or ignore a non-null line. |
| C4 | Isolation: `docs:changed-files` quoting `M guide.md` passes; `src:changed-files` quoting it fails; real `<key>:P` behavior is unchanged. | Use one flat list for all directories. |
| C5 | Authority: the material is frozen in the prepared drive record in the same write as `envelopeHash`; evaluate verifies the frozen hash against the sent prompt and checks every line. A wrong hash, missing field, legacy run, overlapping/duplicate ranges, or a changed prompt line yields no list names. A prompt containing marker-like text in idea/statement/criteria/note/path does not create a list. | Recover segments by scanning prompt text; freeze in a separate write; or trust material without verifying its hash/ranges. |
| C6 | Re-ask and settlement: first unknown path yields `asked-again` with the bounded, single-line `inspected-unshown:<JSON path>` and the rendered refusal names it; a path with `:`, newline, quote and backslash round-trips; the second failure stores `unverified: [same reason]`, displays it, makes no third call; the first activity is unchanged after a later round passes. | Drop the path; store a raw multi-line reason; rewrite the first activity; or call a third time. |
| C7 | Vocabulary: `orca:acceptance` still passes through records; `orca:records` remains unknown; a real file path still passes; a multi-directory evidence path whose key is not a member and is not a record is still invalid. | Route every `orca:*` path to records. |
| C8 | No new output: the marked list's rows are byte-identical to `fileLine` and their count is unchanged; the existing A13 fixture (15 prohibitions at the limits) still serializes under 2 x 32,000 bytes. | Re-render rows in a second format; or raise the listing limits. |
| C9 | Prompt safety: the prompt states the list shows membership, status, byte count and sha256, never content; no citation to the list is described as proof of a file's content. | Delete the metadata-only sentence. |
| C10 | Collision: a real `changed-files` path suppresses the list even if clipped; a header with no body cannot satisfy an empty inspection. A genuine displayed file body still uses ordinary diff occurrence rules. | Let the list win; accept a header without file evidence; or discard the real body. |
| C11 | Preservation: diff, full-content and records segments still use their markers and L4; record, `<key>:P` and evidence formats are unchanged. | Apply list row-exact matching to diff/full/records. |
| C12 | Bounds: the frozen material serializes within `REVIEW_LIST_MATERIAL_MAX_BYTES`; an over-cap list is rendered without a citable ID and stated unreferenceable, and its name is unknown; an over-cap frozen field is treated as malformed. | Freeze unbounded material; or let an over-cap list keep its name. |
| C13 | Render safe: a path with a newline, control character, `U+2028` or `U+2029` is never citable, its prompt row stays single-line, and quoting it fails. | Render an unsafe path raw; or accept a multi-line quote. |

## 7. Rollout and open questions

One branch; no migration; earlier rounds display unchanged. The change takes effect after the normal build and panel
restart. Authorization remains root-path only; no provider call is required for the code gate. The material is a
bounded optional field on the run's prepared drive record, so it is reclaimed with the run row and needs no GC path.

Open: whether `changed-files` should also be citable in `criteriaReview` and the final review (out of scope here); the
rare real-path collision (deterministic, unexercised by real data); and whether a future list cap needs a citable
omission marker.
