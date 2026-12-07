# Refactor spine: execution plan for route A (#644)

2026-12-07 · Orca session `f7a4c10c` continuation · baseline `42c9a79d`. Governing map:
[2026-12-07 four-repository refactor master design](../specs/2026-12-07-four-repository-refactor-master-design.md).
This plan adds execution order for route A (the contract spine) only. Route B's first cut (legacy-round retirement)
is a parallel branch; its precondition (A→B→A on real launchd) is already green.

## Why this plan exists

The master design states the shape; this file says what to build, in what order, with which executable criteria, and
what evidence each slice must leave. Every count below was re-measured at `42c9a79d`
(`node --import tsx scripts/snapshot-operation-surface.mts`, plus the commands in the master design's Appendix A).

## 0. What is already landed (this session)

| Landed | Commit | What it proves |
|---|---|---|
| launchd `LimitLoadToSessionType` + health `builtAt`/`files` + rewritten drill | `0a62dc4c` | A→B→A on real launchd, three arms, each health answer naming the loaded build; mutants seen red incl. `restart` not following the release pointer |
| group work rows keyed by id; wrapper failure is `recovery-blocked` | `730a6882` | the two open Important findings; both criteria seen red in a clone |
| the master design | `272eaa82` | the map this plan executes |
| frozen operation-surface snapshot | `docs/research/evidence/644-operation-surface.json` | 97 route verbs / 100 paths, 207 registry rows (126 verb, 36 read, 45 local), 100 access entries; `sha256 146a1473…` at capture |

## 1. The operation-surface slice (S1)

> **Correction (2026-12-07, after the REWORK review):** the surface is thirteen mirrors, not five; the list with counts is
> in the master design's §9.1 C1 and reproducible with `scripts/snapshot-mirror-inventory.mts`. Task 1 as written below
> produced a *generator*, not a table — Task 1b materialises it. Task 2 is split per mirror group so each batch has one
> equivalence proof and its own mutant. Read §1.3 before starting any of them.

### 1.1 The measured variation the descriptor must carry

A descriptor is a value; it must not become a fifth hand list. The variation it has to represent, measured:

- **126 CLI verb rows collapse to 97 verbs**: 29 rows are a second spelling of one verb (four `requirement-draft-edit`
  rows, five `flow-message`, three `schedule-set`, three `set-check-settings`, …). The CLI row and the panel verb are a
  many-to-one relation, so the descriptor is **keyed by verb**, and CLI rows are a list *inside* it.
- **Three verbs have two routes** (`set-check-settings`, `set-scheduled-check`, `set-flow-settings` each have a
  repository-scoped and an operator-scoped path). The verb dispatches once; the descriptor carries a route **list**.
- **126 of 126 CLI verb rows carry a `payload` builder** (a function of the CLI context), not a static object. The
  descriptor cannot hold the payload; the CLI row keeps its builder, and the descriptor points at it by name.
- **Three access entries have no route** (`shutdown`, `system-debug-open`, `settle-approximate-usage` — the
  `ESCAPE_HATCH_ONLY` list). The descriptor table is keyed by route-bearing verbs; these three stay in an explicit
  escape-hatch list with their tier, as today.
- **84 dispatch arms cover 97 verbs** because 13 verbs share an arm (`flow-*` in one, `plan-library-*` in one,
  `schedule-*` in one). The dispatch target is per-arm, so the descriptor names the arm (the handler), not a lambda.

### 1.2 Tasks

**Task 1 — one descriptor table, no behaviour moved.**
Create `src/panel/operations.ts` exporting `OPERATIONS: readonly Operation[]`, one entry per route-bearing verb, with
`{verb, routes[], target, access, socketTier, handler: (service) => (command) => …, cli: CliSpelling[]}`. Populate it by
*reading* today's four sources (do not retype them): the entry for each verb is assembled from `controlCommandRoutes`,
`VERB_ACCESS`, `SOCKET_TIER`, and the `REGISTRY` rows. A one-shot generator script
(`scripts/derive-operations.mts`) reads those and writes the table; the table is then hand-owned source.
Criterion: `tests/panel/operations.test.ts` asserts the descriptor table agrees with the frozen snapshot
(`644-operation-surface.json`) field by field; a verb present in one and not the other fails by name.
Mutation: delete one verb's `socketTier` → that verb's parity row is red.

**Status after 2026-12-07:** the generator landed (`1044c2f7`, 153 KB of JSON, 6 criteria green) but `src/panel/operations.ts`
was never written, and the criterion compares the generator *function* against the oracle rather than the shipped table.
So the criterion cannot fail if the table is missing — there is no table. Task 1b closes that.

**Task 1b — materialise `src/panel/operations.ts` and point the criterion at it.**
Write the generator's output as a checked-in module (a TS literal typed `readonly Operation[]`, so a malformed edit is a
compile error). The criterion imports the *module*, not `derive-operations`, and asserts the module equals the oracle.
Mutation that must be seen red: delete one verb's entry from the module → the criterion names that verb. This also gives
Task 2 something to move: today there is nothing to move.

