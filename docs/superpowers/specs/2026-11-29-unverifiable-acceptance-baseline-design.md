# Specification: an unverifiable acceptance baseline is not a pass

> 2026-11-29 · Orca · status: **proposed** · tester #564 (and the ground #498/#508 stand on)
>
> This spec covers one decision: what an acceptance does when it has a full-suite run at the tip but no run at the base
> to compare it against. Today that is `passed`, and the same path lets an empty green run pass.

## 1. The problem, stated as the tester found it

Checked against HEAD (2026-11-29, commit `37a4e210`) before writing this: **two things the ledger implied are already
fixed**, and the spec below is about what is left.

Already true, so not this spec's subject:

- `shortfallOf` is computed **before** the branch and returns `"failed"` unconditionally
  (`src/control/groupAcceptance.ts:228-232`: `if (shortfall !== null) return "failed";`).
- `evidence.shortfall` is written whenever the suite ran (`:559-560`), not only when the base run was red.

Still true, and the hole:

`shortfallOf` (`:594-598`) returns `null` when either side named no count:

```ts
if (tests === null || baselineTests === null || baselineTests <= 0) return null;
```

A `null` shortfall is "no shortfall", so a tip with **no baseline count at all** reaches `acceptanceResultOf`'s
`"passed"`. Measured on a built `dist` by the tester:

| tip / base test counts | result today |
|---|---|
| 473 / 473 | passed |
| 1 / 473 | failed (the #387 guard) |
| 300 / 473 | passed (threshold is `tests * 2 < baseline`) |
| 1 / undefined (no baseline) | **passed** |
| 473 / undefined | **passed** |

The last two rows are the hole. They are not hypothetical: the baseline is missing on a first run, after
`acceptance_suite_baselines` is cleaned, when the base run's output named no count, or when the suite command changed.

**The adjacent half — no baseline *comparison* for a red command** — lives in a different table and is covered by
`2026-11-29-test-change-strength-design.md` §2.2. This spec does not repeat it.

This matters beyond the one group: **#498 and #508 both describe the system healing itself around a red.** A review-fix
that changes existing tests, or an acceptance that cannot tell a flake from a regression, both end in "make the suite
green". If an empty green run is also a pass, then "green" is not a signal at all, and the two issues above cannot be
fixed by widening the guard — the floor has to exist first.

## 2. Goals

1. **A missing baseline never silently becomes a pass.** It becomes either a comparison against a remembered count, or a
   named failure, or an explicit human waiver that stays visible.
2. **A new repository's first acceptance still works.** The fix must not require a baseline run before the first check
   (that doubles the cost of every first run and will be worked around).
3. **The threshold stays coarse.** #387 deliberately chose `tests * 2 < baseline` so a legitimate test removal does not
   fail a group. That property is kept.
4. **Nothing is inferred that Orca did not observe.** An output that names no test count still proves nothing; the spec
   must not turn "unreadable" into "zero".

## 3. Non-goals

- Changing how `shortfallOf` counts (2× stays the threshold).
- Deciding the #508 flaky question ("allow known flakes, fail on new ones"). That needs this floor first; it is its own
  spec.
- Persisting baselines for repositories Orca has never run.

## 4. The design: three layers, in order

### Layer 1 — a remembered count beats no count (no new table)

`acceptance_suite_baselines` is keyed exactly by `{repoId, base, command, setupDigest, reporter}`. Extend the read path
with one fallback query: **the most recent counted row for the same `{repoId, command, setupDigest, reporter}` at any
base**, with its `observed_at` and `base` carried into `evidence` so the reader knows it is remembered, not measured:

```
evidence.baselineCount = { state: "counted", tests, source: "remembered", base: "<sha>", observedAt }
```

This is what makes a new group on an existing repository work with no extra run: the repository's own previous acceptance
already ran the suite. It is a *floor*, not an equality test — a genuine count drop of less than half still passes, as
today.

Why not "run the base again": every first-run acceptance pays a second full suite, and on a large repository that is
minutes. Why not "trust the tip only": a suite that silently stops collecting files reports the same shape as one whose
tests legitimately shrank.

### Layer 2 — no remembered count: an absolute floor, named

When Layer 1 finds nothing, the suite is unverifiable by comparison. Rather than pass, the acceptance requires the tip
run to have **actually run something**:

- If the suite named a test count and it is **≥ 1** → not a shortfall, but `evidence.baselineCount = { state: "unavailable" }`
  and `identityComparisons[].reason = "baseline-unavailable"` (already a value; it becomes load-bearing).
- If the suite named a count of **0**, or named no count while being a recognised full-suite command → **failed**, with a
  named reason on the record: `suite-unverifiable`.

This is deliberately weak on purpose. A first run of 3 tests in a fresh repository is legitimate and must pass; a first
run that reports zero tests, or whose command never printed a summary Orca recognises, is the shape of "the suite did not
run", which is exactly what #562's empty-green path produces.

### Layer 3 — the human exit

A person who has looked at an `unverifiable` result can accept it, once, per group, with a recorded reason. New
`preexistingFailureAnswers`-style field on the group body:

```
acceptanceWaivers: { "suite-unverifiable": { by, at, reason } }
```

- Only a person token can write it (`settlingPersonFor`, the same rule as every other human decision).
- It clears the failure for that tip only: a new landing after a waiver is checked again, and the waiver does not carry
  over (it records the `tip` it was given for).
- `group show`, `group brief` and the review prompt print it: a waived acceptance must never look like a clean one.

**Why a waiver rather than a config knob:** a config would let "accept anything" become invisible policy. A per-group,
per-tip, named waiver shows up in every view the group has.

## 5. Where the change lands

| File | Change |
|---|---|
| `src/control/acceptanceSuiteBaseline.ts` | one more query: most recent counted row by repo/command/setup/reporter |
| `src/control/groupAcceptance.ts` | `loadSuiteBaseline` falls back to it; `acceptanceResultOf` returns `failed` for `suite-unverifiable`; the record carries which baseline was used |
| `src/control/groupAcceptanceRecord.ts` | `AcceptanceIdentityComparison.baselineSource` gains one member, `"remembered"` — note it is a different field from `SuiteCountBaseline.source` (`"base-suite" \| "failure-baseline"`), which this spec does **not** touch. The two are already confusable; the implementation must not merge them |
| `src/control/webProtocol.ts` | the waiver field on the group body; one error code (registered in `errors.ts`'s `durableCommandErrorStatuses` **and** `v1WebErrorCodes`; the summary schema is `.strict()`, so the new field must be added there too or every group summary blocks) |
| `src/commands/domains/*` | `group show` / `brief` lines; `orca group accept-unverifiable --reason` (person token) |

## 6. Criteria (each must be seen red before green)

1. **Remembered baseline** — a repository with one counted baseline at an older base and a fresh tip: result is `passed`
   or `failed` by the 2× rule against the remembered count, and `evidence.baselineCount.source === "remembered"` names
   the older base. Mutation: drop the fallback query → the group becomes `passed` with `source: "unavailable"`.
2. **Zero tests is a failure** — tip output names `# tests 0`, no remembered baseline: `failed`, reason
   `suite-unverifiable`. Mutation: treat 0 as "no count" → passes.
3. **No count is a failure only for a recognised full-suite command** — an ordinary check that prints no count stays as
   it is today (it has no count to lose); the *suite* command with no summary line fails. Mutation: apply the rule to
   every command → ordinary checks red.
4. **A first run of a small suite passes** — 3 tests, no remembered baseline, fresh repository: `passed`, with
   `baseline-unavailable` visible on the comparison.
5. **The waiver is person-only** — an agent token writing it is refused by name; a person's waiver clears that tip and
   no other; a new landing after it is checked again.
6. **Nothing is silent** — with a waiver, `group brief` contains a line naming the waiver, the person, and the tip.

## 7. Honest boundaries

- Layer 2's "0 tests or no summary" is a **heuristic**; a genuine suite of zero tests is indistinguishable from a broken
  one. The waiver is how a person settles that, not a rule Orca can decide.
- The remembered-count fallback compares against a **different commit**. A repository whose test count legitimately
  halves between two groups will fail the second one until a person waives it. That is the coarse threshold's known cost
  and is preferred over silence.
- This spec does **not** make #508's flaky question go away; it only removes the "empty green" escape that would let a
  flaky-suite fix regress into "make it green".
- The `acceptance_suite_baselines` table still has no retention policy (#560/#591); the remembered-count query reads it,
  so deleting rows changes behaviour. That coupling is named here and belongs to the retention spec.

## 8. Alternatives considered and dropped

- **Run the base suite on every acceptance** — correct but doubles cost on every first run and on every acceptance where
  the base run is not cached. Rejected: cost, and the cache already exists for exactly this.
- **Treat a missing baseline as `passed-relative`** — the tester's table shows that is what happens today, under another
  name; the review then says "passed" with a footnote nobody acts on.
- **Fail every acceptance without a baseline** — correct in theory, and it will be worked around within a week by people
  whose first run is a five-test repository.