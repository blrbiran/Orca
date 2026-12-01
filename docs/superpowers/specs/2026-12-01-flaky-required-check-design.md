# A group can record that a check is known-flaky (#539, #508, #543, #564)

Status: design, rewritten after an independent review (2026-12-01) found the first draft's mechanism wrong.
Scope: #539 (a flaky-baseline task judged dead), #508/#543 (acceptance cannot express "no new failures"), #564
(count shortfall on unverifiable evidence).
Baseline: Orca `main` after `fix(test): a pin-only package.json…`; ccloop `main` at `e514dcb` (`#519/#520/#553` in the pin).

This revision was checked against HEAD after the review: `AcceptanceIdentityComparison.reason` is
`"new-failure" | "non-comparable" | "baseline-unavailable" | "base-green"` (`groupAcceptanceRecord.ts:39`), the five
re-run sites are as the review named them, and Orca's contract mirror is `.strict()` at `planFile.ts:241-245`.

## What the first draft got wrong (kept so it is not re-proposed)

The first version put a per-command tolerance (`flakyChecks: [{command, observes: "count", tolerance: 1}]`) into
ccloop's contract. The review measured four things that make it unworkable:

1. **Orca re-runs the same checks itself and requires exit 0**, at five sites: post-merge (`driverLanding.ts:554`),
   accept-attempt (`acceptAttemptDriver.ts:237`), base check (`baseCheck.ts`), group acceptance
   (`groupAcceptance.ts:194`) and integration (`integrationCheck.ts:56`). A command ccloop tolerates is hard-failed one
   step later, so a contract-only tolerance moves the death, not removes it.
2. **Orca duplicates ccloop's contract with a strict schema** (`scheduler/planFile.ts:241-245`, `.strict()`), re-parsed
   and byte-compared (`executionSnapshot.ts:230`). A new contract key needs Orca's schema changed in lockstep; "Orca
   unchanged" was false.
3. **ccloop's own strict readers reject an extra key in `verify.json`** (`verifySavedResult.ts:150,175`, via
   `codex/protocol.ts:35` `.strict()`), so `flakyObservations` there would break saved-result recovery.
4. **The observation did not measure the case it was written for.** `# tests N` is the number of top-level tests; in
   #539's own site the `472`/`473` are inner assertion values printed in the error, so a count tolerance never sees
   them. And #539's 2026-11-30 re-review records the now-dominant form: a `start:left`/`start:right` **ordering** flake
   with the *same* count. A count difference captures neither.
5. `passed-relative` was described backwards, and the design named a test file that does not exist.

## The shape the evidence supports