### 1.3 Per-mirror batches (replaces the single all-at-once Task 2)

Each batch: one equivalence proof against the frozen oracle, one derived output, one mutation seen red, one commit. The
handlers' bytes never move (§9.5 of the master design).

| Batch | Retires | Derives | Criterion |
|---|---|---|---|
| **2a route + dispatch** (**done**, `642e44c0`) | the 226-line route array; the 84-arm switch | descriptor carries `routes[{path,target}]` + handler rows; `routeBehaviour.ts` owns the bodies | `tests/panel/routeBehaviour.test.ts` + `dispatchBehaviour.test.ts` vs `644-route-behaviour.json` (builder source **and** probe answer; handler identity; await policy) |
| **2b permission tier** (**done**, `58649c0e`) | `VERB_ACCESS`, `SOCKET_TIER`, `HUMAN_ONLY_FIELDS` | `derivedAccess.ts` reads the descriptor; predicates are named in `tierPredicates.ts` | `derivedAccess.test.ts` (behaviour over a 19-payload corpus) **and** `accessMatrix.test.ts` unchanged; 3 mutants red |
| **2c CLI rows** | 126 hand `REGISTRY` verb rows | rows built from `OPERATIONS[].cli`; payload/route builders move verbatim | **a full-`REGISTRY` snapshot** (every `CommandDef` field: positionals, flags incl. `repeatable`/`humanOnly`, `payload`, `route`, `scope`, `summary`, `examples`) — the surface snapshot's `cli` section is **not** enough; mutant: drop one flag |
| **2d verb enum + authority unions** | `commandVerbSchema` (100), raw union (100 literals), effective union (100 literals) | `z.enum` from `OPERATIONS`; unions from the descriptor's `target`/`payload` **names** | **a frozen 100-member list per structure**; set equality, nothing weaker; mutant: drop one verb |
| **2e web client switch** | the 64-case `controlCommandPath` switch | one table `verb → path template`; behaviour stays a leaf map | **a frozen `verb → path` map** (the 64 cases); mutant: swap two verbs' templates |
| **2f coverage tests** | `verbCoverage.test.ts`; the route-reading half of `skill.test.ts`; the `drift.test.ts` hand-written assertion; the hand tables in `humanOnly.ts` | `escape-hatch.md` **route rows** generated from a frozen route+example snapshot (its prose stays hand-owned); `humanOnly.ts` re-exports `derivedAccess.ts` | the ledger records each as `retired-behaviour`; `npm test` green |

**The oracle gap the review found (finding 3/12/13), now pinned above:** none of 2c/2d/2e can be proved by
`644-operation-surface.json`; it lacks `target`, `payload`, dispatch, and the full CLI row. Each batch freezes its own data
snapshot *before* it moves, and the criterion diffs against that. `644-route-behaviour.json` is the 2a/2e work of this kind
already on disk.

