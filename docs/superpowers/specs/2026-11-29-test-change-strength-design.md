# Specification: a changed test is not a weakened test, and the system must say which it knows

> 2026-11-29 · Orca · status: **proposed** · tester #498 and #508
>
> One sentence: the static scan cannot tell whether a test got weaker, and it currently prints as if it can. This spec
> makes the system say what it actually knows, and gives the acceptance a floor so "make it green" stops being the
> cheapest path out of a red.

## 1. What the two issues really are

They look like one problem and are not.

**#498** — `acceptanceTestChanges.ts` counts three *structural* weakenings: fewer assertions, a new `skip`, a removed test
declaration. The review-fix that triggered it added a `.sort()` to an existing assertion's comparison: assertion count
unchanged, declarations unchanged, no skip. All three signals were empty, so `group show` printed
`weakening signals: none detected`. A person reads that as "the tests were not weakened"; the truth is "this scan cannot
see this".

**#508** — As of HEAD (verified 2026-11-29 at `37a4e210`), **most of #508 has landed** and the ledger's line references
(`:299`, `:334`) describe an obsolete revision:

- There is **no `suiteExits: []` early return**. `runAcceptance` runs every union check without breaking on red
  (`src/control/groupAcceptance.ts:392-402`), and the comparison loop reads `attemptsByCommand` unconditionally (`:461`).
  A regression criterion already pins it: `tests/control/groupAcceptance.test.ts` "runs every union check after an
  earlier check fails and preserves each exit".
- **There is no "tip twice and base twice" gate.** `acceptanceResultOf` (`:224-235`) has no run-count condition; the only
  `length === 2` in the file is a `flaky` display flag. `tests/control/groupAcceptanceFullSuite.test.ts:354` already
  asserts a known failure as `passed-relative` with `exits: ["1","0"]`.
- `base_check_results` has no identities, exit code or test count; identities live in
  `acceptance_failure_baselines`, and `runAcceptance:470` **already reads that table**.

What is genuinely left is narrower, and it is still #498's trigger:

- **A red suite is always re-run once** (`:426`: `if (suiteAttempts.length === 1 && (suiteAttempts[0]!.exit !== "0" || reported > 0))`).
  That second run costs a full suite and is not needed when the stored identities already match — this is the real
  saving, and it is a run-count change, not a verdict change.
- **A non-suite command whose base was green is `failed` by accident**: `:483-484` sets the `base-green` /
  `non-comparable` reason only `when command === suite`, so a union command gets its reason from `:548`'s empty-`baseKeys`
  path instead. Correct today, unexplained.
- **#498 itself is entirely unfixed**: the static scan cannot see a loosened assertion, and `group show` prints
  `weakening signals: none detected`.

**#508 is #498's trigger**: the cheapest way out of a stuck group was still to loosen the test.

They share one foundation: the acceptance has to be able to say "not a new failure" credibly, or people will keep
editing tests.

## 2. Decisions

### 2.1 #498: three truths, three words

Replace the single `weakeningSignals` with three fields the record can distinguish, and print all three:

| Field | Meaning | Computed by |
|---|---|---|
| `structuralSignals` | **the existing signal set, unchanged** — not "the three assertion counts". `acceptanceTestChanges.ts` emits nine further kinds outside the modified-file branch (`script-removed`, `script-changed`, `test-config-added/changed`, `workflow-changed`, `check-script-deleted/changed`, `deleted`, `package-scripts-unreadable`); narrowing the array to three would silently drop them and redden six existing assertions | the current scan, moved verbatim |
| `contentChanged` | a test file's bytes changed and no structural signal fired | `changes.paths` non-empty with `structuralSignals` empty — **true by construction** for every non-test-file branch (`acceptanceTestChanges.ts:41-108` always adds a signal there) |
| `strength` | `"weakened" \| "unchanged" \| "changed-unjudged"` | one of the above |

- `"weakened"` — any structural signal. The record keeps today's `test-change-pending` gate.
- `"changed-unjudged"` — `contentChanged` and no structural signal. **This is the only new state**, and its text is the
  point of the whole spec: `test content changed; this scan cannot judge whether the change is looser`. ("content", not
  "assertions": a comment-only edit lands in the same state, and claiming otherwise would be a fresh overclaim.)
- `"unchanged"` — no change at all; today's `paths: []` path. (Named `unchanged`, not `unchanged-structurally`: the
  latter says "structurally unchanged", which would be true of a loosened assertion — the exact misreading this spec
  exists to stop.)

The field rename is deliberately not a rename of the existing array: `weakeningSignals` was read as a verdict, and the
ledger's evidence is that people read it that way. A field named `structuralSignals` plus a separate `strength` cannot be
mistaken for one.

**What this does not do:** it does not try to judge `.sort()` vs an equal comparison. No static scan can, and a heuristic
that guesses would make the next `none detected` worse, not better. The design buys honest reporting, and the floor comes
from §2.2.

### 2.2 #508: the re-run and the missing reason

Two narrow changes, both verified against HEAD (`37a4e210`):

1. **Do not re-run a red suite whose stored identities already match.** `groupAcceptance.ts:426` runs it again
   unconditionally on red. When `acceptance_failure_baselines` already holds identities for
   `{repo, base, command, setupDigest, reporter}` equal to the tip's, that second run answers a question already
   answered. Skip it. Keep the re-run where identities are `non-comparable` — there it is the only evidence.
2. **Give a non-suite command its reason.** `groupAcceptance.ts:483-484` applies `base-green` / `non-comparable` only
   when `command === suite`; extend it so a union command whose stored base was green gets `base-green` explicitly
   instead of relying on `:548`'s incidental empty-`baseKeys` → `new-failure`.

