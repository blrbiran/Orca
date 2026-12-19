# The panel removes artifact rows whose bytes are gone (#724)

Status: draft rev1, 2026-12-19 (Orca session `ce93dd9a`, base: the handoff commit `docs(handoff): record the 2026-12-19
afternoon round -- needs-you reason from the server, run memory state, ccmem audit retired from code, constraint drift
repaired at start`). Human ruling 2026-12-19: "the person should not have to run the artifact gc for rows whose bytes are
gone" (agent recommendation accepted); see §6 for the part of that recommendation this spec does **not** carry.

## 1. Problem

`doctor` warns about every `artifacts` row whose `<stateDir>/artifacts/<id>/data` no longer exists (the tester's machine:
1,482 rows). Since #724 the artifact planner puts such rows in its plan whoever names them (`artifactReclaim.ts`
"Tester #724: a row whose bytes are already gone protects nothing"), but only `orca gc --include-artifacts --apply`, run by
a person, deletes them. The handoff has carried "the person runs it" for four rounds. The rows hold nothing a reader can
use: every view already resolves an absent row and absent bytes the same way (`archive.ts` `evidenceRowState`, #723).

## 2. Design

If the store had been designed with this in mind, a row would never outlive its bytes: the index and the bytes would be
repaired together. Orca already writes bytes before the row (`publishOnce` renames `data` into `artifacts/<id>` before
`registerRow`), and reclamation removes the directory before the row; a row without bytes is therefore never a transient
state of a correct writer. It arises only from a crash between reclamation's two steps, or from bytes removed outside
Orca. Both are repairs, not retention decisions, so no setting and no person is involved.

- D1 **One predicate.** `artifactRowsWithoutBytes(stateDir, rows)` returns the rows whose `dataBytes(...)` is
  `{ missing: true, unsafe: null }` (the planner's existing `dataBytes`, reused, not copied). The planner's `dataMissing`
  branch calls the same function's per-row test, so the gc plan and the repair agree by construction.
- D2 **The step.** `artifactRowRepairStep(store, now, transact, pinned)` in `artifactReclaim.ts`:
  - runs at most once a day, recorded in `meta` under `artifactRowRepair` (`{ at, removed, failure? }`); the first round
    after a panel start runs it if the last run is a day old or absent;
  - refuses to act when `<stateDir>/artifacts` is not an existing directory (an unmounted or relocated state dir would make
    every row look bytes-less) and records `failure: "artifacts-root-missing"`;
  - lists `SELECT id, hash FROM artifacts`, skips every id this process has published (`publishedArtifactIds()`, the same
    pin reclamation honours), keeps the rows whose bytes are missing, and deletes them in one transaction with
    `DELETE FROM artifacts WHERE id=? AND hash=?` (a row re-registered with other content is not touched);
  - re-checks each row's bytes inside the transaction before its delete (the stat and the delete happen under the same
    write, so a publish cannot interleave between them in this process);
  - never throws into the driver round; a failure is recorded in its `meta` row and one stderr line, like `recordPruneStep`.
- D3 **Where it runs.** `executionDriver.ts` calls it next to `recordPruneStep`, unconditionally (not behind a setting).
  It goes through the driver's admitted write (`write(deps, fn)`), so it is serialized with every other store write and
  refused while the panel drains.
- D4 **Retention statement.** `ARTIFACT_HOLDER_TABLES.artifacts.retention` stays `owner-deletes` for rows with bytes; its
  comment gains "a row whose bytes are gone is removed by the panel's daily repair (#724)". `status --disk` shows the last
  repair (`artifact rows repaired: N at <time>` or its failure) where it shows the record-prune pass.
- D5 **doctor.** The missing-data warning stays (it is how a person learns bytes were lost) and its hint says the panel
  removes these rows within a day; `orca gc --include-artifacts --apply` remains the immediate path.

## 3. Invariants

- I1. The step deletes only rows whose bytes are absent at the moment of deletion, and never a directory or a file.
- I2. With `<stateDir>/artifacts` absent the step deletes nothing.
- I3. An id published by this panel process since it started is never deleted by the step.
- I4. The step runs at most once per day per store and never fails a driver round.
- I5. The gc planner's `dataMissing` decision and the step use the same per-row test.

## 4. Failing observations (before)

- F1. A store with a row whose `data` is gone keeps the row (and the doctor warning) forever unless a person runs
  `orca gc --include-artifacts --apply`.

## 5. Tests (each names the mutation it catches)

- T1 a row without bytes and a row with bytes: one step removes only the first; the second's directory and row stay.
  Mutation: delete without the bytes test.
- T2 `artifacts/` root absent: nothing deleted, `failure: "artifacts-root-missing"` recorded. Mutation: drop the root check.
- T3 a pinned id without bytes is kept. Mutation: ignore `publishedArtifactIds()`.
- T4 a second step within a day does nothing; one a day later runs. Mutation: drop the day gate.
- T5 the driver round calls the step with the setting `recordPrune` off. Mutation: gate it behind `deps.recordPrune`.
- T6 the gc planner and the step agree on a mixed fixture (same ids). Mutation: the step uses its own missing test.

## 6. Out of scope, and a correction to the recommendation it came from

The agent first recommended "an automatic artifact gc for everything unreachable". Reading the planner showed that model
was wrong: the planner never deletes an unreferenced artifact ("kept as unreferenced, never deleted on a guess"); what it
deletes with bytes is the evidence of **archived groups older than a cutoff** — a retention decision about history the
person can still open, not garbage. Making that automatic is a product decision for the person, not part of this repair.
This spec therefore automates only the zero-byte rows; retention of archived groups' evidence stays the person's
`orca gc --include-artifacts --apply`, and the question is put to the person in the session's summary.

## 7. Cost

One `lstat` pair per artifact row once a day (thousands of rows: milliseconds) and one small transaction when rows go.