**Pattern every batch copies (from 2a, §9.2 of the spec):** the descriptor holds **data** (names — a builder's name, a
predicate's name, a handler's method); a leaf module holds **behaviour**; a projection module holds **no list of its own**.
A batch that finds itself writing a second list has reproduced the anti-goal.

Batch 2d is the one the review's C1 says was missed. It is deliberately last among the code batches because it is a schema
change (wire validation), not a list move: the criterion must prove the accepted set is unchanged, not merely that it parses.

The Web client's *type* file is not in this table: `web/src/controlTypes.ts` is not a mirror (C2), so it is S3's own problem,
scoped as "derive the real per-type delta first".

**Task 2 — generate the route registration and the dispatch (DONE as batch 2a, `642e44c0`; the oracle is `644-route-behaviour.json`, not a hand arm map).**
`registerControlMutationRoutes` iterates `OPERATIONS` and registers `route.path` for every route of every verb; the
dispatch switch is replaced by `OPERATIONS_BY_VERB[verb].handler(service)`. The 84-arm switch and `controlCommandRoutes`
are deleted; `controlCommandRoutes(actorId)` becomes a derived export that maps `OPERATIONS` (the access-matrix
criterion still walks it).
Criterion: the generated route set equals the snapshot's `routes`; the dispatch answers every verb with the same handler
the old switch held (a test walks `OPERATIONS` and compares `handler.toString()` identity to a frozen map of arm →
handler, captured in Task 1). Mutation: swap two verbs' handlers → the identity test is red.

**Task 3 — generate the tier check.**
`VERB_ACCESS`, `SOCKET_TIER`, `HUMAN_ONLY_VERBS`, `HUMAN_ONLY_FIELDS` become derived from `OPERATIONS` (each descriptor
carries its access row and its field-level rules). `permissionRefusal` is unchanged; it reads the derived tables.
Criterion: `tests/panel/accessMatrix.test.ts` (the row-by-row table) passes **unchanged** — it is the oracle, and it
must not be edited for this task. Mutation: change one verb's tier in the descriptor → that row is red.

**Task 4 — generate the CLI write rows.**
`REGISTRY` keeps its read rows and its local rows; the 126 verb rows are generated from `OPERATIONS[].cli`. Each
descriptor's CLI spelling carries today's `domain/action/positionals/flags/summary/examples/payload/scope/
requiresIfRevision/examples`. The payload builder moves to the descriptor entry verbatim.
Criterion: `snapshot-operation-surface.mts` run on the generated tree reproduces `644-operation-surface.json`'s `cli`
section byte-for-byte (verbs, reads, local, access); `tests/commands/verbCoverage.test.ts` and the generated docs still
pass. Mutation: drop one flag from a descriptor → that row's help golden is red.

**Task 5 — retire the hand lists and their coverage tests.**
Delete `controlCommandRoutes`'s hand array, the 84-case switch, the hand `VERB_ACCESS`/`SOCKET_TIER` tables, and the
126 hand `REGISTRY` verb rows. The coverage test (`verbCoverage.test.ts`) loses its reason to exist (there are no five
lists to keep equal); record it in the deletion ledger as retired-behaviour with `removed_with_implementation: true`.
Criterion: `npm test` green; the ledger entry validates; the generated surface still reproduces the snapshot.

**Net effect to report** (measure, do not promise): lines removed = (switch + hand route array + hand tables + hand CLI
verb rows) − (descriptor table + generator + derived exports). The generator runs once and is then a source file; the
descriptor table is the new single source. A first estimate from file sizes is ~1,800 lines of hand lists replaced by a
~900-line descriptor table, but report the real number.

## 2. The group-facts slice (S4)

**Task 6 — `readGroupFacts`.** One function computes the validated group fact set (membership, readability, repo,
terminal facets, needs-you inputs, budget figures, first failing task) under `withReadScope`; `readGroupSummary`
becomes a pure projection over it.

**The measured target is the per-group constant, not the slope** (probe at this baseline, 10 tasks/group, live=archived):

