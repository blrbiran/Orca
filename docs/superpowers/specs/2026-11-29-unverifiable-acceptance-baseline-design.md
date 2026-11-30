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

## Correction 1 — framework-aware evidence, compatibility, and retention

> 2026-11-30 · author: Claude, worktree `agent-ac5dbc6072665e6fc` · based on commit `53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · proposed; independent review pending. This correction supersedes the conflicting decisions and criteria in §§2, 4–8 above; the original text is retained as history. It is a design, not an implemented or approved behavior.

### 1.1 What the current code actually knows

When a configured suite ran and a base is available, `runAcceptance` calls `loadSuiteBaseline` even after a green tip. An exact-key miss normally runs the suite at that base; a completed no-count observation is cached, while setup failure, timeout, abort, and other incomplete base runs do not create an observation. An exact-key suite row wins over the legacy failure-identity fallback; the latter supplies a count only if all its exact-key rows agree. The current count parser recognizes only node:test TAP `# tests N`; command recognition includes other runners and says nothing about count-parser support. Output is bounded to a tail, so even a supported reporter's summary may be absent. `identityComparisons` exists only for red commands and cannot carry a green suite's warning.

The current `waive-acceptance` is person-only, records a note and is scoped to the recorded tip or delivered acceptance. It refuses a measured `evidence.shortfall`; `test-change-pending` has a separate person disposition. Preserve both protections. In particular, §7's claim that a person can waive a measured shortfall is wrong. Delivered acceptance has its own checks and restricted waiver carry-over; it cannot blindly inherit a tip decision.

### 1.2 Decision and result matrix

Keep the existing command-exit and failure-identity decisions independent of the count verdict. A red check, setup failure or measured shortfall must not be made green by an unavailable count. Introduce an explicit, persisted **count assessment** on each new suite acceptance, including green suites, alongside the existing acceptance result. `passed` in the existing machine result means the existing command gate is satisfied; every human surface must qualify it when the count assessment is not comparative. No surface or review prompt may call such a result a verified full-suite pass. A count is only a coarse collection signal, never proof of coverage or test quality.

| Observation | Count assessment and gate effect |
|---|---|
| A trustworthy supported tip count and an exact-base count > 0 | Compare each observed tip invocation with that base using `tip * 2 < base`; an observed shortfall fails and remains non-waivable. A non-shortfall is `compared`, subject to the other gates. Equality at half is allowed. |
| A trustworthy tip count of zero, with no positive exact-base count | `zero`, fail with a named count reason. A person may use the existing failure waiver after inspection, unless another non-waivable shortfall is also present. A zero base alone is not evidence that the tip ran zero tests. |
| Positive trustworthy tip count but no usable positive base count | `baseline-unavailable`: retain the existing exit-based result with a prominent warning that no relative floor was verified. This includes a completed zero base. Do not infer a first-run floor comparison or attach a reason to a nonexistent identity row. |
| Reporter is not supported, cannot be identified reliably, or supported output is absent, truncated, ambiguous or malformed | `unsupported` or `unreadable` as appropriate, never zero and never a test failure solely for the missing count. Preserve the exit-based gate with a prominent unverified warning. For multiple attempts, retain a status per attempt; a known zero or shortfall still fails, while any unknown attempt prevents a claim that all invocations were compared. |
| Base setup, spawn, timeout, cancellation, scratch-worktree, or database failure | `baseline-infrastructure-unavailable`, distinct from a completed unreadable base. Do not write an unavailable cache row for infrastructure failure. Preserve the existing exit-based gate, name the cause safely, and offer a recheck; cancellation or a changed tip must not publish a stale result. A tip infrastructure failure remains a failure under the existing command rules. |
| Suite unset or not executed because an earlier gate stopped it | `not-run` with the existing reason, never unsupported or zero. Preserve existing unset / not-needed rules. |

For a supported reporter, only an unambiguous complete summary from that invocation is a trustworthy count. If the runner cannot reliably establish reporter identity, output completeness and summary boundaries, it must use `unreadable` or `unsupported`, not guess from a command name or an incidental `# tests` line. The existing 2 KB tail and nested/multiple TAP summaries are insufficient to establish that guarantee in general; bounded, invocation-specific collection with explicit truncation and conflict detection is required before applying the new zero rule. Until then retain the existing #387 comparison behavior and do not claim its parser is a new reliable oracle. Exact exit strings and parser version belong in evidence; a count and an infrastructure outcome are separate dimensions.

### 1.3 Scope and progressive support

