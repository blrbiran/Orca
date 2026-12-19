# Every run records its memory state (#748)

Status: draft rev1, 2026-12-19 (Orca session `cacc0708`, base `57d385f7`). Corrects the unimplemented D2 of
`2026-12-19-run-bundle-task-knowledge-design.md` ("the bundle is null (no error, memory: none)").

## 1. Problem

Since #700 a run's memory bundle carries only the target project's knowledge. All three registered targets have zero
project memories, so every new run gets no memory. Today that outcome leaves no trace:

- `memoryBundleOf` returns `{ bundle: null }` with no reason when the selection is empty (`src/memory/bundle.ts`).
- `executionDriver.ts` maps "null bundle, no error" to `memoryRecord = undefined`, so `drive.memory` is absent.
- An absent `drive.memory` already means "ccmem is not configured" and "a record written before memory existed".
- Nothing reads `drive.memory` outside the driver; `orca run show` cannot say whether a run had memory or why not.

The person cannot tell "Orca did not ask", "ccloop cannot take memory", "there is no project knowledge" and "ccmem
failed" apart, and the spec's promised `memory: none` does not exist.

## 2. Design

If memory in runs had been designed with this question in mind, the run record would answer "what memory did this run
get, and if none, why" for every run, and absence would only mean "written before the field existed". That is the
design here.

### 2.1 Record (`src/control/driveRecord.ts`)

`drive.memory` gains a third branch; the two existing ones are unchanged (old records keep parsing):

```
memory?: { sha256, ids, tokens }            // attached (unchanged)
       | { error: string }                  // ccmem failed (unchanged)
       | { none: MemoryNoneReason }         // new: asked or decided, nothing attached
MemoryNoneReason = "not-configured"        // Orca has no ccmem (deps.memory undefined)
                 | "agent-unsupported"     // the ccloop binary does not advertise features.memory v1
                 | "no-prompt"             // a saved-result recovery or verify run: no prompt is built
                 | "dir-project"           // a dir project: no key ccmem can match (was error "dir-project-memory-unsupported")
                 | "no-project-memory"     // ccmem answered; no project-scoped row fits (the #700 outcome)
```

Every run prepared by the driver from this version on writes `drive.memory`. Absent means only "prepared by an older
Orca". The dir-project case moves from the error branch to `none` because it is not a failure; records already written
keep `{ error: "dir-project-memory-unsupported" }` and are shown as written.

### 2.2 Producer (`src/memory/bundle.ts`, `executionDriver.ts`)

- `MemoryBundleOutcome` becomes `{ bundle: MemoryBundle; } | { bundle: null; error: string } | { bundle: null; none:
  "no-project-memory" }`. `memoryBundleOf` returns the `none` form when its selection is empty; the too-large drop stays an
  error.
- The driver computes one `memoryRecord` for every prepared run from the outcome, or from the reason it did not ask
  (not configured / agent unsupported / no prompt / dir project). The order of the existing checks is kept, so the
  features probe still runs only when ccmem is configured.
- The envelope to ccloop is unchanged: `work.memory` is sent only with a bundle; no empty bundle and no reason travels to
  ccloop. No ccloop change, no repin.

### 2.3 Read surface

- Run view (`controlViews.ts` run detail, schema in `webProtocol.ts`): optional `memory` mirroring the record, plus
  `reported: boolean` on the attached form (ccloop echoed the same sha256 in `memoryReport`). Omitted for an older record.
- `orca run show` prints one line:
  - `memory: 3 project memories attached (ids 4, 9, 12; 350 tokens)` (with `, not yet confirmed by ccloop` when not reported)
  - `memory: none (no-project-memory: ccmem has no memory for this project yet)` and one line per other reason
  - `memory: failed (<error>)`
  The words live in one function next to the CLI formatter; the Web keeps showing nothing new (no second wording).

### 2.4 Invariants

- I1. A run prepared by this version always has `drive.memory`; its branch is decided once, at preparation, and frozen
  (a retry inside the run is byte-identical, as today).
- I2. The envelope bytes sent to ccloop are unchanged for every case (attached or not).
- I3. Records written before this version parse unchanged.
- I4. One wording for each state, used by `run show`.

## 3. Failing observations (before the change)