| groups | SQL | SQL/group | parses | group-body parses | parses/group |
|---|---|---|---|---|---|
| 8 | 163 | 20.4 | 48 | 16 | 2.0 |
| 32 | 607 | 19.0 | 192 | 64 | 2.0 |
| 64 | 1,199 | 18.7 | 384 | 128 | 2.0 |

The read is already linear, so S4 cannot claim "linear instead of quadratic". What it can claim: each group's body is
decoded **twice** (2 parses/group) and costs ~19 SQL, mostly per-group re-derivation that the fact set would share.
Criterion: the card's JSON equals a frozen golden corpus (archived, blocked, requirement, multi-dir — captured from
`main` before the change); **parses/group drops to 1** and SQL/group drops by a named amount, both asserted by an
extended `check-read-budgets` arm. Mutation: bypass the scope memo in `readGroupFacts` → parses/group returns to 2 →
the budget arm is red.

Tasks 7–8 — detail, history, overview become projections over the same facts, each with its own golden corpus.

Measured detail read at this baseline (one live group; ~9 SQL fixed plus ~2.7 SQL/task, 1 parse/task):

| tasks | SQL | parses | wall |
|---|---|---|---|
| 10 | 87 | 11 | 17.2 ms |
| 30 | 147 | 31 | 16.8 ms |
| 60 | 237 | 61 | 30.9 ms |

Linear and already far below the 3,070 SQL / 514 ms the 2026-12-06 request-scoped memo removed. So detail, history and
overview carry **no order-of-magnitude headroom**: those slices buy one shared fact set and one projection each
(maintainability and a smaller constant), not a multiple. No 100x claim is made for them.

## 3. Route B — legacy round retirement (S5)

**Task 9 — preconditions already met.** The caller inventory (`docs/research/2026-12-06-legacy-round-caller-inventory.md`)
says no production caller; the A→B→A artifact is now exercised on real launchd (`0a62dc4c`).
**Task 10 — move the recovery matrix.** Migrate the six SIGKILL interleavings, D3 and late acceptance to the new boot
path, one at a time, each green on the new path before the old path loses it.
**Task 11 — delete.** `scheduler/run.ts`, `ControlService.run/runProfiled`, `makeControlledExecution`, the engine-only
bridge, and the engine-only portion of the 58 scheduler test files. Ledger: retired-behaviour, caller inventory + the
drill as rollback evidence. Criterion: `npm test` green; `orca plan preview` and restart recovery still pass; the
import gate's cycle count falls (measure the delta).

## 4. Gate after every task

`npm test` (changed part) exit 0; `node scripts/check-imports.mjs` non-increasing cycles; `node --import tsx
scripts/check-read-budgets.mts` exit 0; `npm run build` RC 0. A red is reported as it is; a re-run is labelled a re-run.

## 5. What is left to the builder

- Whether `Operation.handler` is a thunk over `WebControlService` (one arm per verb) or a method name; decide at Task 2
  by whichever keeps the handler identity test simplest.
- The generator's output format for `OPERATIONS` (a TS literal vs JSON + a typed loader); decide at Task 1 by which is
  easier to review in a diff.
- Which of the 162 dual-layer test files retire their in-process half (master design §6); decided per file with a
  mutation, never in bulk.

## 6. Measurements at this baseline

```
node --import tsx scripts/snapshot-operation-surface.mts
  97 route verbs, 100 route paths, 207 registry rows (126 verb / 36 read / 45 local), 100 access entries
  sha256 146a1473faa61283d02ee65eec8a398db83bbc47b2016ac82a3fb08724095ba5   (baseline 730a6882+)
node scripts/check-imports.mjs
  11 cycles / 253 files / largest 197 / 1,183 edges; boundary 1 (baseline, unchanged)
node --import tsx scripts/check-read-budgets.mts
  detail 102/237 SQL (15/60 tasks); summary 163/607 SQL (8/32 groups); acceptance 51/186 SQL; health 6/6 SQL
```