First ship the evidence and warnings using existing exit behavior; then enable the zero rule only for an explicitly selected, versioned node:test TAP adapter after the completeness contract above is implemented and tested. Add vitest, pytest, Go and cargo independently, only after a versioned adapter has fixtures from the actual supported output mode, handles zero, missing/truncated and conflicting summaries, distinguishes skipped from executed tests, and establishes comparable counting semantics on both sides. Do not silently change the user's command or reporter: wrappers, scripts, multi-run commands, localization, colors, parallel output and runner upgrades can make detection ambiguous. An unsupported runner remains usable with a visible warning; adapter availability is not an assertion of failure-identity support. No generic parser can safely prove arbitrary shell commands ran a full suite.

The alternatives are (a) fail on every missing summary, which falsely blocks supported commands for unsupported frameworks and truncated output; (b) treat every green exit as verified, which hides the original gap; and (c) the chosen compatibility path: keep the exit gate and explicitly disclose the missing count evidence, while enforcing zero and shortfall only on trustworthy observations. This deliberately leaves an unsupported empty-green command able to satisfy the legacy gate; the warning is not a proof or a waiver. Stronger blocking for unsupported suites would require a separate, explicit product decision and migration plan.

### 1.4 Baselines, retention and consistency

Do **not** implement §4's cross-base most-recent fallback in this correction. An unrelated or newer commit, a partial run, changed environment or nondeterministic counts can make it both misleading and inconsistent after garbage collection. Use only `{repoId, base, command, setupDigest, reporter/version}` exact matches; never reuse a count as failure-identity evidence. Record the exact base, count, source and observation time in the acceptance itself, not merely a mutable table reference. A new parser version must use a separate key/namespace and cannot reinterpret historical unavailable rows as a supported count.

`acceptance_suite_baselines` and `acceptance_failure_baselines` are global artifact holders, not proof that the rows are permanently retained. Coordinate any future #560/#591 row reclamation with this design: never mutate a completed acceptance or its recorded evidence on GC; a later recheck after eviction is a new observation and may run the exact base again. If it cannot, record the appropriate unavailable state, not an invented zero or a remembered count. GC and in-flight writes must serialize or use a generation/tombstone protocol so a deleted row cannot be resurrected unnoticed; exact-key insert/conflict handling must be atomic across processes, with conflicting completed observations surfaced rather than overwritten. An acceptance must use a single consistent snapshot of its baseline count and corresponding identity evidence; GC must not leave a partially deleted identity set looking complete. A concrete retention policy, its bounds and cross-process synchronization are prerequisites for implementing row reclamation, not a policy silently supplied by this spec. Without retained observations, deterministic results across rechecks cannot be guaranteed.

### 1.5 Records, surfaces and human exit

Add an optional, versioned count-assessment object to both group and delivered acceptance records, with per-invocation status/count, reporter/version and base evidence; define its discriminated variants and validation constraints together with the implementation. Update every strict schema and projection that carries either record, including the duplicated acceptance/full-suite/evidence schemas in `webProtocol.ts`, activity and command responses, CLI/brief, Board/Problems, review prompt, and delivered acceptance. Round-trip old and new records through all readers. Missing assessment on an old record means `legacy-unassessed`, never `compared`; do not backfill, rewrite completed records, or automatically reopen done groups. New readers must show this limitation where they show the old result. New writers and readers must deploy together; older strict readers may reject new fields, so mixed-version compatibility must be tested or explicitly prevented before rollout.

Keep `waive-acceptance` for an actual failed zero-count result, recording person, note, time, tip and the underlying count evidence. Require a meaningful nonempty reason for this new use without silently changing the contract for existing waivers. Recheck must rerun the relevant tip and exact base as necessary; today it only accepts a failed record, so an unverified but exit-green record needs an explicit recheck path or clear instructions to change the suite and trigger a new acceptance. A human may fix the reporter/command or inspect results externally; that inspection does not turn an unverified assessment into `compared`. A waiver cannot erase a red check, non-waivable shortfall or pending test-change decision; simultaneous failures stay visible and each applicable gate must be resolved. On delivery, repeat the assessment on the delivered tree where existing D3 requires it; a tip waiver carries only under the existing same-failure rules, and cannot cover a new count failure or shortfall.

### 1.6 Implementation acceptance criteria

The eventual patch must provide executable, independently falsifiable tests, including mutation checks in a local clone per project rules:

1. Realistic vitest, pytest, Go and cargo green fixtures without a supported adapter remain exit-compatible and visibly unverified on group show, brief, review and Board; a red unrelated check still fails. Removing the warning must fail a test.
2. A complete supported zero tip fails with a named reason; an unreadable, unsupported, truncated or conflicting summary does not become zero. Positive tip with positive exact base applies the existing half threshold, including zero and exactly-half boundaries; an unknown retry prevents a fully compared claim. Mutations that turn unknown into zero, suppress observed zero, or bypass shortfall must each be caught.
3. A base infrastructure failure creates no cached unavailable row and is reported separately; a later recheck can collect a real exact-base observation. A completed unreadable base remains distinct; no identity comparison is fabricated for green commands.
4. Person-only waiver, meaningful reason, tip change, pending test-change and delivered-tree behavior are exercised; measured shortfall cannot be waived, including when another failure coexists. Mutating either guard must fail a test.
5. Legacy and new group/delivered records round-trip through strict schemas and every named projection; old absence reads as legacy-unassessed and does not reopen a done group. New-version rollout does not silently break old strict readers.
6. Exact-key, parser-version and legacy-fallback behavior, conflicting writes, in-flight/GC races and post-eviction recheck are tested; already saved evidence remains stable after row removal. No cross-base count or partial identity set becomes authoritative.

This does not settle how to obtain complete output for every reporter, how to compare skipped and parameterized tests across frameworks, or how to make untrusted commands prove they executed honestly. Those are explicit adapter and trust boundaries, not guarantees of this design.

## Review 1 — execution-path corrections and decisions

> 2026-11-30 · author: Claude, worktree `agent-ac5dbc6072665e6fc` · based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · independent review findings supplied by the coordinating session, checked against source by this author. These decisions supersede conflicting statements in Correction 1; independent final review remains pending.

1. **Zero and other failures.** `applyWaiveAcceptance` changes the entire failed record to `waived`, not an individual cause. For a record containing a new zero-count failure, allow that operation only when zero is the sole unresolved failure after evaluating every setup, check, suite attempt, identity comparison and test-change gate; otherwise reject with the remaining causes and their existing resolution paths. A pending test-change disposition must be resolved separately before reconsidering zero. Preserve the existing person-only waiver for ordinary red-command failures when no zero failure is present, and preserve the absolute existing shortfall prohibition. Store a structured zero reason on the failed record and retain it in the waiver and activity; do not infer it from the last command or free text. A structured failure set must be complete before allowing the zero waiver; an unknown failure set fails closed for this new operation.

2. **Delivery is a separate decision.** `classifyDeliveredAcceptance` currently selects a failing command and may carry a tip waiver when that command matches; this cannot establish that a newly observed zero was accepted. A zero waiver covers only the exact tree and acceptance record inspected. If D3 runs on a different delivered tree, never carry a zero waiver to it, nor carry an ordinary tip waiver over a new zero or any other new unresolved count failure. A delivered zero needs its own person decision on the current `(tip, delivered commit, tree, command, assessment)`; keep existing ordinary waiver carry-over only where its original conditions still hold and no new count blocker exists. Same-tree `not-needed` may refer to the tip assessment rather than invent a second run. `deliveredAcceptanceProblem`, Problems/Board, brief and group show must explicitly name the delivered count reason and suite command, even for a green exit; the current last-command fallback may name `baseline:` instead. Tests must cover ordinary red tip waiver followed by delivered zero for the same suite, zero tip waiver followed by zero on a different tree, and a genuinely unchanged same-tree delivery.

3. **Explicit non-destructive recheck and refresh.** `acceptGroup` skips a same-tip record with unchanged test-change digest, even after suite settings change; `applyRecheckAcceptance` removes only a failed record and `readSuiteCountBaseline` reuses an exact-key unavailable row. Changing a command alone is therefore not a reliable retry. Provide an explicit recheck request for a selected current group acceptance or D3 target, including exit-green/unverified records, which captures the current tip or `(tip, commit)`, suite command, setup digest and settings revision. Run it as a separate candidate while retaining the previous acceptance and activity; atomically publish only if target and captured inputs still match, otherwise mark the attempt stale and preserve the old record. For an open group, show recheck pending and block new delivery/done while pending, then apply the new result; a failed recheck is visible and blocks. For a historically `done` or archived group, require an explicit human request and run a **diagnostic-only** recheck: append an attributed result without changing historical status, acceptance, delivered record or already-unblocked dependents; changing those consequences requires a separate product decision. No checkout or target rewind is implied.

   A requested refresh must bypass both exact suite-count cache and the legacy identity-count fallback for this observation. Do not delete or overwrite their immutable rows: run the base afresh, record its completed observation directly in the candidate evidence, and preserve the old row. If refresh cannot finish, report its infrastructure status and retain the old acceptance until the candidate can be published as an explicitly unverified outcome. A completed new observation conflicting with an old exact-key row is retained as an attributed fresh observation, surfaced as a conflict, and is not silently installed as the new reusable cache. This design deliberately does not specify automatic invalidation or ongoing cache replacement; those require a separate versioned cache/retention decision. Explicit tests must demonstrate a same-tip configuration change, an unavailable cache hit bypassed on refresh, stale-target rejection, old record preservation on interruption, open-group blocking, historical done/archived diagnostics, and a D3-specific request.