- F1. `memoryBundleOf([global row])` returns `{ bundle: null }` with no reason (tester #748 measured this).
- F2. A run prepared with ccmem configured and only global rows has no `drive.memory`.
- F3. `orca run show` prints no memory line for any run.

## 4. Rollback and compatibility

- No store schema step and no ccloop change. An older artifact reading a run whose `drive.memory` is `{ none }` fails that
  run's strict drive parse: since #723 its read views name the run unreadable instead of refusing, and its driver paths
  for that run refuse. Same class as #721's accepted rollback note; rolling back to `313bcc9e48d4` or earlier should be
  done with no run prepared by this version still active (check `orca status`).
- Bytes: about 40 bytes per run record.

## 5. Tests (each names the mutation it catches)

- T1 bundle: global-only rows give `{ bundle: null, none: "no-project-memory" }`; empty rows the same; project rows still
  give a bundle. Mutation: return `{ bundle: null }` again.
- T2 driver: for each reason (not configured, agent unsupported, no prompt, dir project, no project memory, failed,
  attached) the stored `drive.memory` is the expected branch and the envelope has `work.memory` only when attached.
  Mutation: map no-error null to undefined again; send an empty bundle.
- T3 run show: one line per state; an older record prints none. Mutation: drop the line.
- T4 old records: a drive record without `memory` and one with `{ error: "dir-project-memory-unsupported" }` parse.

## 6. Out of scope

Ranking, ccmem retrieval, the `ORCA_CCMEM_TASK_RECALL` path's own behaviour (its errors keep their codes), Web display.

## 7. Revision 2 (2026-12-19, after independent review; supersedes the parts of §2–§5 it names)

Review findings: 2 blockers, 5 should-fix, 4 nits; all taken.

- R2.1 (blocker 1) Scope. I1 covers **task runs**: `stepA2` and `stepA2Multi`. Multi-dir runs never ask ccmem and now record
  `{ none: "multi-dir" }`. Single-call runs (estimates and other purposes, `stepA2SingleCall`) are not task work, carry no
  `memory`, and `run show` prints no memory line for them.
- R2.2 (blocker 2) `no-project-memory` means only "zero project-scoped rows in ccmem's answer". When project rows exist but
  none is selected (all `retrieval_only`, each over the budget, or the ranked export matched nothing relevant) the reason
  is `none-selected`. `selectMemoryRows` stays the one selection; `memoryBundleOf` counts project rows to tell the two
  apart.
- R2.3 (should-fix 3) Precedence, decided in this fixed order, store-only checks before the features probe:
  `not-configured` → `no-prompt` → `dir-project` → (multi-dir is its own path) → `agent-unsupported` (including a port
  with no `readFeatures`) → ccmem's outcome (`attached` / `no-project-memory` / `none-selected` / `error`). Envelope bytes
  are unchanged in every case.
- R2.4 (should-fix 4) Rollback: effectively every task run prepared by this version has a `{ none }` record, and an older
  artifact's strict union names each one unreadable. Rolling back is safe only with no such run still active. No store
  version step: a version step would make the older artifact refuse the whole store, which is strictly worse than naming
  the affected runs, and #721 set the same precedent.
- R2.5 (should-fix 5) The view derives `confirmation`: `confirmed` (ccloop echoed the same bundle), `pending` (run not
  terminal), `not-confirmed` (terminal without the echo). `run show` says it in words.
- R2.6 (should-fix 6) `tests/control/memoryEnvelope.test.ts` "not configured" now expects `{ none: "not-configured" }` and
  still no `work.memory`.
- R2.7 (nit 8) Only the run-record value for a dir project moves to `none: dir-project`; the
  `dir-project-memory-unsupported` codes in `correctionExport.ts` and `outcomeOutbox.ts` are different features and stay.
- R2.8 (nit 9) The run view schema gains `memory` with `z.enum` reasons and strict objects mirroring `driveRecord`;
  `run show` reads it through `runEntryOf`. The Web does not render it.
- R2.9 (nit 11) T1 also covers: all project rows `retrieval_only`, every project row over the budget (both `none-selected`).

Reason words (one function, `run show`): not-configured "Orca has no ccmem configured"; no-prompt "a saved-result run
builds no prompt"; dir-project "a dir project has no key ccmem can match"; multi-dir "Orca does not send memory to
multi-directory runs yet"; agent-unsupported "this ccloop cannot take memory"; no-project-memory "ccmem has no memory for
this project yet"; none-selected "this project's memory has none that fits this run".

## Correction (2026-12-19 night, Orca session `720b1b8c`, base `f777f818`; tester #751; supersedes R2.5's attached wording and R2.2 on the ranked path)

- C1 **Attached words.** `memory: N project memories attached` becomes `memory: N memories attached`. The record keeps
  `{sha256, ids, tokens}` and no scope; runs frozen before #700 carried global rows (tester: `run-646894c0-…`, 11 global
  ids), so the words must not claim a scope the record cannot prove. No scope field is added: the only use would be to
  tell old records from new, and new records are project-only by construction (#700).
- C2 **Ranked path.** With `ORCA_CCMEM_TASK_RECALL=1` ccmem answers its task-ranked selection (≤ 6 rows), not the
  project's rows, so an empty answer says nothing about whether the project has memory: it records `none-selected`
  ("this project's memory has none that fits this run", which also holds when the project has none). Rejected
  alternative: a `project_rows` count in `orca-task-memory-v1`. Orca parses that export strictly (`ccmemExport.ts`
  `exportSchema … .strict()`, kept by `.extend`), so any added field makes every deployed Orca with task recall refuse
  the whole export as `ccmem-task-export-invalid`; a version negotiation for one diagnostic word is not worth it.
- Tests: `tests/memory/bundle.test.ts` "an empty task-ranked answer is none-selected" (mutation: decide by the answer's
  project rows on the ranked path); `tests/control/memoryEnvelope.test.ts` "words every state once" (mutation: keep
  "project" in the attached line).