The thing a person actually knows is: *this check is flaky, and here is the evidence that the flakiness is known rather
than new.* That is a **statement about a group**, not a property of a command's exit code, and Orca already has one
place that is exactly this — `preexistingFailures` (#341): a check red at the base becomes one row a person answers
(`allow-fix` / `relative` / `edit-requirement`). #539 is that mechanism seen from the other end.

So the design is **not** a tolerance the verifier applies. It is:

### 1. A group records a known-flaky check once, with evidence (Orca)

`orca group known-flaky <group> --command <c> --reason <text> --evidence <path> [--as-person]` records, on the group
body, `knownFlaky: [{ command, reason, evidence, recordedBy, at }]`. Requirements:

- person-only (`--as-person`); a check the agent declares flaky about itself is exactly #539's failure mode.
- `--command` must be one of the group's confirmed `requiredChecks` (or a suite command acceptance will run); anything
  else is refused by name — a declaration that names nothing is silently meaningless, which is worse than a refusal.
- `--evidence` names a file in the repository (a prior red/green log, the issue number) and is stored, not judged.
  #539's criterion 4 — "a genuinely new failure is still refused" — is what the **person** asserts by recording this,
  not something a count comparison can infer.

### 2. Every place that judges the check reads the declaration (Orca), and says which rule it applied

Five sites run checks; all of them consult `knownFlaky` for the group and, for a declared command whose run is red,
record `outcome: "flaky-known"` with the recorded reason instead of `failure`:

| site | today | with a declaration |
|---|---|---|
| task `requiredChecks` settle (`executionDriver.ts:1351`) | `blockRun` with `terminal:failed` | still blocks the **run** (ccloop ran it and said red; Orca does not override the verdict — see below) but the block carries `flakyKnown:<reason>` and `safeToRetry` stays as ccloop set it |
| group acceptance (`groupAcceptance.ts`) | red union command ⇒ `new-failure` ⇒ `failed` | a declared command is excluded from the `new-failure` set and recorded as `flaky-known` (a new value on `AcceptanceIdentityComparison.reason`, `groupAcceptanceRecord.ts:39`); the group may then reach `passed-relative` |
| post-merge / accept-attempt / integration | red ⇒ refusal | red command declared known-flaky ⇒ recorded `flaky-known`, the step continues |

This is where the difference from the first draft lives: **the declaration changes how Orca reads a red result, at
every site that reads one**, instead of trying to make one site stop producing red.

### 3. ccloop needs no change

The loop's verifier keeps its one passing shape (exit 0). A task whose product *is* a flaky-baseline recorder can be
written to exit 0 and report the counts (the run's evidence is the recorded pair, not the exit code); if it cannot, the
person declares the check and Orca's judgement — not ccloop's — carries it. This keeps `verify.json` and the contract
byte-stable, so the strict readers on both sides and the `planFile` mirror need nothing.

**Honest cost**: the *run* for such a task still ends `required-check-failed` (ccloop said so), so the budget for one
attempt is spent. #539's "no attempt 2" is achieved — the retry is what the declaration stops — but "attempt 1 passes"
is not, and the design says so rather than implying otherwise. A future ccloop change could let a declared check pass
the run; that is a separate contract design with the five-site problem already measured.

## Why not the tolerance, restated

A tolerance is a rule about *how much red is acceptable*, and it has to be re-implemented at six places (ccloop plus
Orca's five), each able to disagree. A declaration is one record read by all of them, and it is auditable: the person,
the reason and the evidence are on the group, visible in `group brief` and the review.

## Alternatives considered

1. **`allowedOutcomes` per test name** (#539's criterion 1). It requires the verifier to understand each runner's
   per-test structure; ccloop parses none today and Orca's identity parser is node:test-TAP only (#558). Larger, and it
   still leaves the other four Orca sites. Rejected for now; the declaration covers the same cases and can be refined
   into this later without changing the record.
2. **Let acceptance compare counts against a stored baseline** (the #564 direction). That answers "did we run fewer
   tests", which is a different question from "is this red one of the known ones", and #564 already has its own
   baseline table. Rejected as a substitute; the two coexist.
3. **Fix the task so its test always exits 0.** Often possible, and the design should say so first — but #539's own
   site shows a suite whose flake is in the runner's ordering, which the task cannot make green.

## Acceptance

1. `known-flaky` is person-only: without `--as-person` it is refused (`control-person-token-required`).
2. A command not among the group's confirmed required checks is refused by name.
3. Group acceptance: a red union command recorded as known-flaky produces `comparison.reason: "flaky-known"` (the new
   value on the existing enum), the group reaches `passed-relative` when every red command is declared or otherwise
   comparable, and a red command that is **not** declared is still `new-failure` / `failed`. The panel's strict schema
   for the record learns the new value in the same change.
4. The task run's block for a declared command carries `flakyKnown` and does not itself trigger an automatic retry.
5. Post-merge, accept-attempt and integration record `flaky-known` for a declared red command and continue.
6. `group brief` lists the group's known-flaky checks with their reason, so a person reading the group sees the
   declaration that shaped its acceptance.
7. A group with no declaration is byte-identical in every view and every refusal (goldens).
8. Mutation per site: removing the declaration check at each of the five sites reds that site's criterion; the
   "undeclared red is still a failure" criterion reds if the check is made unconditional.

## Rollout

Orca only. No ccloop change, no repin, no contract or `verify.json` shape change. #539, #508 and #543 close as one
mechanism; #564 keeps its own baseline table.