**Setup digest.** `baseCheck.ts:129` computes it from **one task's** setup; `groupAcceptance.ts:369` from the union of
all done tasks (`acceptanceCommands`, `:196`). They are equal only when no task declares setup. `setupDigestOf(contracts)`
unifies them — **and the base run's setup must move to the union in the same change**, because the base run actually runs
only the asking task's setup (`runBaseCheck:50`). Unifying the digest without unifying the execution would make the key
claim a run that never happened, which is the class of bug the key exists to prevent. `timeoutMs` follows the same union
(`Math.max`, `:198`).


### 2.3 What stays strict

- Base green, tip red → `failed`. Always. The criterion for this already exists in #508's own acceptance list and is the
  one thing this design must not soften.
- A red at the tip whose identities are **not** at the base → `new-failure`, unchanged.
- `test-change-pending` stays a hard gate: a changed test still needs a person's approval on the exact tip and digest.

## 3. Goals and non-goals

**Goals:** one honest word for "changed but unjudged"; the acceptance uses its base record; a red union check is compared
like any other; one setup digest.

**Non-goals:** judging test strength statically (§2.1 says why); making a flaky suite pass by retrying more; changing
what a person has to approve.

## 4. Where it lands

| File | Change |
|---|---|
| `src/control/acceptanceTestChanges.ts` | `structuralSignals` (the existing set, moved) + `contentChanged` + `strength` |
| `src/control/groupAcceptanceRecord.ts`, `src/control/webProtocol.ts` | the three fields; **`acceptanceTestChangesSchema` is `.strict()` and `weakeningSignals` is required** — adding fields without extending the schema blocks every group summary (`controlViews.ts:989`), and *removing* `weakeningSignals` breaks every stored record. Keep it optional alongside the new keys, or migrate bodies |
| `src/control/groupAcceptance.ts` | skip the second suite run when stored identities match; `base-green` reason for non-suite commands; `setupDigestOf`; **plus the two fail-closed literals at `:306` that construct `weakeningSignals: []`** |
| `src/control/deliveredAcceptance.ts` | `:110` constructs the same literal, and `classifyDeliveredAcceptance` calls the **same** `acceptanceResultOf` — every §2.2 change silently changes delivery verdicts too, and needs its own criterion |
| `src/control/baseCheck.ts` | use `setupDigestOf`, **and run the union setup** (see §2.2) |
| `web/src/controlTypes.ts` | hand-maintained mirror of both schemas (`:163`, `:815`, `:828`); no generator exists |
| `src/commands/domains/*` | the two `"none detected"` ternaries (`verbs.ts:399`, `:486`), each currently inside `result === "test-change-pending"` |
| `web/src/*` | the web **never renders** the signal list today; `GroupAcceptanceProblem.tsx` returns null unless `result === "failed"`. Showing the new state is new UI work, not a rename |

## 5. Criteria

1. **The `.sort()` case is reported.** A fixture whose only change is a loosened comparison prints
   `changed-unjudged`, not `none detected`. Mutation: drop `contentChanged` → the text reverts.
2. **A structural change still says `weakened`.** The existing three-signal criteria keep passing under the renamed
   field, and `strength` is `weakened`.
3. **A matching red suite is not re-run.** A suite red once at the tip whose stored identities match is not run a
   second time: assert `tipAttempts.length === 1`. Red today (`:426` always re-runs a red suite); mutation: drop the new
   skip → two attempts.
4. **A union command with a green stored base gets `base-green`.** Its comparison's `reason` is `base-green`, not
   `undefined` reached by accident. Mutation: restore the `command === suite` guard → `reason` undefined.
5. **Base green, tip red is still `failed`.** Mutation: drop the base-identity check → `passed-relative` (this criterion
   exists to catch exactly that).
6. **One setup digest.** A fixture with `setupCommands` on one of two tasks produces the same digest from both paths;
   mutation: revert either caller → they differ and the criterion names both values.
7. **No surface says "none detected", and the replacement is informative.** Both occurrences replaced; the criterion
   asserts the *positive* text (`test content changed; this scan cannot judge…`) as well as the absence, so deleting the
   ternaries cannot pass. There is no pre-existing `.sort()` fixture — criterion 1 creates it.

## 6. Honest boundaries

- §2.1 does not prevent a weakened test from being accepted; it prevents the record from *claiming* it was judged. The
  person approving `test-change-pending` is still the only defence, and this spec makes their approval better informed,
  not automatic.
- §2.2's "one red is enough" rests on identity parsing (#558). Where identities are `non-comparable`, the old
  twice-rule stays, so a suite that prints no TAP summary is no better off than today. That is the honest limit.
- The union path change can turn a previously `failed` group into `passed-relative`. That is the intent, and it is why
  criterion 5 exists.
- This spec does **not** depend on `2026-11-29-unverifiable-acceptance-baseline-design.md` landing first: §2.1 is a
  different module, and §2.2 reads `acceptance_failure_baselines` (identities), not `acceptance_suite_baselines` (counts).
  The one coupling is the suite-baseline fallback, which is the floor spec's. Both specs edit `acceptanceResultOf` and the
  enums in `groupAcceptanceRecord.ts`, so they will conflict textually — whichever lands second rebases.
- The `digest` in a test-change record is `sha256` of the **path set**, not the content (`acceptanceTestChanges.ts:110`),
  so two different edits to one file share a digest. The approval's content binding comes from `tip`, not from `digest`;
  this spec relies on that and does not change it.