4. **Attempt provenance and count semantics.** `runCheckRecorded` decomposes recognized `X || X` retries, but `groupAcceptance.ts` currently assigns the combined `answer.tail` to each attempt and falls back to parsing it if that attempt's count is null. Thus a count from one branch can be attributed to another. `loadSuiteBaseline` checks the final `answer.exit`; a timed-out first branch followed by green can look completed and be cached. Require each branch and confirmation run, on both tip and base, to carry its own bounded output, completeness/truncation indicator, reporter identity, count and terminal cause. Never fall back to the combined tail. A baseline is cacheable only if every executed branch completed normally and its required evidence is complete; a timeout, abort, signal, spawn or capture failure in any branch makes the observation infrastructure-unavailable even if a later branch exits zero. Preserve each exit and cause independently. Define adapter counts as **executed test cases**, excluding skipped, todo and collection-only entries; record runner-provided total, skipped and executed separately when available. If executed cannot be established unambiguously, the adapter must report unreadable rather than treat collected or skipped as executed. Comparisons require the same adapter version and count unit. Test first-branch missing summary/second-branch count, the reverse, timeout then green at base, normal red then green, signals, all-skipped and multiple summaries; each branch must be independently observable and mutation-sensitive.

5. **Unavailable is not a single diagnosis.** Current `acceptGroup` throws `acceptance-base-unavailable` when no group base exists, and `loadSuiteBaseline` treats any numeric exit as completed, including a shell's command-not-found exit. A new design must distinguish: missing base; setup or scratch failure; runner never started or not identifiable; normal runner completion with a nonzero test result; signal/timeout/cancel; output capture/parse failure; and database read/write failure. Exit code alone cannot establish that the runner started. Where the shell prevents that distinction, record `runner-start-unknown`, not a fabricated infrastructure cause or a completed test run. A normally completed red base may contribute a trustworthy count, but never silently proves failure identities match. A database failure must remain visible and must not be described as a completed unavailable observation; if acceptance evidence itself cannot be durably saved, surface a persistence error and do not report a newly completed acceptance. Missing base is a named unverified state and offers the explicit recheck/diagnostic path; it is not zero or unsupported.

   SQLite's existing suite-count and failure-identity tables both have `CHECK(reporter IN ('node-test-tap-v1'))`; the identity protocol and TypeScript types also hard-code that literal. Runner identity, count-adapter identity/version and failure-identity reporter/version are separate fields and capabilities. Supporting another count adapter requires an explicit transactional schema migration or a separate versioned count table, updated holder-table classification and strict readers; it must not expand or pretend to support the failure-identity schema. Existing rows remain legacy observations under their original semantics. Define migration, rollback and mixed-version behavior before enabling another adapter.

6. **Independent evidence, not a fictional joint observation.** A suite-count row and `acceptance_failure_baselines`' per-identity union can originate from different runs, times and sources; an atomic read does not make them one observation. Record count provenance and identity provenance independently, including exact key, observation time/source and any available run identifiers; state explicitly when no common run can be established. A coherent database snapshot prevents a concurrent GC from presenting a partially reclaimed identity set as complete, but does not establish common provenance. Existing per-identity rows lack an observation-completeness manifest: until one is available, GC must retain the entire exact-key identity set as a unit or mark it unavailable, never infer completeness from remaining rows. A new manifest or generation needed for actual reclamation is a prerequisite of that separate work.

7. **Compatibility and evidence surfaces.** Before a new writer emits fields or result semantics, inventory and update strict persisted-record readers and mixed-version worker, panel/API and web clients; prevent incompatible versions from writing or consuming new records via an explicit capability/version gate, with upgrade, restart and rollback behavior tested. A staged reader-first deployment is an alternative only if old workers are prevented from writing incompatible records and all active readers are known compatible. Cover group and delivered results in Results, Problems, Board, CLI show/brief, review prompts, API projections, activity and historical views. In particular inspect `requirementReview.ts`'s `relativePasses` and other programmatic consumers: an exit-green unverified count must not be represented as a verified full-suite or relative-evidence claim; preserve the distinction between acceptance-result compatibility and review evidence, with regression tests for each consumer. Tests must include an old worker against new records and old web/panel against new payloads, not merely same-version round trips.

**Release boundary.** Phase 1 adds honest warnings and keeps legacy exit-based behavior. It does **not** block an unsupported or otherwise unverified empty-green suite and must not be reported as fully fixing #564. Phase 2 can block trustworthy zero for a specifically supported adapter once per-attempt completeness, refresh, failure isolation and delivery rules above are implemented and verified. Even then arbitrary commands and unsupported frameworks retain the stated gap; adapter-specific execution counts do not prove test quality or coverage.

## Review 2 — phase boundaries and unresolved blockers

> 2026-11-30 · author: Claude, worktree `agent-ac5dbc6072665e6fc` · based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574` · coordinating session's independent re-review; proposed decisions, not implemented. This section supersedes conflicting language in Corrections 1 and Review 1.

**Phase 1 is warning-only.** Preserve the existing command-exit, failure-identity and #387 count-shortfall gates and their current behavior. In particular, a missing group base SHA remains fail-closed: `acceptGroup` / D3 raise `acceptance-base-unavailable`, and an unverified warning must never create or satisfy an acceptance in its place. Review 1 item 5's proposed missing-base recheck path is deferred; it does not relax this gate. Existing normal failure and waiver behavior is unchanged in this phase. Phase 1 does not include the new zero gate, adapter migration, refresh machinery, or changes to delivery scheduling. Its warnings qualify what the existing result proves; they do not turn an existing failure into a pass.

For review evidence, exercise **a red suite classified `passed-relative` with no trustworthy count**, not only a green suite: `relativePasses` and the review prompt must preserve the existing failure-identity classification while clearly stating that suite count/completeness was unverified. Assert separately that the presentation does not claim a verified full-suite count. Phase 1 retains the current gate's legacy parser behavior; it does not certify that parser as complete or redefine its counts.

**Phase 2 is blocked until all of the following are designed, implemented and independently verified.** These are outstanding requirements, not guarantees provided by Phase 1:

1. A previously observed trustworthy zero or measured shortfall cannot be downgraded by a later `unknown`, an unreadable refresh, or removal of the suite by an agent under the same effective configuration. Define durable evidence identity, configuration-change authority, and explicit human resolution for a real configuration change; an unknown result does not clear known blocking evidence. Tests must include same-tip recheck, suite removal by an agent, failed/unknown refresh, and legitimate person-authorized configuration changes. Preserve the existing non-waivable #387 shortfall rule.
2. A zero waiver and publication of a recheck candidate must bind to the **specific assessment actually reviewed**: immutable assessment ID covering target tree, command, configuration, attempts and count evidence, checked atomically at the decision or publication point. Authority revision alone is insufficient. A changed or replaced assessment rejects the stale decision; tests race the review against replacement and verify neither record nor waiver silently applies to different evidence.
3. Define and enforce a linearization point shared by recheck-pending admission and task-trigger delivery's final write. An in-flight delivery cannot commit after a blocking recheck became pending on the same target without revalidating it; conversely, a recheck that loses the race must observe the delivered target and handle D3 explicitly. Test both orderings at the write boundary, including restart and stale-target handling. Review 1's pending rule is a requirement, not an existing lock.
4. If multiple trustworthy base attempts disagree, mark the base count ambiguous and do not choose the minimum, last, or a favorable count as authoritative. Preserve each attempt and its provenance; make the comparison unavailable with an explicit reason. Specify and test how retries with incomplete or infrastructure-failed attempts interact with this rule.
5. The new adapter's executed-case count and the existing #387 `# tests` total may have different skipped/todo semantics. Give each a distinct versioned count unit; never compare or combine them across units, never silently reinterpret legacy stored rows, and preserve the existing #387 guard until an explicit migration and replacement rule is approved. Cover all-skipped, mixed skipped and executed, old cached rows, and differing base/tip adapter versions.

The archived-group diagnostic in Review 1 requires a separate explicit entry point because normal acceptance and delivery passes skip archived groups. Its authorization, execution and storage design remain open and may be delivered later; Phase 1 does not depend on it. Any future historical diagnostic must remain non-destructive as specified in Review 1.