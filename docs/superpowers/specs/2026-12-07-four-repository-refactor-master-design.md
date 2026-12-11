# Four-repository refactor: one operation surface, one read model, one execution lifecycle

Issue #644 · 2026-12-07 · Orca session `8934914f` continuation (controller) · baseline `0a62dc4c`
(`fix(service): a background session loads the panel, and health names the build it loaded (#644)`).

The operator's direction for this round: total optimum over local convenience, least technical debt, minimal human
intervention; preserve every capability while making a representation retirable once its equivalence is proven; a
system that can be industrialised and deployed, not one that merely works. "Halve the code" and "100×" are directions
to find candidates, never acceptance lines. The operator chose **route A (contract spine first), with route B's first
cut (drill → legacy-round deletion) as a parallel branch** because the drill authorization is live and the two touch no
shared file.

This document is the governing map for the spine. It **extends, and does not rewrite**:
`2026-12-05-four-repository-master-design.md` (authority map, layers, slice ladder, release gates),
`docs/research/2026-12-05-master-qualification-corrections.md`,
`2026-12-06-orca-refactor-master-plan.md` (phase 0 base; production form single-machine single-user),
`2026-12-06-orca-refactor-qualification-design.md` (release order), and
`2026-12-06-evidence-led-retirement-design.md` (deletion doctrine). Where they are silent it decides; where it would
change one of their decisions it appends a ruling in §9 rather than editing them (Rule 13).

## 1. What the measurements say (this is why the plan is shaped this way)

Re-measured at `0a62dc4c` unless a row names another commit. Commands are in Appendix A.

- **Dead code is not the mass.** Of 594 `src` files, 4 (402 lines) are statically unreachable from the real entry points
  (`src/cli.ts`, `src/panel/server.ts`); 28 files (3,194 lines) are imported only by tests, and most of those are
  dynamically loaded CLI leaves (`mapsTo.load: () => import(…)`) that are **live**. 126 of 4,977 exports have no second
  reference. A dead-code sweep cannot reach half.
- **The mass is duplicated representation of one operation and one read.** 97 command verbs exist. Each is written down
  **five** times: a `REGISTRY` row (207 rows, `src/commands/registry.ts` + 17 `domains/*` files), a route
  (`controlCommandRoutes`, 99 `path:` entries in `src/panel/controlApi.ts`), a dispatch `case` (84 explicit + grouped
  arms), a `VERB_ACCESS` tier (`src/panel/humanOnly.ts`, 100 entries), and a Web client function plus a hand-written
  type mirror (`web/src/controlApi.ts` 78 exports; `web/src/controlTypes.ts` 247 exports mirroring `webProtocol.ts`'s
  304). Today the lists agree (0 CLI verbs without a route, 0 routes without a CLI row) **because a test keeps them in
  step** — that test is the tax, not the absence of duplication. Adding a verb edits five places; the coverage test is
  the only thing that makes it survivable.
- **One read is projected four times.** `readGroupSummary`/`readGroupSummaryFromSnapshot` (card), `readOpenGroupSummary`
  (default Web route), `readControlGroup` (detail), `readGroupHistory` + `readControlOverview` (history/overview) each
  re-derive membership, readability, repo, facets and needs-you. `src/panel/controlViews.ts` is 2,879 lines with 30 read
  functions. `webService.ts` (2,993 lines) has 129 outbound module imports; `executionDriver.ts` (2,919) has 91;
  `flow/kernel.ts` (1,320) has 39 and imports `control` 52 times.
- **No cycle has been retired.** The import gate at this baseline: `import cycles: 11 (baseline 11), 253 files
  (baseline 253), largest 197 (baseline 197), 1183 cyclic edges (baseline 1183)`. The target architecture in the
  2026-12-05 design has not started; the baseline has been frozen, not shrunk.
- **Tests are 1.67× the runtime and duplicate by *layer*, not by text.** runtime 214k lines vs tests 358k
  (Orca 170k root + 39k web; ccloop 59k; ccmem 48k; SyncSkill 33k). Normalised whole-body duplicate tests: 44 blocks /
  ~930 lines. Near-duplicate test files: 1 pair. **There is no "meaningless duplicate test" mass to delete.** What is
  duplicated is coverage of one rule at three entry layers: 851 unit-ish files (121k lines), 165 spawn-the-CLI files
  (34k), 59 socket files (10k); **162 files both import `src` in-process and spawn the CLI** (37k lines) — the same
  behaviour proved twice.
- **The base work is real and is the deletion key.** The A→B→A drill now passes on real launchd with three verified
  switching arms (Appendix A). That is the "immutable previous deployment" the legacy round has always waited on.

Two consequences drive the plan:

1. The retirable mass is **representations**, not features. The natural unit is *an operation* and *a read*, because
   both are already written several times and the copies are kept equal by hand.
2. Test reduction follows the same line. When five hand-kept copies of an operation become one generated surface, the
   cross-list coverage tests retire with it; the behaviour criteria stay. Reduction comes from **collapsing layers**,
   not from finding a duplicate sentence.

## 2. Goals, non-goals, anti-goals

**Goals**

1. Every capability survives. "Capability" = a person or agent can still do it, with the same outcome, refusals by name,
   permissions and recovery. Byte-identical wire is **not** required where a representation is retired (operator
   ruling, §9.1); equivalence is proven, then the old representation leaves.
2. One operation surface. A command is declared once and the HTTP route, dispatch, permission tier, CLI command, MCP
   tool, Web client function and generated reference are derived from it.
3. One read model. Group facts are computed once per request; the four card/detail/history/overview projections are pure
   functions over those facts.
4. One execution lifecycle. The legacy round engine retires after the drill (done) and a rollback artifact; the
   production path stays.
5. Code and tests shrink by provable units, recorded in the deletion ledger with survivor-mutation evidence.
6. Common-path cost is proportional to what is returned, never to retained history; deterministic counters in the
   routine gate, wall-clock in named benches.
7. Each slice independently deployable, reversible, with its rollback artifact exercised on the real platform.

**Non-goals**

- No language migration; no shared database/broker; no second kernel.
- No deletion quota; no percentage target. "Half" and "100×" are search directions.
- No ANN change in ccmem; no multi-tenant.

**Anti-goals**

- A generated surface that is a *new* fifth copy checked against the old four by a hand list.
- Deleting a representation before its reader inventory is empty and its survivor mutation is seen red.
- Declaring a speedup from a warm core, a different durability level, or a source build.
- Optimising a path that is not on the measured hot list, at the cost of clarity.

## 3. Route A — the contract spine (this lane's main line)

### 3.1 The operation surface: one declaration, N derivations

Today's five lists per verb become one **operation descriptor** and a set of derivations. The descriptor is a value, not
an abstraction layer:

```
operation = {
  verb,                    // "retry-task"
  path,                    // "/api/control/groups/:groupId/retry-task"  (route template)
  target(params, payload, store, commandId) -> { groupId, target },   // today's controlCommandRoutes entry
  payload,                 // the zod schema the handler parses (today in webProtocol.ts)
  access,                  // "any" | "human-only" | "panel"  + socket tier (today's + VERB_ACCESS + SOCKET_TIER)
  handler,                 // today's `service.<verb>(command)` — unchanged
  cli: { domain, action, positionals, flags, read?, summary, examples },
  projection: [fields],    // what the CLI/MCP read returns (today's read rows + jsonBody)
  kind: "write" | "read" | "raw",
}
```

Derivations, each **generated from the descriptor table** and each retiring today's hand list:

| Generated | Replaces | Retires |
|---|---|---|
| Express `app.post` registrations + dispatch switch | `registerControlMutationRoutes` loop + 84-case switch in `controlApi.ts` | the switch (84 arms) |
| Permission check | `permissionRefusal` reading `VERB_ACCESS` + `SOCKET_TIER` | the 100-entry hand table |
| CLI command rows | authored `REGISTRY` write rows (126 verb-mapping rows, 97 distinct verbs) | the hand rows |
| MCP tool entries | today's registry-driven MCP list | derived |
| Web client functions | `web/src/controlApi.ts` write fns | derived from one typed client |
| Generated references | `docs/skills/…`, `gen-cli-docs` | derived |
| Coverage test | `tests/commands/verbCoverage.test.ts` (keeps five lists equal) | derived; nothing to keep equal |

What the operator sees and how we keep it: **the descriptor table is not a wrapper with no caller** (anti-goal). Every
field above has a live caller today; the derivation moves the *code* to one place and keeps behaviour in the handler,
which does not move. Where a verb's CLI row does real work before the write (`requiresIfRevision`, id resolution, the
`next` hint), that stays in the CLI **runner**, driven by descriptor fields — exactly as §6.3 of the CLI v2 spec
already describes for `--if-revision`.

Slices (each independently green, each with its own mutation):

- **S1 descriptors for writes.** Move the five lists for the 97 verbs into one table. Generate routes + dispatch +
  permission. Keep the handlers' bytes. Criterion: for every verb, the generated route, tier and dispatch reproduce
  today's route table, tier and handler — asserted by comparing the generated table against a **frozen snapshot**
  captured from `main` before the move (the old lists are the oracle, then deleted). Mutation: change one verb's tier in
  the descriptor and watch the frozen-snapshot parity fail, then the permission test fail.
- **S2 CLI rows from descriptors.** Generate the CLI write rows. Criterion: `orca <domain> <action> --json` output for
  every write row is byte-equal to a captured golden set (the golden is data, not a hand copy). Mutation: drop a
  positional from the descriptor → that row's help/test red.
- **S3 Web client + type mirror.** Generate the Web client write functions and the read types from `webProtocol.ts`
  schemas. Retire `web/src/controlTypes.ts` incrementally: each schema's `z.infer` feeds a generated `.d.ts` under a
  shared boundary; the drift check becomes "the generated file matches the schema", which is a *generated-vs-source*
  check, not a hand mirror. Prereq: the import-gate work in 3.3.3 (the browser may import only generated types + pure
  shared values).

### 3.2 The read model: facts once, projections many

Introduce one **group-fact read** that returns the validated fact set a card needs — membership, readability, repo,
terminal facets, needs-you inputs, budget figures, first failing task — computed under the existing `withReadScope`
memo (`src/control/readScope.ts`) so each source row is read and decoded once per request. Then:

```
readGroupFacts(store, groupId) -> GroupFacts            // one pass, validated, scope-memoised
cardOf(facts)    -> GroupSummaryV1                       // today readGroupSummary
detailOf(facts, …) -> GroupViewV1                        // today readControlGroup (adds requirement/runs)
historyOf(facts) -> HistoryRowV1                         // today readGroupHistory's per-row part
overviewOf(facts) -> OverviewGroupV1                     // today readControlOverview's per-channel part
```

`readGroupSummary`, `readControlGroup`, `readGroupHistory`, `readControlOverview`, `readOpenGroupSummary` keep their
**public signatures** (they are the wire) but become thin projections over `readGroupFacts`. This is the same move the
2026-12-06 session already landed for authority/plan/proposal (`readScope`), extended to the card facts.

Consequence to measure, not assume: `readGroupSummary` is called per group inside `readOpenGroupSummary`; with a shared
per-request scope and a per-group fact memo, an N-group summary decodes each group's body once. Today the summary path
issues 163 SQL at 8 groups and 607 at 32 (Appendix A, `check-read-budgets`). The target is **per-group constant**, which
the same budget guard can assert (a 4× group increase must stay under 4× SQL, which it already does; the win is the
constant and the parse count, not the slope).

Slices:

- **S4 group facts behind the card.** Extract `readGroupFacts`; reimplement `readGroupSummary` as a projection; prove the
  card bytes equal a frozen golden for a corpus of real shapes (archived, blocked, requirement, multi-dir). Then detail /
  history / overview follow the same shape one at a time. Deterministic guard: extend `check-read-budgets` with a
  per-group **parse** budget for the summary (today it counts SQL and parses; add "group body parses == groups read",
  not ×2 or ×4). Mutation: make `readGroupFacts` bypass the scope memo → summary parses double → budget red.

### 3.3 The other two spines (same pattern, after 3.1/3.2)

- **3.3.1 Layering by extraction, not by directory.** Retire cycles by moving a *value or rule* out of the cycle, as the
  2026-12-05 design already says. The import gate's baseline may only shrink; each extraction names the edges it removed.
  First three targets, in order and each with a measured edge-count delta: `webService.ts` (129 outbound), then
  `executionDriver.ts` (91), then `flow/kernel.ts` (39, 52 imports of `control`). This is the **accompaniment** to 3.1/3.2,
  done per slice; it is not a separate lane (the 2026-12-05 design's own §5.1 target, kept).
- **3.3.2 Four layers enforced by direction.** `domain` (pure values, no I/O) / `application` (use cases; no SQL, no
  Express, no `child_process`) / `adapters` (SQLite, Git, ccloop port, HTTP) / `composition` (wiring). `src/ports/` stays
  empty until a second real implementation needs it (the 2026-12-05 design's rule; unchanged).
- **3.3.3 Browser boundary.** `web/src` may import only generated types + pure `shared/` values; the rule is transitive
  (no `node:*`, no store, no assembly anywhere in the reachable graph). Two new import-gate checks, resolved with the Web
  tsconfig.

## 4. Route B — the drill branch (parallel, already cut)

**Done this round, and it is the deletion key.** The A→B→A drill now runs on real launchd and passes: three switching
arms, each arm's health answer naming the exact `builtAt` it loaded, `use previous` returning to A (Appendix A). It also
found a **real product defect** that no criterion exercised: a panel installed from a non-Aqua shell is bootstrapped into
`user/<uid>` and, without `LimitLoadToSessionType`, launchd refuses it (`bootstrap exited 5`) — fixed, with the criterion
in `tests/service/realSmoke.test.ts` seen red by mutation (`restart` ignoring the release pointer makes B report A's
build; that is the defect the drill exists to catch).

With the drill green, the legacy round's retirement unblocks. It is **one slice, gated** (not started this round):

- **S5 legacy round retirement.** Delete `scheduler/run.ts` (1,019 lines), `ControlService.run`/`runProfiled`
  (`src/control/service.ts`), `makeControlledExecution` and its engine-only bridge, and the engine-only portion of the
  58 scheduler test files. Preconditions, all already in the design and now unblocked: the caller inventory
  (`docs/research/2026-12-06-legacy-round-caller-inventory.md`) shows no production caller; the rollback artifact exists
  and its A→B→A is exercised (this round); the six SIGKILL interleavings, D3 and late acceptance are migrated to the new
  boot path first. The scheduler *modules* still used (plan reading, Git helpers, landing order) move under `application/`
  rather than being deleted wholesale. This is the branch that can run while the spine is built; it touches `scheduler/`,
  `control/service.ts` and its tests, no file in 3.1/3.2.

## 5. Route C — where the 100× can actually live

100× is only credible where work today is **history-proportional or repeated per item**. Measured candidates (current
numbers at this baseline or named earlier; each must be re-measured at its slice baseline):

| Boundary | Today | Mechanism | Where the order of magnitude comes from |
|---|---|---|---|
| all-live detail pump | 36,619 ms (bench, 2026-12-06) | batched read + one scope per request | per-item round trips removed; already partly landed (§4 of master plan) |
| group detail 50 tasks | 211 SQL / 30 ms (was 3,070/514 before the memo) | facts once per request (S4) | remove the remaining per-task re-derivation |
| summary, 202 groups | ~1,178 ms / 960 KB (2026-12-04) | open-only route + S4 | archived share (~95%) leaves the request |
| ccloop collect cursor | NDJSON 0.31 ms at 10k rows (measured) | event-range seek | cost ∝ range, not history |
| ccmem intake | hook competes for the write lock | daemon single writer batch | no lost write, fewer round trips |
| SyncSkill push | 9 ssh + 2N per skill | batched control, hash reuse | spawn count |

100× is claimed **only** where a named hot path is history-proportional today and the slice's own bench shows it. It is
not claimed for startup, provider calls, full exports or fixtures. The memory/CPU side: the read model's fact set is
per-request and dropped (no cache survives), so the win is allocation churn per request, measurable by RSS peak and
event-loop lag p95 in the health payload the base already carries.

## 6. Test architecture

Three layers with distinct work (2026-12-05 design §9, unchanged) plus the deletion rule:

| Layer | Defends | Measured today |
|---|---|---|
| pure rules (value in, value out) | invariants, decisions | 851 files / 121k lines |
| state / transaction / crash (real SQLite sandbox) | storage, fencing, recovery | within the unit set |
| entry coverage (one real entry per contract) | auth, wire, CLI text, real boot | 165 CLI + 59 socket files |

Rules, unchanged from the master design: retired behaviour leaves with its implementation and caller inventory;
supported behaviour needs a mutation that turns the removed test red **and** the survivor red; a shared mutant does not
prove two tests defend different faces; keep replay/negative cases that defend different modes.

The spine changes *which files* exist, so test reduction gets a mechanical handle the earlier design lacked: when S1
generates the route/tier/dispatch lists, the cross-list coverage tests retire **because the lists no longer exist**;
when S3 generates the Web client/types, `web/src/controlTypes.ts`'s drift tests retire with the mirror. Each retirement
is a ledger entry (retired-behaviour), not a still-supported one. The 162 files that import `src` *and* spawn the CLI
are the target of the entry-layer rule: for each, either the in-process half or the spawn half is duplicate evidence for
the same contract; the survivor is chosen per file with a mutation, never by size.

## 7. Slice order and dependencies

```
Route B (parallel, now unblocked by the drill)
  S5 legacy round retirement ────────────────(touches scheduler/, control/service.ts)

Route A (spine)
  S1 descriptors for writes ── S2 CLI rows ── S3 Web client/types
        └─ (each per-verb: route+tier+dispatch generated; handlers unchanged)
  S4 group facts behind the card ── detail ── history ── overview
  S5' layering extractions accompany each (webService, executionDriver, kernel), edge count shrinks per slice
```

Ordering rationale: S1 first because every later slice's *tests* get cheaper when there is one surface; S4 next because
the read path is the measured hot list; S5 runs in parallel because it is independent and the drill is fresh. S3 waits on
the browser-boundary gate (3.3.3), which S1's owner opens while doing the type move.

## 8. Success criteria (each executable)

- **S1**: generate the operation table from `main`'s five lists; the generated routes/tiers/dispatch equal a frozen
  snapshot of today's, then the hand lists are deleted; `npm test` green; one verb's tier mutated → parity and
  permission tests red.
- **S2**: every CLI write row's `--json` output byte-equal to a captured golden; a dropped positional → red.
- **S3**: `web/src` value imports land only in `shared/`; a server-only import added → import gate red; the generated
  type file matches its schema (drift mutation red); `controlTypes.ts` gone once its consumer count is zero (ledger).
- **S4**: the card's JSON equals a frozen golden corpus; the summary's per-group parse count is constant (extends
  `check-read-budgets`); disabling the memo → parse budget red.
- **S5**: caller inventory empty; A→B→A on the rollback artifact (done); the recovery matrix passes on the new boot;
  `scheduler/run.ts`, `ControlService.run/runProfiled` gone; ledger `retired-behaviour` entries complete.
- **Cycle gate**: monotone non-increasing baseline; each extraction names removed edges; a reintroduced edge → gate red.
- **Base parity to other repos**: ccloop already has `build-info.json`; ccmem and SyncSkill gain `build-info.json` +
  `release build/use/verify` + `store backup` with the same A→B→A criterion (separately deployed; the master design's
  independent-release-unit constraint).

## 9. Rulings added by this document

1. **Representation retirement.** A capability may keep its behaviour while its *wire/type/route representation* is
   retired, once equivalence is proven against a frozen snapshot taken before the change (operator ruling, 2026-12-07:
   "能力保留，表示可退役"). Byte-identical V1 output is not a precondition for retiring V1; a *snapshot of the bytes* is
   the oracle, and it is captured before the move and deleted with the hand lists.
2. **The spine is not a fifth copy.** A generated surface must replace at least one hand list in the same slice. A
   generator whose output is checked against all five old lists by a hand-maintained list is rejected (anti-goal).
3. **Retirement evidence is a snapshot, not a re-derived expectation.** Where the old implementation is the oracle
   (S1/S2/S4), the criterion compares against bytes frozen from `main`; where the new rule is the oracle (S5), the old
   behaviour is named in the ledger as retired.
4. **The drill is a gate, not a report.** `tests/service/realSmoke.test.ts`'s A→B→A arm (opt-in, real launchd) is the
   rollback evidence every deletion slice cites; a slice that cannot name it is not qualified.
5. **Spine slices keep handler bytes.** S1–S3 move *where a route/row/tier/dispatch is written down*, never a handler's
   behaviour. A slice that also changes a handler's outcome is two slices.

## 10. What is left to the builder

- The exact descriptor file layout (one table per domain vs one file), and whether `controlCommandRoutes` stays as a
  derived export (it is what the permission criterion walks).
- The generated-type mechanism for the Web boundary (a `.d.ts` emit vs a checked-in generated file), decided by S3's
  first consumer.
- Which of the 162 dual-layer test files retire their in-process half vs their spawn half — decided per file with a
  mutation, never in bulk.
- The named bench workloads per repo and their frozen fixtures for the 100× rows in §5.

## Appendix A — measurements at this baseline

Claimed commands, all re-run at `0a62dc4c` unless a row names its own commit.

```
# Structure and surface
find src -name '*.ts' | wc -l                                  594 files, 110,747 lines
find tests -name '*.test.ts' | wc -l                            1,165 files at the capture commit (1,170 now); see C5 for current counts
node scripts/check-imports.mjs                                  11 cycles / 253 files / largest 197 / 1,183 edges; boundary 1
REGISTRY rows (tsx import)                                      207 = 126 verb + 36 read + 45 local
controlCommandRoutes                                           97 distinct verbs, 99 paths
VERB_ACCESS entries                                            100 (3 escape-hatch-only: shutdown, system-debug-open,
                                                                settle-approximate-usage)
dispatch cases in controlApi.ts                                 84 explicit + grouped arms
web/src/controlApi.ts exports                                   78; web/src/controlTypes.ts 247 vs webProtocol.ts 304
src/panel/controlViews.ts                                       2,879 lines, 30 read functions
webService.ts / executionDriver.ts / flow/kernel.ts              129 / 91 / 39 outbound imports

# Dead-ish code
static reachability from cli.ts + panel/server.ts                4 unreachable files / 402 lines
imported only by tests                                          28 files / 3,194 lines (mostly live dynamic CLI leaves)
exports with no second reference                                126 of 4,977

# Duplicate tests
normalised whole-body duplicate test blocks                     44 blocks / ~930 lines
near-duplicate test files (shingle similarity > 0.55)           1 pair
tests importing src in-process                                   851 files / 120,901 lines
tests spawning the CLI                                           165 files / 34,170 lines
tests using the control socket                                   59 files / 10,172 lines
files doing BOTH in-process and spawn                            162 files / 37,384 lines

# Read budgets (node --import tsx scripts/check-read-budgets.mts, exit 0)
group detail   15 tasks 102 SQL · 60 tasks 237 SQL
summary         8 groups 163 SQL · 32 groups 607 SQL
acceptance     15 tasks 51 SQL / 45 parses · 60 tasks 186 SQL / 180 parses
health         2 archived 6 SQL · 40 archived 6 SQL

# A→B→A drill (node --import tsx scripts/drill-release-ab.mts, exit 0)
A  builtAt 2026-12-06T17:04:05.905Z -> health reports 17:04:05.905Z
B  builtAt 2026-12-06T17:04:09.687Z -> health reports 17:04:09.687Z
A (use previous) -> health reports 17:04:05.905Z
opt-in criterion: ORCA_SERVICE_REAL=1 npx vitest run tests/service/realSmoke.test.ts -> 2 passed / 50.7 s
gate: npm test exit 0 (104 files, 892 passed, 3 skipped = the opt-in real-smoke arms, 17 deferred)
typecheck RC 0; build RC 0

# Other repos
ccloop runtime 25,489 / tests 60,475; ccmem scripts+bin 30,437 / tests 47,605; SyncSkill src 17,477 / tests 32,909

# Appendix-A caveat (carried from the 2026-12-06 report): two earlier performance figures were questioned by the
# independent review (101 vs 104 records; 29%/10%/7% CPU shares). Treat those as directions, not exact values. The
# numbers in this appendix were produced by the commands named above at this commit.
```

## Appendix B — the defect the drill found (recorded here because it is not a plan item)

`renderPlist` did not emit `LimitLoadToSessionType`. Measured on Darwin 25.6.0, same plist: `user/501` bootstrap exits 5
without the key and 0 with it; `gui/501` exits 0 either way. An install from an agent's Bash or ssh (Background session)
therefore created no panel at all, and the person saw `bootstrap exited 5: Input/output error`. Fixed to
`<array><string>Aqua</string><string>Background</string></array>` so the GUI login still starts it. This was invisible
because every criterion ran from an Aqua shell until this round's opt-in real-launchd arm.

## §9.1 Correction — 2026-12-07, after the independent REWORK review and a re-measurement (appended, original text untouched)

The review's verdict was REWORK. This section records what was verified independently of it, because two of its claims
were themselves wrong and the plan would have inherited the error. Every number below is produced by a command named
here on the commit that carries this section; the inventory is reproducible with
`node --import tsx scripts/snapshot-mirror-inventory.mts` (json: `docs/research/evidence/644-mirror-inventory.json`).

### C1. It is twelve full copies of one operation plus one partial, not five

Measured (runtime import of the live modules, plus anchored source counts):

| Mirror | Count | Where |
|---|---|---|
| `controlCommandRoutes` | 100 paths / 97 verbs / 3 dual-route verbs | `src/panel/controlApi.ts` |
| dispatch switch | 97 verbs / 84 arms | `src/panel/controlApi.ts` |
| `REGISTRY` verb rows | 126 rows → 97 verbs (read 36, local 45) | `src/commands/domains/*` |
| `VERB_ACCESS` | 100 | `src/panel/humanOnly.ts` |
| `SOCKET_TIER` | 60 entries (10 are payload predicates) | `src/panel/humanOnly.ts` |
| `HUMAN_ONLY_FIELDS` | 7 verbs / 8 fields | `src/panel/humanOnly.ts` |
| `commandVerbSchema` | 100 | `src/control/webProtocol.ts` |
| raw authority union | 100 `z.literal` members | `src/control/webProtocol.ts` |
| effective authority union | 100 `z.literal` members | `src/control/webProtocol.ts` |
| Web `ControlAction` union | 57 members / 59 verbs (55 literal + `GroupCardVerb`'s 4) | `web/src/controlApi.ts` |
| Web path switch | 64 cases (33 route verbs have none) | `web/src/controlApi.ts` |
| `escape-hatch.md` route table | 99 rows / 361 lines, asserted **hand-written** by `tests/commands/drift.test.ts` | `skills/orca-control/references/escape-hatch.md` |
| `web/src/controlTypes.ts` | 247 exports; `webProtocol.ts` has 294; 46 names shared (a **partial** mirror — see C2) | `web/src/controlTypes.ts` |

The review's C1 (the `z.enum`, the two unions, `commandScope.ts`, `escape-hatch.md`) is confirmed and understated: the
two authority unions are two more copies each keyed by all 100 verbs, and `web/src/controlApi.ts` writes the route list a
second time even though the server's list is the authority. `src/commands/commandScope.ts` is a twelfth that is *not* folded in (it maps a
*route* to a ledger scope rather than a verb to a handler, so it is not folded into the descriptor by this slice; it is
named here so the count is not silently short.

`scripts/derive-operations.mts` (S1 Task 1) reads five of these (`controlCommandRoutes`, `REGISTRY`, `VERB_ACCESS`, `SOCKET_TIER`, `HUMAN_ONLY_FIELDS`) and emitted 153 KB of JSON before the route shape grew (157 KB at `944fc9a9`). That is why Task 1's output
must be a checked-in module, not a generator invocation per build.

### C2. The web type file is not a mirror, and the review's mechanism for it does not exist

`web/src/controlTypes.ts` exports 247 names against `webProtocol.ts`'s 294, and only 46 share a name, so it is not a copy.
The review explained the divergence as deliberate widening/narrowing through a `webParallel` helper: **grep over
`src/`, `web/src/` and `tests/` finds zero occurrences of `webParallel`**. The divergence is real; the stated reason for it
is not. S3 therefore starts by deriving the actual per-type delta (which fields the browser needs and the server does not
send) rather than by generating `z.infer` and calling it done. Any type the browser genuinely narrows keeps a hand
declaration with the reason named.

### C3. `tests/entry/skill.test.ts` fails, it does not go vacuously green, when the route array leaves `controlApi.ts`

The review's C3 said the test would become `0 == 0`. Simulated against a source with no `path: "…", verb: "…"` pairs: the
first assertion is `panelRoutes.get("operator/apply-agent-update")` → `undefined`, so the test is **red**, not empty-green.
The conclusion stands and is sharper: the test must be rewritten in the same slice that moves the route table (a named
criterion rewrite, Rule 15), and it will tell you loudly if you forget. It reads the route table out of `controlApi.ts`
source text; after S1 it must read it from `OPERATIONS`.

### C4. S5's precondition about the bridge is real; the bridge answer in the plan is not enough

`src/control/recovery.ts:10` imports `collectControlled`, `disposeControlled` and `confirmLanding` from
`schedulerBridge.ts` in production, and `schedulerBridge.ts:4` imports the types `Round` / `RoundExecution` from
`scheduler/run.ts`. Deleting `scheduler/run.ts` while those types live there is not a deletion, it is a break. The types
move first (into a leaf module), the bridge's engine-only half is retired, and `recovery.ts` is untouched.

### C5. Appendix A's counts (this document's own) are stale; these are the replacements

| Claimed | Measured now | Note |
|---|---|---|
| 99 route paths | **100** | 97 verbs, 3 of them dual-route |
| `controlViews.ts` 2,879 lines | **2,878** | |
| `flow/kernel.ts` imports `control` 52 times | **8 imports; 9 occurrences of the word** | 52 is a repository-wide reverse edge count from 2026-12-05, a different measurement |
| 851 / 165 / 59 / 162 test files | **1,048 import `src` / 58 use the socket / 40 do `src`+spawn+socket** (1,170 `tests/**/*.test.ts`, 170,859 lines by `wc -l`) | Classifier: `src` = `from "../…/src/"`; spawn = `dist/cli.js|src/cli.ts|runCli|orca-cli`; socket = `control.sock|overSocket|socketPanel|requestOverSocket`. The sets are not one intersection: `src∩spawn`=104, `src∩socket`=54, `spawn∩socket`=41, all three=40. **The "64 dual-layer" figure was a union, not an intersection; the ≤-40 triple layer is the real opportunity** |

Consequence for §6: the file that proves one contract at all three entry layers is **40**, and `src∩spawn` is 104; both are far below 162. It is still the largest single test-side
opportunity, and it is still decided per file with a mutation, never in bulk.

### C6. What "half" and "100×" can and cannot be

Retiring the operation mirrors above is roughly **3.4k hand-written lines replaced by one descriptor table plus a
generator**; the deletion ledger will carry the real number. Adding the legacy round (1,018 + 199 lines plus the
engine-only test portion) and the read-model collapse gets the round to roughly **4–6k net**. The repository is 110,765
source lines and 170,496 test lines. **A 55k-line "half" cannot be reached without removing a capability**, which §2 goal 1
forbids. The operator's own wording — "目标不是强制" — is therefore the ruling: half is a direction, and the report names
the largest remaining mass after each slice instead of targeting a percentage.

100× stays where §5 put it: history-proportional or per-item work. The measured read paths are already linear (detail 15→60
tasks: 102→237 SQL), so no multiple is claimed for detail/history/overview.

### C7. `orca store scrub` is not a routine-gate check (operator asked for the recommendation; here it is)

Measured on a copy of the live store (5.9 MB, 266 records, rollback-journal): **0.42 s, 139% CPU**. The read path already
verifies `sha256(bytes) == id` per record on every request; what scrub adds is the *canonical form* proof, which is a
writer invariant (`writeCanonicalRecord` proves it before insert) and which a reader cannot be asked to re-pay. Put it in
the release gate, immediately after `store restore`, and as an on-demand maintenance action — not in `npm run gate`.
The live store is rollback-journal today (header bytes 18/19 = 1,1), so the WAL `-shm` concern does not apply yet; if the
store moves to WAL, scrub must gain a "hold the lock or refuse" guard before it opens the live file.

### C8. Two open Important findings from the previous round are already closed

`730a6882` fixed both: group work rows are keyed by the row `id` (`executionSnapshot.ts`, with the comment naming the
handoff-row case) and the group-level snapshot parse is wrapped so a schema drift answers `recovery-blocked`
(`readConfirmedTaskExecution`'s per-task catch). Both criteria are in `tests/control/acceptanceUnion.test.ts` and were seen
red in a clone. Nothing is owed on them this round.
## §9.2 As-built: batch 2a, and the pattern every later batch follows (2026-12-07)

Batch 2a landed (`642e44c0`). This section records what the slice actually looks like, because the shape it found is the
shape the remaining batches must copy; the plan's §1.3 table describes the intent, this describes the result.

### The pattern: descriptor names behaviour, a leaf module owns it

A descriptor row cannot hold a function and stay reviewable data (a function does not survive JSON, and its source text is
not the authored source — measured twice this round). So the split is:

- **`src/panel/operations.ts`** — data only: per verb, `routes[{path, target: "<builder name>"}]`, `access`, `socketTier`
  (a tier string or a *predicate name*), `socketTierFields`, `humanOnlyFields`, `dispatch` (the statement text the old
  switch ran), `cli[]`. No functions.
- **`src/panel/routeBehaviour.ts`** — behaviour only: the 13 builder bodies, `routeTargets(actorId)` for the per-verb
  builders, `VERB_HANDLERS` (97 rows of `{method, awaited, extra?}`), and `runDispatch`, the one place the await policy
  lives.
- **`src/panel/commandRoutes.ts`** — the projection: it holds **no path list**; it maps each descriptor route's builder
  name to a function and is what `controlCommandRoutes` returns.

The review's finding 2 (the descriptor lacks what 2a needs) is answered by the *name*, not by copying fields: a route's
`target` is a name the leaf module resolves. The first draft of 2a kept a second table of paths in `commandRoutes.ts` and
the review correctly called that the anti-goal; the descriptor now carries the path list and the leaf carries only
behaviour.

### Evidence the batches must cite (this file names the oracle for each, per finding 4/12/13)

| Batch | Oracle | What it can actually prove |
|---|---|---|
| 2a (done) | `docs/research/evidence/644-route-behaviour.json` — per route: builder source **and** the answer for fixed args; per verb: the dispatch statement | routes, targets (including closures, via the probe) and handler identity. `644-operation-surface.json` could not: it has no `target`/`dispatch` keys |
| 2b (done) | the hand tables themselves, compared by behaviour over a 19-payload corpus, until 2f deletes them | every tier answer; `accessMatrix.test.ts` is a second, unchanged oracle for 55 of the 100 entries |
| 2c | **a full-`REGISTRY` snapshot** (every `CommandDef` field: positionals, flags incl. `repeatable`/`humanOnly`, `payload` builder, `route`, `scope`, `summary`, `examples`) | that the generated rows are byte-equal; the surface snapshot's `cli` section is *not* enough (it holds only `domain/action/verb/access/raw/hidden`) |
| 2d | a frozen 100-member list of `commandVerbSchema` and of each authority union | set equality; nothing else is an oracle today |
| 2e | a frozen `verb -> path` map (the 64 cases `controlCommandPath` carries) | that the switch is data; it cannot see a builder, and does not need to |
| 2f | the deletion ledger (`retired-behaviour` entries) + `npm test` | that the hand lists left with their behaviour and that the generated surface still reproduces the frozen files |

### Numbers corrected in this section (the review's findings 5–9, 15)

The C1 table now says 59 verbs for `ControlAction` (55 literal + `GroupCardVerb`'s 4; the review's 64 counted the switch's
cases, not the union's members). `controlTypes.ts` is marked a **partial** mirror. The test-layer row is replaced with the
classifier and the real intersections (1,048 `src`, 58 socket, 40 at all three layers — the "64" was a union). The exit
line for each is `wc -l`-consistent: 1,170 files / 170,859 lines at this commit.

### What 2a measured

`controlApi.ts` 1,457 → 1,124 lines. Three mutants seen red in a clone (a shared builder answering the wrong scope, a swapped
handler, and `runDispatch` awaiting every arm). Two criteria were rewritten order-insensitively because the factory now
iterates the descriptor instead of the hand array (Ruling: 「批准改写所有必要的判据」).

## §9.3 Remaining refactor mass — the measured inventory (2026-12-07, session `871abe65` continuation)

This section is the "what is left, what it costs, what proves it" ledger the operator asked for. Every figure was
re-measured at `26f9af4b` with the command named beside it; anything re-measured later must say so. It does **not**
re-open a decision — it sizes the remaining work so a later session can pick a slice instead of re-deriving the map.
Ordering in each table is by *provable* mass, not by ease.

### A. Orca — the legacy round engine (largest single retirement, blocked on one migration)

Command: `grep -rn 'makeControlledExecution\|runPreparedRound\|ControlService.run' src/`; `node -e <member-scan>` over
`src/control/service.ts` (a scan for `service.<member>` in every other `src` file).

| Item | Lines | Callers today (measured) |
|---|---:|---|
| `src/scheduler/run.ts` | 1,006 | **only** `src/control/service.ts` |
| `ControlService.run` + `runProfiled` | 52 | **none** in `src` (only their own dynamic import of the engine) |
| `makeControlledExecution` | 71 | **only** `ControlService.run/runProfiled` |
| `src/scheduler/exitCode.ts` | 43 | only `run.ts` |
| `src/scheduler/pool.ts` (round half) | 104 | only `run.ts`; `flow/pool.ts` is a different file |
| `src/scheduler/land.ts` | 178 | only `run.ts` + tests (`landIntoW`); the driver lands via `driverLanding.ts` |
| Engine-driven test files | **3,808** | 21 of 36 `scenarios/*.test.ts` + `ledgerWiring.test.ts` + `schedulerBridge.test.ts` + `sandbox.ts` (1,196) |

**Retained, must not be deleted with the engine** (each has a live production caller):
`roundPreview.ts` (`commands/local/devTools.ts`), `preflight.ts` (`devTools.ts`, `corrections/correct.ts`),
`reconcile.ts` (`integrationResolve.ts`, `driverLanding.ts`, `service.ts`), `planReport.ts` (`preflight.ts`,
`roundPreview.ts`), `schedulerBridge.ts` (`recovery.ts` → `collectControlled`/`disposeControlled`/`confirmLanding`),
`ControlService` **the class** (`recovery.ts` constructs it; 15 of its members have no `src` caller but the bridge uses
14, and the rest are the engine's own), `roundExecution.ts` (the leaf type).

**What blocks deletion (measured, not assumed):** the recovery matrix still runs on the legacy fixtures —
`tests/control/fixtures/crash-worker.mjs` drives `makeControlledExecution(...).land(...)`. The six SIGKILL points
(`after-claim`, `after-accept`, `after-archive`, `after-transaction`, `before-projection`, `before-cleanup`) and D3
(`handoff.md` not duplicated) are covered by `tests/control/recovery.test.ts` + `ccloopProtocol.integration.test.ts`
through that fixture. The **production** driver already has 14 crash points of its own
(`A2-after-workspace`, `B-after-accept`, `C-after-terminal`, `D-after-cas` (10 criteria), `E-after-acceptance`,
`H-after-deliver`, `H-after-candidate`, `H-between-commit-and-settle`, `A2-after-bundle`, `accept-after-cas`,
`E-after-ledger-cas`, `E-before-result-copies`, `cleanup-failed-after-result-copies`) — measured by counting each string
in `tests/`. So the migration is to re-express the six legacy interleavings **on the driver's own harness**
(`tests/control/fixtures/driverHarness.ts`, `fakeCcloopPort`), not to build new machinery.

Also measured: the 20 engine-driven scenario files prove **engine-specific policy** the driver does not share
(`poolStopsLaunching`, `workdirDisposal`, `upstreamNotRun`, `nonSucceededNeverLands`, `S10 --serial`, `S21` repo lock,
`runOnNonGitTarget`, `roundFailure` exit 3). Those are **retired-behaviour** when the engine leaves — they are not
duplicated by driver tests, and must not be "ported" wholesale (the driver's retry/stop model is different). The
`inputRejections` file mixes `plan` criteria (retained: preview keeps working) with `run` ones (retired).

**Sizing:** deleting the engine removes ~1,383 source lines and ~3,808 test lines that exist only for it. That is
**the single biggest remaining unit** and it is why S5 goes first — but it needs Task 10 (the fixture migration) done
first, and a ledger entry with the caller inventory as its evidence.

### B. Orca — the read model (S4), measured constant not slope

`node --import tsx scripts/check-read-budgets.mts` at `26f9af4b`: summary 8 groups → 8 parses, 32 → 32 (the 2c-era
"parse once per group" is already landed); acceptance 15 tasks → 51 SQL / 45 parses, 60 → 186 / 180; health 6/6 flat;
detail 15 tasks 102 SQL, 60 tasks 237 SQL. `readGroupFacts` **does not exist yet** (`grep -rn readGroupFacts src/` → 0).
The four projections are still separate functions: `readGroupSummary` (701), `readGroupSummaryFromSnapshot` (949),
`readControlGroup` (2083) in `controlViews.ts` (2,882 lines).

**Honest bound:** the read path is already linear, so this buys a smaller constant and one shared fact set, **not a
multiple**. It also touches ~2,900 lines of read model and needs one golden per projection. It is the right second
slice for maintainability, the wrong one to expect a 100× from.

### C. Orca — the operation surface (S1 remainder) and the Web mirror (S3)

- **2c landed**; descriptor is `src/panel/operations.ts` (5,386 lines, 97 verbs), the CLI rows project from it.
  Remaining mirrors the master design's C1 names and 2c/2f did **not** fold: the `REGISTRY` read rows (36) and local
  rows (45) in `src/commands/domains/*` (5,181 lines total across 17 files) and `commandScope.ts`.
- **S3 mirror, measured now:** `web/src/controlTypes.ts` is 1,747 lines, 247 exports; **72 exports (≈329 lines) have no
  importer anywhere** in `web/src`, `web/tests` or `tests` (script in this session: import-scan over 455 files). That
  is a *dead-representation* slice with no behavioural risk — the first honest cut at the mirror. The remaining ~175
  used types are the real S3 problem (per-type delta, not `z.infer` wholesale; the master design's C2 stands).

### D. ccloop — the writers (format already qualified, not switched)

`grep -c 'writeFile(' src/` = 87; `writeRunState` has **6** call sites, all funnelled through
`src/controller/ownedRunStateWriter.ts`; `appendEvent` has 49. The event-log + snapshot format is qualified
(#654/#655, `2026-12-05-ccloop-format-reader.md`) but no writer defaults to it. `src/persistence/fileStore.ts` is 2,030
lines. This is **writer switching**, not a new design — and the handoff records that it waits behind Orca's work.

### E. ccmem — intake slice 2

`scripts/lib/` 18,208 lines, `scripts/daemon/` 5,825. #656 slice 1 (atomic lock takeover + epoch fence) is landed;
`consumeOwnedWrite` has **no production caller** (`grep -rn consumeOwnedWrite scripts/` → the definition only). Slice 2
(spool intake, same-transaction receipt, dedupe, ordering) is designed in
`2026-12-04-ccmem-durable-intake-design.md` and not started.

### F. SyncSkill — transport batching

`src/index.ts` 4,300 lines, `src/source.ts` 2,875, `src/core/sync_engine.ts` 1,563, `src/core/transport.ts` 1,194;
60 spawn/exec sites; 8 hashing sites. The measured hot path is "9 ssh + 2N per skill". This is the least-started of the
four programs and has no blocking dependency on Orca.

### G. What each slice can and cannot claim

| Slice | Provable mass | Proves itself by | Cannot claim |
|---|---|---|---|
| S5 engine retirement | ~1.4k src + ~3.8k test | caller inventory + recovery matrix on the driver harness + ledger | a speedup (the path has no production traffic) |
| S4 read facts | constant only | frozen golden per projection + parse/SQL budget arms | any 100× |
| S3 dead-type cut | ≈329 lines, 0 behaviour | import scan + build + web tests | the mirror is gone (175 types remain) |
| ccloop writers | write path, barrier count | mixed-reader qualification + A→B→A | collect-cursor latency (already measured) |
| ccmem intake | hook write loss | same-transaction receipt, drain | a single-writer claim (slice 2 only) |
| SyncSkill batching | spawn/exchange counts | measured counts on frozen inputs | manifest/publication correctness (already qualified) |

**Why "half" is still not reachable** (unchanged from C6): Orca src is 115,771 lines at `26f9af4b`
(`find src -name '*.ts' | xargs wc -l`). S5 (1.4k) + S4's constant + S3's 329 + the ccloop/ccmem/SyncSkill programs, all
summed, do not approach half of Orca alone, let alone four repos. The operator's "目标不是强制" is the ruling; this
section names the largest remaining masses instead of a percentage.

### §9.3 Correction (2026-12-07, same session) — the Web mirror's dead mass is 3 types, not 72

The C row above was written from a direct-import scan (an export whose name is never directly imported). That scan is
true as stated and misleading as a size: most of those 72 names are referenced **by other exported types in the same
file**, so they are part of live shapes. A transitive instrument (TypeScript compiler API; roots = every name imported
from `controlTypes` anywhere in `web/src`, `web/tests`, `tests`; closure over intra-file identifier references) reports:

```
exports 240; roots 187; live 237; dead 3
ScheduleSetPayloadV1
ScheduleFromGroupPayloadV1
PlanLibraryImportPayloadV1
```

So S3's "dead type cut" is **3 type declarations, roughly ten lines** — a cleanup, not a slice. The real S3 problem is
unchanged and is the one C2 of §9.1 names: the mirror is 240 live types that deliberately differ from
`webProtocol.ts`'s, and the work is deriving the per-type delta, which is neither mechanical nor free.

Consequence for the slice order: **S3 is not a quick win and should not be scheduled as one.** The dead three can ride
along with any later S3 work. This correction supersedes the C row's "≈329 lines / first honest cut" sentence.

## §9.4 Two of §9.3's open slices, decided with a measurement (2026-12-08)

The operator asked for a recommendation, not a menu, on the two items §9.3 leaves open (the ccloop writer switch and
S4's second half). Both answers are "do not do this as scoped", and each has a measurement rather than a preference
behind it. Full command and output: `docs/research/2026-12-08-ccloop-write-cost-at-equal-durability.mjs` and
`docs/research/2026-12-05-open-membership-read-benchmark.mts`.

### D. ccloop writer switch — the headline number compares two different durability levels

The §5 row quoted "single append SQLite 0.14 ms vs file 22–27 ms (file includes fsync)". Measured now, at the same
durability each arm actually has (`node docs/research/2026-12-08-ccloop-write-cost-at-equal-durability.mjs`, Node
v24.22.3, load 173):

| shape | p50 | p95 |
|---|---:|---:|
| file `writeFile`+`rename`, no fsync (today's `writeRunState`) | 0.20–0.27 ms | 0.66–1.49 ms |
| file append, no fsync (today's `appendEvent`) | 0.04–0.05 ms | 0.38–1.77 ms |
| SQLite one-event txn, DELETE+NORMAL | 0.37–0.39 ms | 1.0–1.8 ms |
| SQLite one-event txn, WAL+FULL | 0.09–0.10 ms | 0.18–0.21 ms |

`src/persistence/fileStore.ts` has **zero fsync calls** (its own comment says so), so the repository's current writers
buy visibility, not durability. Compare like with like and the SQLite candidate is **not faster than the file write it
would replace** unless it is given a durability level the file writer does not have — which is a durability decision,
not a speed one, and one the operator has not made.

Decision: **do not switch the default writer in this programme.** What stays on the table, in order of cost:
1. reduce the *number* of whole-state rewrites (`writeRunState` has six call sites, all through
   `ownedRunStateWriter.ts`) — a local, reversible change with its own criteria;
2. if ccloop is ever asked to promise durability across power loss, that is a separate decision with a separate
   measurement (fsync'd file append vs WAL+FULL), and it must name the cost it adds to every phase transition.

The `storageFormat` reader shipped by #654/#655 stays as the seam a future decision would use. It is not activated here.

### B'. S4's second half (`readGroupFacts`) — a maintainability refactor, not a performance slice

Measured at the tip of this round (`node --import tsx scripts/check-read-budgets.mts`): group detail 15 tasks → 102 SQL,
60 → 237 (linear); summary parse count is **8 groups → 8, 32 → 32** (one per group, already shared by the two readers);
health 6 SQL at 2 and at 40 archived groups. The 36,619 ms `all-live-detail` figure is a **bench that reads every group's
detail in one tick**; the Web reads detail for the selected group (`web/src/App.tsx`'s `fetchControlGroup` call sites all
take one `groupId`), and no production caller fans out that way.

So S4's remainder buys a smaller constant and one shared fact set — what §9.3's own "honest bound" says. Against that:
~2,900 lines of read model, one golden per projection, and the correctness surface with the most expensive invariants
(cursor continuity, damage diagnostics, refusal precedence). Ranked against the operator's stated order
(performance > debt > algorithm > maintainability > size), it is the *lowest*-value remaining Orca slice, not the next
one.

Decision: **retire it as a standalone slice.** Extract a fact set only where a *named* consumer needs it later — #646c's
exact terminal counts, or #646d's scoped cursor — and let that consumer's own criteria justify the extraction. This
paragraph is the record, with these numbers as the reason: `docs/superpowers/deletion-ledger.json` accepts only removals
(one of its two rules against paths that are gone), so a slice simply not taken has no shelf there.

### §9.4 Correction appended the same day — where the S1 remainder actually sits

The C row above says the remaining mirrors are "the `REGISTRY` read rows (36) and local rows (45) … and
`commandScope.ts`". Two qualifications, both measured at the tip of this round:

1. **The read and local rows are not a verb mirror.** Nothing routes, tiers or dispatches them; they are read mappings
   (`mapsTo: {kind:"read", paths}`, `src/commands/domains/reads.ts`) and local runners. Folding them into `OPERATIONS`
   would create a descriptor field with one consumer and no derivation — the anti-goal §2 names. What is left of the
   surface is genuinely 97 verbs and is done.
2. **`commandScope.ts` maps a ROUTE to a ledger scope** (§9.1 C1 already says this), and the descriptor's routes now carry
   the same paths. It is a candidate, not a duplicate: its rows would be derived from the descriptor's `routes[]` only if
   a slice also proves the scope *decision* it makes per route. That is a small, self-contained slice with its own
   frozen-scope oracle, not part of S1.

So the honest statement of S1's remaining cost is "one small slice in `commandScope.ts`, plus nothing else", and the
next Orca structural work with real mass is not the operation surface.

### §9.4 E. The membership accelerator, re-measured after it became a production slice (same day)

`node --import tsx docs/research/2026-12-05-open-membership-read-benchmark.mts`, load 30.9, Node v24.22.3. The 20,000-
archived-group cell, which is the only one where the index matters:

| | p50 | p95 | candidate rows | plan |
|---|---:|---:|---:|---|
| live scan (today's route) | 48.90 ms | 62.77 ms | 20,003 | `SCAN g USING INDEX` + correlated subquery |
| verified index | 1.23 ms | 1.47 ms | 3 | `SEARCH m USING COVERING INDEX derived_group_membership_by_kind` |

**≈40×**, unchanged from the 2026-12-07 round, and the CPU figure moves with it (50.8 ms → 1.2 ms per request). The
backfill that makes it readable is 158 bounded turns / 342 ms for 20,003 rows — paid once, by the pump, not per request.
This is still **not** a claim about any Web default: the route the Web polls is `/summary`, and switching it is `#646e`
with its own gates. What the number now buys is that the opt-in is real and measurable in production, not a test fixture.

## §9.5 Step 0 of the 2026-12-08 third round: what the Web's steady poll costs, and the slice it moves to the front

Appended by the 2026-12-08 third-round Orca session (operator: "0 → A → B → C → D, E interleaved; if step 0 shows #646e's
gain is small, move B ahead of A and say why"). Nothing above is edited.

### Measurement

`node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts` (Node v24.22.3, darwin, load ≈6.5, 7 rounds after
2 warm-ups; a real panel app from `tests/panel/fixtures/controlPanel.ts`, one live imported group plus N archived copies of
its body; membership setting off, i.e. today's default). Every figure is the HTTP answer the browser gets.

| route (what the Web calls it for) | N=0 | N=2,000 | N=20,000 | bytes @20k |
|---|---:|---:|---:|---:|
| `/summary` cold (page load, reset, epoch change) | 3.43 ms | 347 ms | **3,345 ms** | 1,460,788 |
| `/summary?sinceChangeSeq` (every 2 s) | 0.63 | 0.53 | 0.61 | 130 |
| `/overview` cold | 2.85 | 60.7 | **576** | 1,040 |
| `/overview?sinceChangeSeq` (every 2 s) | 0.70 | 0.38 | 0.56 | 108 |
| **`/recovery` (every 2 s, no cursor)** | 0.78 | 38.5 | **384** | 97 |
| `/open-groups` cold, live scan | 2.69 | 23.4 | 205 | 798 |
| `/api/chains` (every 5 s) | 0.44 | 0.52 | 0.43 | 12 |

### What it means

1. The incremental poll already made the *summary* and *overview* ticks flat. #646e's remaining gain is the **cold** read
   (3.3 s and 1.46 MB at 20k → the open set), paid on every page load, reconnect and reset. That is real, so the
   conditional jump does **not** fire: A stays first.
2. The steady-state cost that grows with history is **`/recovery`**, which the Web polls every 2 s with no cursor:
   384 ms at 20k archived groups, i.e. ~19% of one core per open tab, doing no useful work on archived rows. Measured
   cause (`src/panel/controlViews.ts`): three full `SELECT … FROM groups` scans that `JSON.parse` every body only to skip
   archived ones (`reviewFixStopRows`, `integrationBlockedRows`, `failedRoundRows`); two `json_extract` scans of all of
   `work_items` (`heldTaskRows`, `ceilingStopRows`); and three `runs WHERE active=1` reads with no index on `active`
   (`terminalRunRows`, `blockedRunRows`/`blockedCallRows`, `unresolvedRunRows`).
3. `/overview` cold walks every group and decodes it to learn it is archived; `/summary` cold pays that walk too because
   it decorates with the overview pass (`controlApi.ts` `readDecoratedSummary`).

### A0 — open-scoped recovery and overview (new slice, ahead of #646c)

**Rule.** One function answers "which groups carry no terminal mark", and every reader that today scans `groups` only to
skip terminal ones asks it instead:

- If the membership projection is installed, verified (`inspectGroupMembership`) and `complete=1`, the answer is
  `facts WHERE membership IN ('open','diagnostic','not-a-card') JOIN groups` **∪ the dirty keys evaluated live** with the
  existing `openMembershipMarkSql`/`openMembershipKind`. This is exact without a clean projection: the update trigger
  deletes a key's fact row in the same statement that enqueues it dirty, so after the backfill completes every current
  group has either a current fact row or a dirty row, never neither; a stale extra fact (the `INSERT OR REPLACE` case the
  cursor-safety design names) is filtered by the primary-key join on `groups`. Cost: O(open + flow + dirty), not O(history).
  It replaces today's all-or-nothing "any dirty key ⇒ live scan", which falls back on every write burst.
- Otherwise (not installed, partial, refused): today's live SQL scan, unchanged.
- Flow groups (`not-a-card`) are included for recovery because the recovery readers never excluded them; the card readers
  (overview, open summary) keep excluding them exactly as now.

**Recovery** keeps every row type, order and text; only the candidate set narrows:
- the three group scans become one read of the candidate set (`json_each` join on `groups`, the original `ORDER BY` kept
  per row type) with the original per-body predicates still applied, so a terminal or unparseable body is skipped by the
  same code as today;
- `heldTaskRows`/`ceilingStopRows` join `work_items` to the candidate set on its `(group_id,id)` primary key;
- `runs WHERE active=1` gains a partial index (`CREATE INDEX IF NOT EXISTS runs_active ON runs(id) WHERE active=1`,
  schema 28 → 29, additive exactly like 27 → 28: an older binary ignores it).

**Overview cold** reads the card candidate set (open + diagnostic + dirty-live, flow excluded) instead of all groups.

**Gate.** The index is read only where the runtime already resolved `openMembershipRead` from the setting at boot (one
decision per boot, shared by `/open-groups`, `/recovery`, `/overview`, `/summary`'s decoration and work-health), so
`setting off → restart` remains the rollback without `exit`.

**Criteria (each seen red by its own mutant in a clone):**
- parity: for a seeded store mixing open, archived, closed, flow parent/child, an invalid body, an invalid mark, a held
  task, a ceiling stop, a blocked integration, a failed round and an active blocked run, `/recovery` and `/overview` are
  byte-equal between the live path and the indexed path, **including while keys are dirty** (mutant: drop the dirty
  overlay → a dirty open group vanishes → red);
- the indexed recovery reads no archived body: count `groups` body reads through a wrapped `prepare` (mutant: restore the
  full scan → red);
- a budget arm in `scripts/check-read-budgets.mts`: recovery SQL/parse counts at 2 and 40 archived groups are equal;
- `runs_active` is used (`EXPLAIN QUERY PLAN` names it) and schema 29 opens on a 28 store and a 28 binary opens a 29 store.

**Expected:** `/recovery` at 20k from 384 ms to the N=0 figure (~1 ms) with the index on; overview cold 576 ms → ~3 ms.
Without the index (setting off), recovery still drops the JS parse of archived bodies only where SQL can pre-filter;
the claim is made for the indexed path only.

### A0' — membership index default on (a separate, later commit)

After A0 lands, the absent setting reads as **on**; an explicit `off` stays off. Reversible by
`orca orchestration set --membership-index off` + restart (and `exit` to drop the objects). It is a default switch, so it
is its own commit with its own criterion (absent → pump installs; explicit off → nothing installed), per the rollout rule
that a default never moves in the same step as the feature.

### Order after this section

A0 → A0' → #646c → #646d → #646e (unchanged ladder) → B (SyncSkill batching) → C (ccmem intake slice 2) → D (ccloop
rewrite count). E (layering) rides along where a slice touches the file.

### §9.5 Correction (same session, after the independent review) — what changed between the text above and the code

An independent reviewer checked §9.5 against the code before implementation. Its findings that changed the slice:

- **The `runs(id) WHERE active=1` index is not used** (`SCAN runs` without ANALYZE; reviewer's EXPLAIN on a 20k-row copy).
  The shipped index is `runs(active) WHERE active=1` (the 27→28 shape). `blockedRunRows`' `active=1 OR json_extract(…)` stayed
  a full scan under any index; it is split into two arms merged by rowid, the second served by a partial index whose WHERE
  repeats the query's terms (`runs_checkpoint_conflict`).
- **"A 28 binary opens a 29 store" was false** (`store.ts` admits only known versions). No schema step: both indexes are
  `CREATE INDEX IF NOT EXISTS` at every writable open (`migrations.ts` `readPathIndexes`). An older binary opens the store
  and ignores them.
- **Same-id `INSERT OR REPLACE` leaves a stale fact AND a dirty key.** The fact side excludes dirty keys, so the live
  verdict wins (`groupMembershipProjection.ts`); criterion `recoveryOpenScope.test.ts` "the dirty verdict wins".
- **Overview cold no longer reports an archived group whose body fails the group schema** (it used to throw before the
  archive check and land in `issues[]`). Recorded as a deliberate representation change: such a group is still named by
  `/summary`'s `unreadable` list and its own detail read; the overview is a view of open work.
- **Classifier versioning (review I3)** is not added: the projection's DDL pins `version=1`, so a classifier change must
  ship a new manifest; recorded here as the rule a later classifier change must follow.
- **A0' (default on) is deferred**: the cursor-safety design §21/§25/§32 require older-distribution and Linux verification
  before any default moves. It is an awaiting-human item, not done this round.
- Recovery is wrapped in `withReadScope` (memo scope). The panel owns the store and reads synchronously on one connection,
  so no other writer interleaves within one request.

Measured after the slice (`node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts`, archived groups now
also carry a work item and a finished run each; `BENCH_INDEX=on|off`), 20,000 archived groups, p50:

| route | before | after, index off | after, index on |
|---|---:|---:|---:|
| `/recovery` (2 s poll) | 384 ms | 206 ms | **1.22 ms** |
| `/overview` cold | 576 ms | 211 ms | **3.97 ms** |
| `/open-groups` cold | 205 ms | 209 ms | 3.95 ms |
| `/summary` cold (V1, unchanged contract) | 3,345 ms | 3,632 ms | 3,929 ms |
| delta polls (summary/overview) | ~0.6 ms | ~0.5 ms | ~0.5 ms |

The `/summary` cold figure is the V1 contract (archived groups included) and is what #646e removes from the Web's path.

## §9.6 #646c/d/e as this round builds them (2026-12-08 third round)

The ladder in `2026-12-05-four-repository-master-design.md` §8 is kept; this section records the concrete decisions.

**What the Web needs terminal groups for (measured by reading `web/src`).** Three places only: the group list's `archived`
and `closed` filter chips (`GroupList.tsx`, no counts are shown on chips), the board's "Show archived" column
(`BoardView.tsx`), and the requirements page's `closed`/`archived` parts (`RequirementsPanel.tsx`). Everything else filters
terminal groups out (`overviewModel.ts`, the `all` chip). A group's detail is read by id (`fetchControlGroup`) and does not
need it in the list.

**#646c disposition.** No Web surface consumes terminal *counts*, so an exact counts projection would be a field with no
reader (the §2 anti-goal). Damage diagnostics for terminal groups are already carried by the history page's
`unreadable[]` with the same reason strings as V1. #646c is therefore satisfied by #646d's pages; if a count is ever shown,
it is computed from the loaded pages or added then with its own parity criterion.

**#646d — history cursor v2.** v1 binds the cursor to `(epoch, changeSeq)`, so any write anywhere resets the walk; under
steady work a walk of 20k terminal groups never finishes. v2 is a keyset `[2, epoch, kind, surface, repoId, lastIdHex]`:
continue strictly after the last *examined* id (BINARY order), bound to the epoch only. Each group is returned at most
once per walk; a group archived or unarchived mid-walk is seen or not according to where the walk is — the usual keyset
contract, stated in the route. An empty page with `nextCursor` is an explicit continuation (scan budget, unchanged).
With the membership projection verified and complete, candidates come from facts `IN ('archived','closed')` ∪ dirty keys
(live verdict), O(page) instead of a 128-row scan budget over all groups. v1 cursor bytes keep v1 semantics (accepted,
reset as before); new pages issue v2.

**#646e — Web default switch.** The 2 s tick reads `/api/control/open-groups?sinceChangeSeq=` instead of `/summary`. The
client keeps open groups and terminal groups in separate maps; the list views read their union (`summaryView`). An
`open-groups` answer with `resetRequired` replaces the *open* map without purging group detail caches (the indexed route
always resets; treating that as a purge would re-mount the panel every tick — the trap `reduceSummary` documents).
`removedGroupIds` leave the open map. Terminal groups are loaded only while a surface asks for them (a React context the
three surfaces register with while their terminal view is active), by walking v2 history pages; the walk re-runs when an
open answer reports `removedGroupIds` (something just became terminal) or the epoch changes. `/summary` and `/groups` keep
V1 for CLI/socket clients (the oracle, unchanged).

**Criteria.** Server: a write storm interleaved with a v2 walk completes and returns every terminal group that stayed
terminal exactly once; v1 cursor bytes still reset; empty-page continuation; indexed and live candidates agree. Web
(jsdom): reducer keeps detail caches across an indexed reset, drops `removedGroupIds`, unions terminal; the terminal
loader runs only while a surface wants it. Real browser (Playwright, isolated state): the list and board show open groups
from the open route, the archived chip loads the archived group, the 2 s poll never requests `/summary`.

### §9.6 Correction (same session, after the independent review) — #646e is not switched; #646d ships alone

The reviewer read `web/src` against §9.6 and found its premise false: **terminal counts are shown** — every group-list chip
carries a count (`GroupList.tsx`, tester #357), the requirements page always renders "Closed (n)" / "Archived (n)" and "none"
when its list is empty, and the board's archived column shows a count. An open-only default therefore either (a) needs an
exact counts projection — the membership facts hold only `(id, membership)`, so per-repository and requirement counts need
new derived columns and their own parity criterion — or (b) needs a person to rule that terminal chips may show no count (or
a count only once loaded). (b) is a product/UX decision, so it is not taken here. The reviewer also found that in indexed
mode `/open-groups` always resets, so `removedGroupIds` is always empty and a client could never learn that something turned
terminal; that several id lookups (card actions such as unarchive, dependency rows, finding owners, lost-command recovery)
read the summary map and would silently skip terminal groups; and that history rows lack `needsYou:false`.

Decision this round: **the Web switch (#646e) is not made**; the uncommitted Web edits were discarded. What ships is #646d:
the history cursor v2 — exactly v1 without the change-sequence binding (`[2, epoch, kind, surface, repoId, rowid, digest]`,
the rowid+digest anchor kept so a corrupt key never enters a URL; only the anchor row being replaced resets). Criteria in
`tests/panel/groupHistoryRead.test.ts`: a 30-group walk with a journal write between every two pages returns each group
exactly once; v1 bytes keep their v1 reset; a real archive elsewhere no longer resets a continuing walk (that criterion was
rewritten from its v1 meaning). Mutants seen red: issuing v1, binding v2 to the change sequence, v1 ignoring it.

Before #646e can be built: the human picks (a) or (b) above; the server computes `removedGroupIds` in both modes when the
cursor is within the retained journal; and every id lookup in the client reads open ∪ terminal or reads the group by id.

## §9.7 The pump pass, measured and narrowed (2026-12-08 third round, second batch)

After A0 the largest history-proportional cost left was not a route but the orchestration pump, which runs on its own.
`node --import tsx docs/research/2026-12-08-pump-pass-cost-vs-history.mts` (archived groups each keep a work item, a
finished run and their orchestration row -- nothing deletes that row), 4,000 archived groups, p50 of 5, before = the
pushed main of the first batch:

| step | before | after, projection off | after, projection on |
|---|---:|---:|---:|
| systemDebugPass | 605 ms | 590 ms | 15.8 ms |
| autoStart | 75 ms | 4.0 ms | 3.9 ms |
| autoResolveIntegrationConflicts | 12.6 ms | 12.6 ms | 0.3 ms |
| autoConfirmUnlimitedPass | 14.8 ms | 14.8 ms | 14.9 ms |
| **one pass** | **708 ms** | 621 ms | **35 ms** |

Shipped (`perf(control): one pump pass no longer reads every group ever made`): autoStart reads unstarted orchestration rows
through a partial index; systemDebug's six candidate scans and the integration-conflict scan are narrowed to unmarked groups
when the projection is read (`unmarkedFilter`, read mode bound per store at boot); the allowance pass reads through a partial
index. Criterion `tests/panel/pumpScanScope.test.ts` by query plan. Still history-proportional and left: autoConfirm's draft
scan (it books an `archived` refusal per archived draft, so it cannot be narrowed without changing that record), and
quotaProbe's `runs` scan (`json_extract … OR … outcome='succeeded'` -- most finished runs match, so a partial index would
hold most of history; it needs a narrower predicate first). Without the projection the pass stays ~0.6 s at 4k: the
default-on decision (A0') is where most of this lands.

Also shipped (`feat(panel): the open read names what left the open set in both modes …`): the two #646e server
prerequisites that need no ruling (removedGroupIds in indexed mode, flow groups never named; history rows needsYou:false).

### §9.7 addendum (same day, third batch) — the driver round

The execution driver's timed round (`executionDriver.ts`) ran seven passes that each parsed every group body. Same bench,
`driver:` steps, 4,000 archived groups, p50: acceptGroups 100 → 0.37 ms and reviewRequirements 25 → 0.31 ms with the
projection read (`unmarkedFilter`; integratePendingGroups narrowed the same way); markGroupsDone 24 → 12.6 ms and
refreshHistoryAcceptance 25 → 12 ms by SQL prefilters (still a scan, now in SQLite only). Four-pass total 174 → 25 ms.
`checksPass` reads its repository ids with one `SELECT DISTINCT`. Left history-proportional: landingWatch and
acceptDeliveries (no archive skip in code, so no superset filter is provable without reading their deeper rules),
integratePendingGroups' `resolving` scan, quotaRest's `installationStreaks` (needs a per-installation materialisation),
autoConfirm's draft scan.

### §9.7 addendum 2 (same day, fourth batch) — the remaining history walks of the driver and pump

Correction to addendum 1's "left history-proportional" list: landingWatch and acceptDeliveries do skip an archived group
in code, unless a check is in flight for it. Same bench, 4,000 archived groups, p50, projection read: watchLandings
112 → 0.85 ms, acceptDeliveries 156 → 0.45 ms, autoConfirmUnlimitedPass 15 → 1.7 ms. `unmarkedFilter(store, alias, also)`
reads the unmarked ids plus the in-flight ids. A terminal mark is always the `archived` field, which `autoConfirmBlocker`
refuses (condition 3), so its candidate scan narrows the same way. integratePendingGroups' `resolving` read uses a new
partial index `groups_integration_resolving` (created at open with the other read-path indexes). Still history-
proportional: quotaRest's `installationStreaks` (needs a per-installation materialisation; a design of its own), and
every SQL-side prefilter scan while the projection is not read (the A0' default).

### §9.7 addendum 3 (same day, fifth batch) — installationStreaks

`installationStreaks` grouped runs with a spread per row (quadratic). Appending in place: 20,000 finished runs
98–164 → 28–30 ms (`docs/research/2026-12-08-quota-streak-cost.mts`; load 11–14). An SQL-side selection (window over
(end time, rowid), handing back only the last success and the quota runs after it) matched the old algorithm on 200
random histories but measured 60 ms, so it was not kept. A history-free answer needs a per-installation materialisation
(last success key and the open quota streak, maintained where a run's outcome is written) — a design of its own.

## §9.8 Design — `installationStreaks` without reading the run history (2026-12-08, sixth batch)

**Problem.** `installationStreaks` (quotaRest.ts) is read by the pump's failover and quota-probe steps. It answers, per
installation, (a) `lastSuccessAt` and (b) the rest of its current quota streak. Today it reads every success or quota run
ever made (28–30 ms at 20,000 runs after addendum 3; linear).

**Semantics to keep (the old algorithm is the oracle).** A run counts when its body is JSON, `agent.agent` is a string and
it is a success (`drive.outcome='succeeded'` or `probeVerdict.verdict='back'`) or a quota failure
(`drive.failureCause.cause='quota'`), or both. Its time `at` is `endedAt` when that is a JSON number, else the latest
`activity.at` of the run, else 0. Per installation the runs are ordered by (`at`, rowid); the last success L is the last
success in that order; the streak is the quota runs after L (all of them when there is none).

**Design.** No new table and no schema version: three partial expression indexes, created at open with
`readPathIndexes` (older binaries ignore them), with every JSON function guarded by `json_valid` so a malformed body can
never fail a write:
- `runs_ok_by_installation ON runs(INST, ENDED) WHERE OK AND INST IS NOT NULL AND ENDED IS NOT NULL`
- `runs_quota_by_installation ON runs(INST, ENDED) WHERE QUOTA AND INST IS NOT NULL AND ENDED IS NOT NULL`
- `runs_streak_undated ON runs(INST) WHERE (OK OR QUOTA) AND INST IS NOT NULL AND ENDED IS NULL`

with `INST`, `ENDED`, `OK`, `QUOTA` fixed SQL texts (`CASE WHEN json_valid(body) ... END`), shared by index and query so
the planner matches them, and queries pinned with `INDEXED BY` (as `groups_with_allowances`). The read:
1. the undated runs U (third index; their `at` from `activity` as today) — normally few: a terminal run gets `endedAt`
   (`activity.ts`), so U is runs in flight or legacy rows;
2. the installations: a skip-scan (recursive CTE over `min(INST) WHERE INST > ?`) of each dated index, plus U's;
3. per installation, the dated last success: `ORDER BY ENDED DESC, rowid DESC LIMIT 1` on the first index; L is the
   larger (`at`, rowid) of it and U's successes;
4. the streak: dated quota runs with (`ENDED`, rowid) > L from the second index in order, merged with U's quota runs
   after L; `detail` read for those rows only.
Cost O(installations × log n + streak + |U|). A run both success and quota sits in both indexes, as in the old order.

**Costs and risks.** Each insert or update of a `runs` body evaluates the index expressions (a few JSON reads of the
body). Measured before landing: per-update overhead on a realistic body; if it is material, the design is dropped.
`INDEXED BY` fails when an index is missing; the indexes are created at every writable open, as with the existing ones.

**Criteria.** (1) Equivalence with the old algorithm (kept verbatim in the test) on random histories: ties in `at`,
undated runs with and without activity, probe verdicts, runs that are both, non-string installations, malformed bodies
(skipped). (2) Query plan: no `SCAN runs` in the read. (3) A mutant per step (tie-break, U merge, L comparison, skip-scan
bound) turns (1) or (2) red.

### §9.8 Independent review disposition (same day)

Review (independent subagent, experiments on SQLite 3.54.1, a copy of the real panel store) approved with changes; all
taken:
1. The texts are fixed with type checks — `INST = CASE WHEN json_valid(body) AND json_type(body,'$.agent.agent')='text'
   THEN json_extract(body,'$.agent.agent') END`; `ENDED = CASE WHEN json_valid(body) AND json_type(body,'$.endedAt') IN
   ('integer','real') THEN json_extract(body,'$.endedAt') END`; `OK`/`QUOTA` wrapped in `coalesce(…,0)`.
2. One deliberate deviation: the old read threw on a malformed body (its prefilter had no `json_valid`); the new one
   skips it. Bodies are `JSON.stringify` output, so it is a test case, not a production path.
3. U (undated) is bounded by the blocked runs, not "few": a quota-blocked task run has no `endedAt` until a retry or
   close settles it (executionDriver.ts `blockRun`; `blocked` is not in `RUN_ENDED_STATES`). The real store had 2 of 66.
4. + 8. **One index**, `runs_streak ON runs(INST, ENDED) WHERE (OK OR QUOTA) AND INST IS NOT NULL`: per installation,
   walk dated rows `ENDED DESC, rowid DESC` until the first success (the rows walked are the streak), read U with
   `ENDED IS NULL` on the same index, merge by (`at`, rowid). Cost O(installations × log n + streak + |U|). The streak
   itself stays read in full (bounded by quota failures since the last success; a rest doubles to 8 h, so a few a day).
5. Criterion 2 reads "no `SCAN runs` without an index".
6. No `INDEXED BY`: a read-only open (`maintenance:"inspect"`) creates no index, and there the planner falls back to a
   scan rather than an error. The plan criterion pins that the writable path uses `runs_streak`.
7. Write cost measured by the reviewer: +18 µs per `runs` update with the one index (11.5 → 30 µs), against 28–30 ms of
   read saved per pass at 20,000 runs; accepted.

### §9.7 addendum 4 (same day, seventh batch) — what the pump and driver still pay per round

Pump-pass bench with the projection read, 4,000 archived groups: every step ≤ 2.1 ms except markGroupsDone (13.5 ms)
and refreshHistoryAcceptance (12.4 ms). markGroupsDone now reads a partial index of exactly its candidates
(`groups_done_candidates`): 0.02 ms, projection or not. refreshHistoryAcceptance is left as it is on purpose: it has no
archived skip — every round it re-proves every local-delivery group's history, done and archived ones included (git ref
reads per group), so that a moved target revokes an acceptance. Bounding it means deciding whether an archived (or
long-done) group's acceptance is still re-proved; that is a product decision, listed for the human.

### §9.7 addendum 5 and the 2026-12-08 human rulings

Rulings (human, session `35a11b41`, 2026-12-08, by option form; each the agent's recommended option unless noted):
1. **A0' default on, after automated verification.** Write the older-binary-opens-newer-store and Linux index/backfill
   checks as repeatable criteria (temporary stores; a container or CI for Linux); when they pass, flip the default; the
   live path stays as the fallback. No manual observation period.
2. **#646e: (a) exact terminal counts by projection** (trigger-maintained like the membership projection), then switch
   the Web to the open-only read by default.
3. **Archived groups' history acceptance is not re-proved** — done in this batch: refreshHistoryAcceptance skips an
   archived group; 12.4 → 0.3 ms at 4,000 archived; the full pump+driver pass 6.8 ms against 6.2 ms with no history.
4. **Release once A0' and #646e have landed**: one `npm run test:full`, one panel reinstall.
5. **SyncSkill real-SSH timing: a tester measures by hand** (not the agent's recommended option, which was a disposable
   host for the agent).

## §9.9 A0' as built — the membership index is on by default (2026-12-08, session `35a11b41`)

Ruling: §9.7 addendum 5, item 1. `membershipIndexSetting` now reads an absent setting as on. An explicit `false` stays
off, and so does an unreadable or schema-refused row: the live read is the safe side. Nothing writes the field to make
it so. The read decision is still made once per boot (`server.ts`) and the writer turn once per pass. Until the backfill
reaches ready, every reader falls back to the live path. The cursor-safety design's release boundaries ("older
distribution and Linux separately before any release default change") were met by the drill
`docs/research/2026-12-08-membership-default-drill.mjs`. Results, arms and residual:
`docs/research/2026-12-08-membership-default-results.md`.
1. The rollback target is the deployed release (944fc9a9), not an arbitrary old tag. It never runs the writer. Its
   writes are recorded as dirty by the database's own triggers. Its GC treats the projection as derived. The candidate
   repairs everything on the next start. The qualified `membership-exit` stays the way to remove the objects; a rollback
   does not need it.
2. Linux was qualified in the existing OrbStack VM (Node 24 and Node 22, store on the VM's own disk). Container or CI
   was not needed.
3. Residual: the rollback build refuses a settings row that carries `membershipIndex`. Don't set the field while a
   build older than `9562c2cd` is the rollback target.
4. Open-route semantics are unchanged: the indexed open read always resets (cursor-safety design). The Web does not
   poll it yet; that switch is #646e (§9.7 addendum 5, item 2).

## §9.10 Round five (2026-12-08, session `67427850`) — what a running system pays, measured

The earlier rounds measured read paths. This round measured the steady cost of the system while it runs, and found the
largest waste outside any read path.

1. **Leaked ccloop workers (fixed, ccloop `fix(control): a failed worker stops its handoff-request watcher and exits`).**
   Eight workers from Orca e2e runs were alive five days later at ~0.5–1% CPU each (66–80 CPU-minutes each). Root cause,
   confirmed on a live one (inspector: one `Timeout`, no other handle; heap snapshot: only the watcher's await at
   `worker.ts:253`): only the settle paths stopped the handoff-request watcher, so a run that threw left it polling, and a
   removed source directory reads as "no request yet". Criterion `tests/control/workerExitOnFailure.test.ts` (real worker
   process; before: alive at 20 s, after: exit 1 in < 1 s).
2. **Steady polls 20/50/50 ms → 250 ms (ccloop `perf(control): a run's three steady file polls wait 250 ms`).** A live
   worker waiting on its agent: 1.65% → 0.15% of a core (`ccloop/docs/research/2026-12-08-worker-idle-cpu.mts`);
   live-ceiling watch 200 → 55 ms and codex live usage 98 → 29 ms CPU per 20 s (`…-poller-cpu.mts`). ~11× on the
   per-run idle cost, the only per-run CPU this system pays while nothing happens.
3. **Orca test suites cannot leak processes any more.** `tests/setup/scopeTmpdir.ts` waits for, kills and names any process
   still carrying the file's temp root (`tests/setup/leakedProcesses.ts`); five shell wait-loops also stop when their root
   goes. The full selection (1,164 files) ran with zero leaks reported.
4. **A main red since `f9aa8361` found and fixed:** `tests/panel/flowMembershipWriters.test.ts` (runs only with
   `ORCA_CCLOOP_BIN`) assumed absent = off; it now stores off, as `e57a2a9a` did for three siblings.
5. **SyncSkill push, real sshd (OrbStack VM, loopback; `docs/research/2026-12-08-syncskill-real-ssh-push.mjs`).**
   Batching (`fdfe1b0` vs `9e3b3f1`): 30 skills 3,300 → 599 ms (multiplex on), 5,778 → 953 ms (off); flat in N.
   Round trips (syncskill spec `2026-12-08-push-round-trips-design.md`, independently reviewed, 14 findings taken;
   current server 9 → 5 calls, fresh 11 → 7): fresh-remote push N=1 558 → 445 ms, N=30 578 → 521 ms (on); 1,065 → 743,
   1,186 → 915 ms (off). The dead `--no-refresh` safety net retired with it (spec §7).
6. **Panel at rest** (`ps` over 30 s, release `c1ffcb59`, 11 groups): RSS ~127 MB, CPU ~0.2%. Not a target at this size.
7. **Test mass** (Orca ~1,500 test files, ~150 lines each, no dominant file): cutting "duplicate tests" needs per-file
   coverage or mutation evidence that a removed criterion's mutants stay red elsewhere (Rule 9); not scheduled until a
   tool computes it. This is the honest limit on "half the tests".

## §9.11 Round six (2026-12-09, session `39dac7db`) — what a person waits for, measured; the largest wait was not in Orca

Earlier rounds measured Orca's read paths (now 1 ms-class) and the runtime's idle cost (§9.10). This round asked a
different question first: **which wait does a person feel most often, and how long is it?** Ranked by frequency × p50
from the person's own data (`~/.claude/ccmem/metrics.jsonl`, 7 days to 2026-12-09):

| wait | per week | p50 | p90 | p99 | person-time / week |
|---|---:|---:|---:|---:|---:|
| ccmem `prompt-submit` hook (every prompt, every agent) | 3,471 | 807 ms | 1,709 | 3,172 | ≈ 47 min |
| ccmem `session-start` + `stop` | 2,245 | ≈ 230 ms | ≈ 600 | ≈ 1,800 | ≈ 9 min |
| Orca CLI cold start (`orca --help` / `orca status`, load ≈ 8) | agent-driven | 180 / 440 ms | | | not a person's wait |

(`ms_total` starts at `hook.mjs`'s first line; node's own ~30 ms start is on top.) So the first performance slice of this
round is in ccmem, not Orca. Profile of one prompt on a `.backup` copy of the real store: the vector read (11,240 rows ×
4 KiB, decoded every prompt), a quadratic stable-section fill, module loading, the `git` spawn for the project key —
nearly all work a warm process does once.

### What landed (ccmem spec `2026-12-09-warm-hook-service-design.md`, independently reviewed, 11 findings taken)

1. **Warm hook service** (ccmem): the daemon runs the hooks in a worker thread over a `0600` Unix socket; the hook is a
   thin client that runs inline whenever the service is absent, refuses (code changed on disk, root, cwd unreadable to
   a launchd agent) or does not say `ready` within 100 ms. A two-step `ready`/`go` handshake means a prompt is never
   handled twice; after `go` a lost connection gives the empty context a budget expiry gives today. Requests run with
   the client's environment and return its stderr. Off by default in the slice that adds it; on in a separate commit.
2. **Resident vector index**, exactly the scan's answer: only vectors are cached; eligibility is read from the store on
   every query; refresh is an exact SQL-side diff of `(id, updated_at)` in a connection-private TEMP table (no schema
   change, so no `admin migrate` and no frozen hooks). Criterion: bit-identical top-k and cosines through inserts,
   re-embeds, eligibility flips that skip `updated_at`, deletions, a day-long clock step, two writes in one ms.
3. **Stable section fill O(n) instead of O(n²)**: running byte sums replace re-rendering the section per candidate;
   the old implementation is the test oracle (400 random rounds incl. CJK, emoji, trailing whitespace, oversized rows).
   This one also speeds the inline hook.

Numbers (bench `ccmem/docs/research/2026-12-09-warm-hook-bench.mjs`, 110 real prompts, two copies of the real store,
real ollama embeddings; equality of stdout and context-file bytes per prompt): see the as-built note in the ccmem spec.

### Decided without a slice

- **`commandScope.ts` stays.** 58 lines; it is the CLI-side, async mirror of the descriptor's route targets, and the
  descriptor's `target()` needs a store the CLI does not have. Folding it needs a remote-store adaptor — a new abstraction
  for 58 lines (Rule 2). Closed.
- **The ccmem LIKE fallback** (~33 ms on CJK prompts, `LOWER(content) LIKE` over every row) needs a trigram FTS index —
  a schema migration, so a human `admin migrate`. Listed, not scheduled.
- **The project-key `git` spawn** (~21 ms) is exact only if every config file git reads is tracked; a cache that can be
  wrong files memories under the wrong project. Listed, not scheduled.

### Orca: the big import cycle

A research pass (scripts in the session scratchpad; numbers reproduced by `node scripts/check-imports.mjs`) found that
142 of the 197 files in the largest cycle are there only through type edges, and that five symbol moves (≈ 250 lines,
no behaviour change) take the largest SCC 197 → 20. That is also the CLI start-up lever: loading any file of an SCC
loads all of it. As built (`refactor(control): budget owns the commitment ledger writes stopIntent lent it` and four
more, then `chore(imports): lower the import-cycle baseline after the #644 slices`): gate after each slice 197 → 112 → 85
→ 71 → 24 → 20; final `import cycles: 17, 123 files, largest 20, 259 cyclic edges` (was 11 / 252 / 197 / 1,180 — more,
smaller cycles), baseline lowered so a re-added edge fails (shown: re-adding `budget → stopIntent` gives largest 62,
exit 1). Code moved byte for byte. `npm test` on the branch: 494 files, 4,574 passed, 5 skipped (the opt-in ones), 26
deferred to `test:full`, exit 0; build exit 0. Known residual: four new type-only edges through `webServiceTypes.ts`
(it imports `PanelCorrections` from `correctionCommands.ts`); moving that type into the leaf is the next small cut.
Intermediate commits 2–5 fail the gate alone (the baseline moves in the last commit).

## §9.12 Round seven (2026-12-09, session "2026-12-09 round seven")

### B5/B6 — the `PanelCorrections` leaf and the CLI start (branch `refactor/644-cli-start`)

Measured at `8630f83f`/`edcb32b1` against main `f2799e2b`. Tools: a `module.registerHooks` load counter
(`node --import <hook> dist/cli.js <cmd>`) and 15 interleaved before/after runs per command (`/usr/local/bin/node`
v24.13.0, dist built by `tsc -p tsconfig.build.json` in a `git clone --local` of main and in the branch).

1. **B5, `PanelCorrections` moves to the leaf `webServiceTypes.ts`** (type only, no runtime change).
   `node scripts/check-imports.mjs --write`: 17 cycles (17), files in cycles 123 → 121, largest 20 (20), cyclic edges
   259 → 254, boundary violations 1 (1). Baseline lowered in the same commit; only removals in its diff.
2. **Where a CLI start went.** `orca --help` loaded 344 files (dist 266, yaml 72, zod 10): the registry's `schedule`
   rows imported the pure `scheduleIdFor` from `control/schedules/model.ts`, which pulls the flow kernel, flow templates,
   the plan library and yaml. `orca status` / `orca doctor` loaded 735: `service/config.ts` imported `parsePanelArgs`
   from `panel/server.ts`, so `service/command.ts` (status's service check) loaded the panel server and the control
   plane (491 src files through that one module). cli.ts and the registry were already lazy per command; the weight was
   two static imports below them, so the fix is two leaves, not more dynamic imports.
3. **As built:** `control/schedules/scheduleId.ts` (model.ts re-exports it) and `panel/panelArgs.ts` (`PanelOptions`,
   `ControlOptions`, `parsePanelArgs`, `panelArgsWithDefaultProjects`, moved verbatim; server.ts re-exports them).
   Output of `--help`, `help`, `status`, `version` byte-identical before/after.

| command | files loaded before → after | wall p50 before → after | load (uptime 1-min) |
|---|---:|---:|---:|
| `orca --help` | 344 → 190 | 224 → 166 ms (−26%) | 138 → 135 |
| `orca status` | 735 → 215 | 1,099 → 636 ms (−42%) | 135 → 140 |
| `orca version` | 346 → 192 | 411 → 276 ms (−33%) | 140 → 147 |
| `orca doctor` | — → 215 | 1,112 → 625 ms (−44%) | 147 → 158 |

   The machine was at load ≈ 135–158 (other agents' gates), not the ≈ 8 of §9.11's 180 / 440 ms; the interleaving
   makes the before/after ratio fair, the absolute numbers are not comparable with §9.11.
4. **Criterion:** `tests/commands/startupLoadSet.test.ts` spawns `src/cli.ts --help` and an import of
   `src/service/command.ts` under tsx with a load hook and fails if `panel/server.ts`, `control/store.ts`,
   `flow/kernel.ts`, `control/schedules/model.ts` (or yaml, for `--help`) is loaded; caps 200 / 50 src files (180 / 31
   measured, 262 / 491 before). Mutations in a `git clone --local` copy, each seen red: `schedule.ts` importing
   `scheduleIdFor` from `model.js` again → "expected [ 'src/cli.ts', …(262) ] to not include 'src/flow/kernel.ts'";
   `service/config.ts` importing from `panel/server.js` again → "expected [ 'src/service/command.ts', …(491) ] to not
   include 'src/panel/server.ts'"; clone restored (`git diff` / `git diff --cached` 0 / 0 bytes).
5. **Finding:** `tests/service/cliLazyStatus.test.ts` ("orca status loads no control-plane module") was green while
   `orca status` loaded `control/store.js`, `control/webService.js` and `panel/controlApi.js` (all three in the dist load
   list before, none after). Its `vi.mock` throws on load, and status turns a throwing service check into a `fail check:`
   line (captured: `fail check: serviceCheck threw: [vitest] There was an error when mocking a module…`, likewise
   `webBuildCheck` and `serviceCodeCheck`), so the guarded load could never make it red. It now also asserts no
   `threw` in the output; seen red with `service/config.ts` importing from `panel/server.js` again ("expected 'warn
   service-config: the service conf…' not to contain 'threw'"). The new criterion measures loads directly as well.
6. **Second cut (branch `refactor/644-cli-start-2`, `75ef311f`, against main `12a5dbca`).** The registry's read rows
   (`commands/domains/reads.ts`) imported `explainSplitReason` from `control/requirementSplit.ts` and `PanelAnswer` from
   `commands/panelCommand.ts`. Both moved verbatim to leaves, `control/splitReasonMeaning.ts` and
   `commands/panelAnswer.ts`, and the old modules re-export them. Static closure of `commands/run.js` (dist): 179 → 150.
   Loaded files (dist, load hook): `--help` 190 → 161, `status` 215 → 195, `version` 192 → 163. Wall p50 over 21
   interleaved runs at load ≈ 41–48: `--help` 142 → 119 ms (−16%), `version` 234 → 201 ms (−14%), `status` 279 → 273 ms
   (−2%). `--help` output is byte-identical. `status` differs only in the worktree path it names.
   **`driveRecord.ts` was not changed.** A probe in a throwaway clone moved the five names `reads.ts`/`verbs.ts` use into
   a leaf, and `--help` went from 161 to 162 files: `driveRecord.ts` is reached anyway through
   `reads.ts → offPlanWrites → executionSnapshot → fundedAllowance`, so the leaf only adds a file. Only these numbers
   are recorded.
   `startupLoadSet` now also refuses `requirementSplit.ts` and `panelCommand.ts` under `--help`. The caps are tightened
   to 160 (151 measured under tsx) and 35 (31). Mutations in a `git clone --local` copy, each seen red: `reads.ts`
   importing from `requirementSplit.js` again → "expected [ 'src/cli.ts', …(164) ] to not include
   'src/control/requirementSplit.ts'"; importing `PanelAnswer` from `panelCommand.js` again → "…(167) ] to not include
   'src/commands/panelCommand.ts'"; the first mutation with the module assertion deleted → "expected 165 to be less than
   or equal to 160". Clone restored, 0 / 0 bytes.
7. **ccmem hook latency (ccmem warm-hook spec §11, the commands and loads are recorded there).** Four changes:
   - the index is built before the socket opens;
   - lexical reads run while the embedding is in flight;
   - the vector index is a contiguous `Float32Array`, bit-identical to the full scan;
   - stop and session_start also go through the service.

   Measured with interleaved runs at load 80–190, which is why only ratios are fair:

   | path | before | after |
   |---|---:|---:|
   | first prompt | 961 ms | 500 ms |
   | prompt, p50 | 303 / 448 ms | 261 / 421 ms |
   | vector query | 37.5 ms | 30.6 ms |
   | stop | 506 ms (inline) | 323 ms (service) |

   The review fixes include a late `ready` treated as window, and a socket destroyed on go timeout. Live on ccmem main
   since the commit "fix(retrieval): keep extractShortTokens exported for the LIKE-fallback criterion".
8. **The LIKE fallback (ccmem `2026-12-09-trigram-fts-design.md`, plan `2026-12-09-like-fallback.md`).** It now
   compares `content LIKE` with no `lower()` copy and an `id` tie-break. On 110 real prompts: p50 38.6 → 26.7 ms,
   110 of 110 identical; in the round-seven bench, 53.6 → 36.7 ms at load ≈ 100.
   **Correction to §9.11 "Decided without a slice":** "a trigram FTS index … needs a schema migration / `admin migrate`"
   is wrong. `memories_fts` has been a trigram index since migration 024. Using it does not speed this fallback up:
   71% of the tokens are 2-character CJK words. The same correction is ccmem warm-hook spec §12.
9. **Dead code across the four repositories (branches `*/644-dead-code`, merged `--ff-only`).**
   - Orca: 57 unused exports, `src/scheduler/run.ts` and unused locals. Ledger entry `644-r7-dead-code-sweep`,
     evidence in `docs/research/evidence/644-r7-dead-code-*.log`.
   - ccloop: 10 files, −47 lines.
   - ccmem: among others, a chain of 191 unreachable private wrappers in `scripts/lib/feedback.mjs`.
   - syncskill: 13 files.
10. **ccloop was not repinned.** Its change is dead code only, and Orca gains nothing from it.
    ccloop main's `npm test` was red on `savedResultRecovery.native`, `cli.test.ts > parseArgs` and a
    `phasesCompleted` 5 s timeout. A `git clone --local` at the previous main `9f9a032`, run at the same load (≈ 25),
    fails the same files the same way, so these are pre-existing load flakes and not regressions.
11. **The test dedup tool (D8, spec `2026-12-09-test-dedup-tool-design.md`, plan `2026-12-09-test-dedup-tool.md`).**
    Coverage proposes candidates and mutation evidence decides: `k_min = 3`, `M = 12`, and a file that spawns child
    processes counts as partially blind. The spec's §10 has the results:
    - P0: 25 criteria; 10 mutations of the tool itself, each seen red.
    - Probe overhead: +3–14%.
    - Census of the slow files: 53 of 120 partially blind, 67 not blind.
    - Calibration against #660: it reproduces "unique".
    - P1 on `tests/scheduler` (38 files): 4 redundant, 3 unique, 5 no-kill, 2 inconclusive, and `replay` reproduces
      every verdict.

    Only `tests/scheduler/preflight.test.ts` was retired (ledger `644-dedup-p1-scheduler-v5-preflight`). S4, S11 and
    S12 are redundant by the evidence but kept, for the reasons in that spec: S4 is named in a code comment, and S11
    and S12 assert a side effect that no mutation reaches. P1 saved 2.1 s. The gain is in `tests/control` and
    `tests/flow`.
12. **Import cycles after the round** (`node scripts/check-imports.mjs` on main at the commit "Merge branch 'main' into
    design/644-test-dedup"): 17 cycles, 121 files, largest 20, 254 cyclic edges, 1 boundary violation, all at baseline.

## §9.13 Round eight (2026-12-09, branch `design/644-r8-spine`) — the spine remainder, and one correction to §3.3.3

Appended; nothing above is edited. The remainder of the spine is designed in
`2026-12-09-spine-remainder-design.md`, measured at `b7bf4100`. Summary:

- **S3's mechanism is decided.** It is neither a `.d.ts` emit nor a checked-in generated file:
  - `web/src/controlTypes.ts` re-exports the server's own declarations, type-only.
  - The 45 same-name, mutually assignable types were moved in a clone: 1,765 → 1,311 lines, Web typecheck exit 0.
  - In 30 days, 81% of the commits that touched `controlTypes.ts` also touched `webProtocol.ts`.
- **Correction to §3.3.3.** "`web/src` may import only generated types + pure `shared/` values" is replaced by:
  - *value* imports only from `src/shared/` and `src/contracts/`, transitively free of `node:*` (as the gate already
    enforces);
  - *type* imports of server declarations only through `web/src/controlTypes.ts` (a new gate rule in that spec's R8-1).
- **S1 remainder, S4 as a standalone slice, and the `webService.ts` split stay closed, re-measured.** Each has a reopen
  condition. The new structural slice is the driver's primitives moved to a leaf. Its estimate: cyclic files 121 → 112,
  edges 254 → 228.

## §9.14 Round nine (2026-12-09, branch `design/644-r9-plan`) — where the mass and the time are, re-measured; the slice list

Appended; nothing above is edited. Measured on main at the commit "docs(handoff): round eight test-dedup P2 results,
evidence-tool cost, and the env-secret leak (#644)" (after the history rewrite that removed the leaked secret values;
the tree is byte-identical to the pre-rewrite tip), load 8–21 on 10 cores (named per number where it matters). Scripts
and raw outputs: `docs/research/2026-12-09-r9-baseline/`. The operator's priority order for this round: performance >
little technical debt > good algorithms > maintainability > less code; "half" and "100×" stay directions (C6).

### A. Mass (command: `loc.txt`, `dup.mjs` over `git ls-files`, windows of 8 normalised non-trivial lines)

| repo | source files / lines | test files / lines | duplicated lines, source | duplicated lines, tests |
|---|---:|---:|---:|---:|
| Orca | 917 / 160,614 (incl. `web/src` 28.7k, `scripts` 8.7k, `src/control` 60.9k) | 1,602 / 219,992 (excl. 172 archived `.superpowers` copies, 16.3k) | 1.5% | 2.0% |
| ccloop | 155 / 31,091 | 346 / 60,850 | 1.0% | 15.6% |
| ccmem | 146 / 30,800 | 211 / 49,268 | 2.1% | 14.6% |
| SyncSkill | 44 / 19,435 | 134 / 32,543 | 1.8% | 16.0% |

Reading: C6 holds and is now measured for all four repos. Copy-paste is not where the mass is (1–2% of source).
The one textual lever is **test setup boilerplate in ccloop, ccmem and SyncSkill** (15–16% of their test lines, concentrated in
`fileStore.test.ts`, `runLoop.integration.test.ts`, `daemon-loop.test.mjs`, `admin-cron-command.test.mjs`,
`reconciliation-cli.test.ts`, `sync-engine.test.ts`): shared builders would remove roughly 10k lines with no
behaviour change. Orca's tests are 220k lines of mostly distinct criteria; their reduction stays with the mutation tool
(test-dedup spec §15–§16) and the dual-layer rule (§6).

### B. Time: what the test suite spends (the largest repeated cost an agent waits for)

vitest's results cache (`node_modules/.vite/vitest/*/results.json`, 1,135 root files, recorded under the gate's own
parallel load): per-file wall p50 4.7 s, p90 40 s, p99 189 s, summed 320 min; files ≥ 30 s are 208 and carry 73%.
A stratified sample of 30 files (`sample.txt`, quantiles of that distribution, files ≥ 200 s excluded), each run alone
with an in-worker CPU profile (`profSetup.mjs` via `vcfg.mts`; `agg.mjs`, `callers.mjs`): 272 s profiled.

| share | what | where (top callers, `callers-*.out`) |
|---:|---|---|
| 44.2% | idle: waiting on timers, child processes, IO | real ccmem/SyncSkill/ccloop CLIs and poll loops (`ccmemAdapter` 96% idle, `syncskill` 98%) |
| 20.9% | `spawn` (synchronous part) | fixtures: fake ccloop `execute` (12.9 s), `driverHarness` `git` (10.0 s + 3.4 s), `requirementHarness` `git` (5.6 s); production: `snapshot.ts` `git` (6.8 s), `machineIdentity` `ioreg` (5.1 s), `ps` (1.0 s) |
| 10.1% | `fsync` | production: `archive.ts` publish (21.7 s of 27.4 s), service lock (3.6 s), store open (0.9 s) |
| 5.1% | SQLite / store | store creation (DDL of the 118-statement initial schema) |
| 3.3% | `scryptSync` | panel auth fixtures; 48–61% of the files that log in |
| 3.6% | vitest module loading | already cached (`fsModuleCache`) |

Micro-measurements (`storebench.mts`, `ddl.mts`, load ≈ 10–20): `machineIdentity()` 17.5–27.7 ms per call (one `ioreg`
spawn), called twice per store open; `ps -p <self> -o lstart=` 3.9 ms; a fresh control store opens in p50 342 ms
(min 188); the initial schema alone takes 93 ms in a file (82 ms with `synchronous=OFF`, 133 ms in WAL) and 7.7 ms in
memory. One artifact publish costs one file fsync and five directory fsyncs (`archive.ts` `publishOnce`) plus the
SQLite commit (`synchronous=FULL`, rollback journal).

### C. Findings outside the test suite

1. **Leaked ccloop workers, still today.** `ps` shows 34 `worker.js` processes with ppid 1, 0.5–0.6% CPU each (≈ 20% of
   one core in total, continuously): 19 from `ccloop-wt/634-liveness`, 4 from a `liveness-eperm` worktree, **11 from the
   current ccloop main `dist`** (17–18 h old). 33 of the 34 `--source-dir`s no longer exist. All come from ccloop's
   `tests/control/taskResultFixture.ts` (`mkdtemp("/private/tmp/results-task2-")`), outside the scoped temp root that
   Orca's leak guard (§9.10 item 3) covers; ccloop has no such guard. The product defect behind the test leak: a worker
   whose source directory is gone keeps polling forever (round five fixed only the failure path). In production a
   cleaned-up run directory leaves the same orphan.
2. **Every store open spawns `ioreg` twice and `ps` once** (≈ 40–60 ms): `machineIdentity()` in `openControlStore` and
   again in `acquireServiceLock`, and the owner's own start time. Neither value can change within a process. Every CLI
   command that opens the store pays it; so does every test that opens one.
3. **Artifact publication is O(files) in fsyncs.** One content-addressed directory per artifact, each published with
   six fsyncs and its own transaction. A run archive with K files pays ≈ 6K fsyncs plus K commits.
4. **ccmem prompt hook** (159 prompts since the acceptor deploy, `metrics.jsonl`): `ms_total` p50 587 / p90 855 ms;
   `retrieval_embed_ms` p50 368 / p90 538 (prompt clipped to 2,000 characters, bge-m3 over HTTP); everything else
   p50 179 ms (db 32, cosine 30, the rest is the context write and assembly). No 100× exists here while an embedding
   is on the critical path; the options (shorter query text, a smaller model, or injecting the vector result one turn
   late) change retrieval quality and are the operator's call after an offline evaluation.

### D. Slices, in order (each: own worktree, spec section or design note, independent review when it changes a
contract, `npm test` in the touched repo, `--ff-only` into main)

| # | slice | repo | why first | proves itself by |
|---|---|---|---|---|
| R9-1 | worker exits when its source directory is gone; the fixture stops its workers; a ccloop leak guard like Orca's | ccloop | production CPU and correctness; every ccloop test run adds orphans | a criterion that removes a live worker's source dir and sees it exit (< 2 s); the guard names a planted orphan; mutation: drop the exit → red |
| R9-2 | process-memoised `machineIdentity()` and own start time | Orca | ≈ 50 ms on every CLI command and store open; 2 lines of state | spawn count per store open 3 → 0 after the first (counted with `spawnprobe.mjs`); host-mismatch criteria still red-able through the seam |
| R9-3 | test fixtures: template control store per worker (clone the file, rewrite the identity row), template git repos copied instead of re-created, a scrypt cost seam for tests | Orca (tests only, plus one seam) | spawn + fsync + DDL + scrypt are ≈ 40% of the sampled CPU | the 30-file sample re-run: summed CPU and wall before/after at comparable load; production parameters unchanged (a criterion pins N=2^17 in `hashPassword`) |
| R9-4 | batched artifact publication: stage all, fsync files, one rename per artifact, parent directories fsynced once per batch, one transaction | Orca | O(K) → O(1) fsyncs per archive; production latency of every run's settle | crash criteria at each new boundary (same SIGKILL style as the archive's existing ones); fsync count per K-file archive; spec first (changes a durability argument) |
| R9-5 | content-addressed test results: a file's green result is reused when the hash of everything it reads is unchanged | Orca | the only lever with an order of magnitude on `test:full` re-runs | spec first; shares the blindness rule and tree-hash keys with test-dedup §16; a planted change in a transitive import must invalidate |
| R9-6 | flow/kernel import cycle (the next structural slice named in round eight) | Orca | technical debt on the main execution path | `check-imports` baseline lowered; named removed edges |
| R9-7 | test builders for ccloop / ccmem / SyncSkill (§A) | three repos | ≈ 10k lines, no behaviour | per-file test counts unchanged; duplicated-line share from `dup.mjs` |

Not scheduled this round, with the reason: ccmem query-embedding changes (§C.4, needs the operator and a paid
evaluation); ccmem #656 slice 2 (operator: separate session); release and `test:full` (Rule 18: only for a release).

Success criteria for the round as a whole (commands): `node docs/research/2026-12-09-r9-baseline/agg.mjs <profiles>`
over the same 30 files shows spawn + fsync + scrypt + store creation reduced by at least half; `ps -axo ppid,command |
grep -c 'control/worker.js'` stays 0 after a full ccloop `npm test`; `node scripts/check-imports.mjs` exit 0 with a
lower baseline.

### §9.14 Correction (same session) — C.1's leaked workers ran a stale `dist`, not today's code

Another agent's live forensics (SIGUSR1 + inspector on four representative orphans, `getActiveResourcesInfo()` and
`Debugger.getScriptSource`), verified by the controller against `git log` and `dist/build-info.json`: each orphan has only
the handoff-request watcher left (one `Timeout`, 20 ms interval), and the `worker.js` it loaded **lacks** ccloop's
"fix(control): a failed worker stops its handoff-request watcher and exits" (2026-12-08 22:04 +0800). The 11 `ccloop/dist`
orphans started 02:03–02:38 on 2026-12-09, but that `dist` was rebuilt only at 03:26:55Z (11:26 +0800). So C.1's "11 from
the current ccloop main `dist`" is wrong: they ran a `dist` older than its source. The defects that remain, and R9-1's
corrected scope: (a) ccloop tests spawn the built `dist` while the gate never rebuilds it (`scripts/test-affected.mjs`
says so), so a source fix is tested — and leaks — as the old code; (b) cleanup gaps in the tests that start real workers
(unrecorded pids, a never-ending `setInterval` in `testCrashPoint.ts`); (c) the watcher still reads ENOENT as "no request
yet", and the "source removed under a live worker" path has no criterion; (d) no leak guard in ccloop's suite.

### §9.14 Independent review disposition (same session; 18 findings, all read against code or re-measured)

Taken, with what changed:
- **1–3 (measurement).** The in-worker profile measures main-thread *blocked* time, not CPU: an `execFileSync` sample
  spans the child's whole life, `(idle)` includes async children and threadpool fsyncs (the archive's data fsync is
  async), and the 30-file sample under-weights the 30–200 s bands. §B's table is therefore re-labelled here as
  "main-thread blocked time, 30 files, count-spaced" and is not a suite share. Slice effects are now measured by
  `abrun.sh` + `compare.mjs`: each file run alone in the before and after trees, interleaved, with deterministic counts
  (`spawnprobe.mjs`: spawns by executable, `fsyncSync` calls) and the process tree's CPU (`/usr/bin/time`, children
  included). `compare.mjs` exits non-zero unless the drop reaches its threshold and every file is green in both runs.
  Native SQLite fsyncs and DDL are invisible to the probe; the CPU column carries them.
- **4–5 (evidence details).** Corrected: §A's archived-copy exclusion is 75 files / 8.5k lines (1,677 − 1,602;
  228,503 − 219,992), not 172 / 16.3k (that was all tracked `.superpowers` code); `callers-*.out` line numbers are
  vitest-transformed, read them as function names only; the first `spawnprobe.mjs` recorded nothing (vitest kills its
  workers, the exit handler never ran) and is replaced by a per-event version. The 30 standalone runs did overwrite
  their entries in main's vitest results cache; the deferral rule (≥ 30 s) is unaffected for those files' bands.
- **6 (R9-2).** Partly wrong: with the memo, `openControlStore`'s second `machineIdentity()` (inside
  `acquireServiceLock`) is a cache hit, so a one-shot CLI command now pays one `ioreg` per store open, not two; the
  criterion `tests/service/serviceLockMemo.test.ts` counts it. Only a successful read is kept (as built). Merged.
- **7 (xcrun git shim).** Confirmed: `/usr/bin/git --version` 18.4 ms, `xcrun --find git` binary 4.9 ms,
  `/usr/bin/true` 1.8 ms (load ≈ 35). New slice **R9-8**, test side built (`tests/setup/directGit.ts`: a one-link
  directory first on PATH, the same binary the shim runs). The production side (Orca's ~20 and ccloop's git call
  sites) is deferred: it saves ~13 ms per git call, small beside agent time, and touching PATH for agents is a
  contract change.
- **8 (v1 snapshot is O(history + tracked files) per run, still live for recovery/mode runs).** Taken as **R9-9**:
  first measure how many production runs take the v1 path; then route them to v2 or retire v1. Ahead of R9-4.
- **9 (archive hashes before copying; no read-back after its own hash).** Taken into R9-4, before any batching; R9-4's
  claim is corrected to "directory fsyncs and commits batch; the K data fsyncs stay".
- **10 (panel login runs `scryptSync`, 0.3–0.4 s on the event loop).** Taken as **R9-10**: async `crypto.scrypt`, same
  parameters; criterion: a concurrent panel request completes while a login's hash runs.
- **12–13 (criteria).** The round-level `ps | grep -c` criterion is withdrawn (it counts grep itself and the
  operator's live workers); R9-1's guard names workers under the run's own temp root. The `agg.mjs` criterion is
  replaced by `compare.mjs` (exit code).
- **14 (scrypt seam).** The seam stays process-local and test-only (`useTestScryptCost` refuses without `VITEST`;
  never an environment *setting*); added criterion: a hash made at N=1024 never verifies where N=2^17 holds — seen red
  under the mutation "verify with the hash's own N". The suggested constructor injection would thread a dependency
  through `auth.ts`, `accounts/store.ts` and `initialOwner.ts` for a test-only cost; rejected on Rule 2, with the two
  criteria as the guard.
- **15–18.** Taken as written into R9-4, R9-1 (directory identity, negative criterion), R9-5 (key includes node,
  vitest config, ccloop pin, git binary, env allowlist; its main value is sound selection for `npm test`) and R9-7
  (a mutation sample per repo; "≈10k lines" withdrawn — 14.3k duplicated lines counts every copy).
- **11 (ccmem's non-embedding 180 ms; cosine is a linear scan that grows with the pool).** Taken: R9-11 measures the
  non-embedding remainder and `retrieval_cosine_ms` against pool size before any ccmem decision.

Revised order: R9-1 → R9-2 (merged) → R9-8 test side + R9-3 → R9-10 → R9-9 measurement → R9-4 (hash-first, then
batching) → R9-6 → R9-11 → R9-5 → R9-7.

### §9.14 Closed: not to be done (operator ruling 2026-12-09: "不值得做的事情就不做了")

Each was measured; reopen only on the named condition. None has its own issue number unless given.
1. S4 `readGroupFacts` as a standalone slice; S1 remainder (`REGISTRY` read/local rows); `webService.ts` split;
   `commandScope.ts` fold (#644; S4 also under #646). Reads are 1 ms-class at real group counts (§9.13). Reopen: cold
   `/open-groups` p50 > 100 ms or incremental > 10 ms at the operator's real group count.
2. ccmem prompt-hook embedding latency as a performance slice (#644 D9; BM25 CJK ranking evaluated and rejected, paid
   judge, §3.最新 A(f)). Any further cut changes retrieval quality: an operator product decision, not an agent slice.
3. Production-side direct git instead of the xcrun shim (#644 R9-8, ~13 ms per call beside agent minutes); ccmem
   project-key `git` spawn cache (#644 §9.11, ~21 ms, risk of filing memories under the wrong project).
4. Panel idle RSS/CPU (#644 §9.10 item 6: ~127 MB, ~0.2%).
5. "Half the code" as a literal target (#644 C6, §9.14 A: duplicated source lines 1–2% in all four repos).
6. zod 3→4 (Orca + ccloop), SyncSkill Vitest major upgrade: no issue number; not on this line.

### §9.14 R9-9 measured and closed (same session)

The live panel store (`~/.orca/control/panel/control.sqlite`, opened read-only): 66 driver runs, 57 without
`snapshotVersion` — but those are the single-call runs (clarify 19, split 12, requirement-review 9, estimate 4, plus
older task runs). A run archives only when `run.mode === undefined && run.recoveryOf === undefined`
(`executionDriver.ts`, the settle path calling `archiveDriveRun`), so single-call runs never archive at all; the missing
field only says no attempt ref was taken. Every task run since 2026-11-25 that landed work archived v2. The v1 capture
path is therefore reached today only by recovery runs and by an older ccloop without `attemptRef: "v1"`. Its
history-proportional cost is real but off the hot path: **closed**, reopen when v1 archives exceed one per week in the
panel's outbox (`SELECT count(*) FROM outbox WHERE kind='archive'` joined to v1 runs) or a recovery on a large repository
is reported slow. The v1 *reader* stays regardless: stored v1 snapshots must stay verifiable.
What remains of finding 8/9 is R9-4, now for the path every task run takes: `archiveRunV2` still archives each log file
through `archiveFile` (≈ 6 fsyncs, one transaction, a copy and a read-back each; 9 v2 archives held 444 artifacts, up to
60 per run).

## §9.15 Round ten (2026-12-10) — the end state, the remaining ladder, and the production form

Appended; nothing above is edited. The operator's authorization for this round: `allow-push`; "都按你的建议做"; this
round may rewrite any criterion it needs to; paid real runs are allowed; each main change may be merged into `main`
locally (`--ff-only`) and the four repos may be pushed when the work is complete; a spec gets an independent subagent
review, then a plan, then implementation; blocked-on-human items are recorded and left for the next session. The
priority order is unchanged (§9.14): performance > little technical debt > good algorithms > maintainability > less code.
Measured on `main` at the commit that carries the round-nine handoff (tree `6dfe2a9d`), load 3–9 on 10 cores.

### A. State at the round's start (measured today; commands below)

| fact | value | command |
|---|---|---|
| Orca source | 616 `.ts` / 115,576 lines | `find src -name '*.ts' \| wc -l`; `… \| xargs wc -l` |
| Orca tests | 1,322 files / 182,428 lines | `find tests web/tests -name '*.ts' \| …` |
| ccloop / ccmem / syncskill source | 25,701 / 10,814 / 17,815 lines | `find <repo>/src … wc -l` (ccmem: `scripts/lib` + `scripts/daemon`) |
| import gate | 20 cycles / 109 files / largest 20 / 200 cyclic edges; boundary 0; web type graph 91 (cap) | `node scripts/check-imports.mjs` |
| read budgets | summary 8→163 SQL, 32→607; group-body parses 8→8, 32→32; detail 15→102, 60→237; acceptance 15→51 SQL/45 parses, 60→186/180; health flat 6 | `node --import tsx scripts/check-read-budgets.mts` |
| web mirror | `controlTypes.ts` 403 lines, `WEB_ONLY` cap 49; `controlApi.ts` 625 | `wc -l web/src/controlTypes.ts web/src/controlApi.ts` |
| vitest results cache | 1,149 root files; summed 407 min; 228 files ≥ 30 s carry 63%; p50 9 s | `node -e` over `node_modules/.vite/vitest/*/results.json` |
| installed ccloop | build `85d78a9`, pin `f49f748` — the main checkout's `node_modules` predates the pin | `cat node_modules/ccloop/dist/build-info.json`; `git status` |
| live panel | release `5bd15c46`, web bundle stale (sources changed), ccloop mismatch | `orca status` |
| S5 legacy engine | **retired** 2026-12-08 (`eef1d4e2`, `cbbf1e16`); `src/scheduler/run.ts` gone | `git log --oneline -- src/scheduler/run.ts` |
| `readGroupFacts` | still absent (0 hits) | `grep -rn readGroupFacts src tests` |
| ccloop writers | `writeRunState` 5 call sites + the writer itself; 14 mentions inside `ownedRunStateWriter.ts`; `fileStore.ts` 2,030 lines | `grep -rn 'writeRunState(' src/` |
| ccmem intake | `consumeOwnedWrite` definition only (1 hit) | `grep -rn consumeOwnedWrite scripts/` |
| SyncSkill transport | 22 spawn/exec sites; ssh multiplexing (issue 538) and control-path reuse landed | `grep -rn 'spawn\|execFile' src/` |
| release units | Orca has `build-info.json` + `release build/use`; **ccmem and SyncSkill have neither** | `ls ccmem/dist/build-info.json syncskill/dist/build-info.json` |

Three facts change the shape of what is left, against §9.3/§9.14:

1. S5 is done, so the largest single retirement is behind us. What remains is no longer "delete a subsystem"; it is
   *one surface not yet fully derived* (read/local CLI rows), *one writer path not yet narrowed* (ccloop), *one intake
   not yet durable* (ccmem slice 2, operator: separate session), and *one transport not yet batched* (SyncSkill).
2. The read path's per-group parse count is already constant (8→8, 32→32), so S4's remaining value is maintainability,
   not speed. It stays closed as a standalone slice (§9.13, reopen condition unchanged).
3. The largest repeated cost in the whole system is **the test suite**: 407 minutes summed per full run, 63% of it in
   228 slow files. That is what an agent waits for every round; it is where a real order-of-magnitude exists.

### B. The end state, per component

The test for "done": a capability is proven by one criterion, declared once, and no second hand-kept copy of it exists
to drift. That is the same rule §9.1–§9.2 already applied to verbs and reads, extended to the remaining components.

#### B.1 Orca — one surface, one read, one lifecycle

- **Surface (done for writes, open for reads).** 2a–2f landed: `src/panel/operations.ts` (5,391 lines, 97 verbs) is the
  one declaration for writes; routes, dispatch, tiers, CLI write rows, MCP entries and generated references project
  from it; `commandRoutes.ts` holds no path list. What is *not* derived: the **read rows and local rows** in
  `src/commands/domains/*` (5,169 lines total; `reads.ts`, `work.ts`, `verbs.ts`, `flow.ts` are the large ones). They
  are hand-written `CommandDef` rows with positionals, flags, summaries and examples. The end state derives them from
  the same descriptor table (a read descriptor declares its positionals/flags/projection; the handler stays). This is
  S1's remainder — a real debt reduction (one table, not two), not a speedup.
- **Read (closed as a slice).** `readGroupSummary`, `readControlGroup`, `readGroupHistory`, `readControlOverview`,
  `readOpenGroupSummary` remain separate projections over a shared per-request scope. The measure says the cost is
  already per-group constant; extracting `readGroupFacts` buys one shared fact set and ~2,900 lines of simplification,
  which the operator's priority order places below performance and below the remaining surface work. Reopen only on
  the §9.13 conditions.
- **Lifecycle (done).** The production driver is the one path; the legacy round engine and its port are gone; the
  recovery matrix runs on `driverHarness`. Nothing to do.
- **Layering (monotone).** The import gate baseline (20/109/20/200) may only shrink. The next structural extractions
  are the remaining large-cycle members, each naming its removed edges; none is scheduled ahead of performance work.

#### B.2 ccloop — one authoritative log, derived snapshots

The event-log + snapshot format is qualified (#654/#655) and the reader keeps `storageFormat` as the future seam. §9.4
decided **not to switch writers** (equal durability buys no speed: `writeFile+rename` 0.20–0.27 ms vs SQLite 0.37–0.39 ms).
The remaining real work is the one §9.4 named as the precondition: **reduce `writeRunState`'s full-file rewrites**. It
has 5 call sites, all funnelled through `controller/ownedRunStateWriter.ts`; each rewrites the whole run state. The
end state writes a run state when its meaningful fields change, not on every owner hand-off; the ledger of what changed
is the event log it already appends. This is a write-amplification slice, proved by a counter (bytes written per run),
not a storage format change.

#### B.3 ccmem — one writer, durable intake

Slice 1 (atomic lock takeover + epoch fence) is landed; `consumeOwnedWrite` has no production caller. Slice 2 (spool
intake, same-transaction receipt, dedupe, ordering) is designed but the operator has scheduled it for a separate
session, because it cannot be half-shipped. It stays out of this round. What this round may do: verify the live
readout of round nine (R9-11) and leave slice 2 untouched.

#### B.4 SyncSkill — one batched transport

The measured hot path was "9 ssh + 2N per skill"; issue 538 (connection multiplexing) and round five's batching cut it
to 5/7 round trips. What remains is per-skill exchange overhead in `sync_engine.ts` / `source.ts`. The end state syncs
a batch of skills over one multiplexed connection and reuses content hashes, so the count is O(1) connections and
O(changed files) transfers, never O(skills) exchanges. This is a spawn-count slice, proved by a counted criterion on
frozen inputs.

#### B.5 Across the four — one release unit each

Orca is the reference: `build-info.json`, `release build` / `release use` / `store backup`, A→B→A drill. ccmem and
SyncSkill have **neither** `build-info.json` nor a release unit; they are installed by link / global install, so there
is no "previous deployment" to roll back to. §8 already names this as the base-parity item. For a system meant to be
deployed and kept running, that is the largest *production* gap left after the code work.

### C. What remains, measured, and what it is worth

| # | slice | repo | mass | benefit | oracle | verdict |
|---|---|---|---|---|---|---|
| R10-A | content-addressed test results (R9-5) | Orca | scripts only (~1k) | the only order-of-magnitude lever on `npm test` re-runs; makes selection sound | spec first; a planted change in a transitive import must invalidate; a reused green result must be a *green from the same input hash* | do first |
| R10-B | batched artifact publication (R9-4 remainder) | Orca | archive path | O(K) fsyncs → O(1) per archive; every task run's settle | crash criteria at each new boundary; fsync count | after R10-A |
| R10-C | `writeRunState` write amplification | ccloop | 5 call sites + writer | bytes written per run; steady polling already 250 ms | counter of bytes written per run; mutation reintroducing the full rewrite → red | after R10-B |
| R10-D | read/local CLI rows from descriptors (S1 remainder) | Orca | ~5,169 lines of rows | one table, not two; retires cross-list coverage tests | frozen `REGISTRY` snapshot; a dropped positional → red | after R10-C |
| R10-E | SyncSkill batched transport | SyncSkill | `sync_engine`/`source` | spawn/exchange count on frozen inputs | counted criterion; manifest correctness unchanged | after R10-D |
| R10-F | release unit for ccmem and SyncSkill | both | ~200 each | a previous deployment to roll back to; A→B→A | `build-info.json` + `release build/use` + `store backup` + drill | after R10-E |
| R10-G | release the panel (rounds 7–9) | Orca | — | production runs current code | `npm run test:full` green; A→B→A | **first** (cheap, unblocks everything) |

Deliberately **not** in the ladder, with the reason: S4 `readGroupFacts` (closed, §9.13); ccmem intake slice 2 (operator:
separate session); ccmem embedding latency (retrieval-quality decision, §9.14 Closed 2); zod 3→4 (not on this line);
"half the code" (measured as unreachable, §9.14 A).

### D. Performance: where the time actually goes

Only measured numbers, each with the mechanism that could move it. The honest finding is that **production hot paths
are already fast or bounded by something outside our code**; the repeated cost that a person actually waits for every
round is the test suite.

| cost | measured | mechanism | order of magnitude? |
|---|---|---|---|
| test suite (summed) | 407 min / 1,149 files; 228 ≥30 s = 63% | content-addressed reuse: a file's green result is reused when the hash of everything it reads is unchanged (R10-A) | **yes** on re-runs; the first run stays |
| artifact publish | 6 fsyncs × K files + K commits per archive | batch staging, one rename per artifact, parent dir fsync once (R10-B) | ×K on the fsync count |
| ccloop run state | whole-file rewrite per hand-off | write only on meaningful change (R10-C) | bytes per run, not latency |
| SyncSkill push | 5–7 round trips now | one multiplexed connection, hash reuse (R10-E) | spawn count |
| Orca reads | summary 1 ms class; open-group cold p50 37.8 ms | — | none left (closed) |
| Orca CLI start | already cut −16…−44% | — | none left this round |
| ccmem prompt hook | p50 587 ms, 368 of it embedding | retrieval-quality decision | operator's call |
| ccloop collect cursor | NDJSON 0.31 ms @ 10k | — | already range-proportional |

The "100×" is therefore claimed **only** for (a) test-suite re-runs under R10-A, and (b) the fsync count under R10-B.
Everywhere else the round claims a smaller constant or zero, and says so.

### E. The ladder for this round (order and dependencies)

```
R10-G release (test:full → build → backup → release use → restart)   [unblocks a truthful gate]
   │
R10-A spec + plan + implement: content-addressed test results        [the test-time lever]
   │
R10-B batched artifact publication (R9-4 remainder)                  [settle latency]
   │
R10-C ccloop writeRunState amplification                              [write bytes]
   │
R10-D read/local CLI rows from descriptors                           [one surface]
   │
R10-E SyncSkill batched transport                                    [spawn count]
   │
R10-F release unit for ccmem / SyncSkill                             [rollback exists]
```

R10-G first because the gate's own `test:full` must run on the code the panel will report; everything after it is
measured against a truthful baseline. Each slice: own worktree, `npm test` in the touched repo, `--ff-only` into `main`,
its own ledger entry and named mutation. Slices that change a contract carry a spec section and an independent review
before implementation.

### F. The production form (the "industrialised" bar)

What "deployed and kept running" requires, and where the system stands:

- **One release unit per program, with an exercised rollback.** Orca has it; ccmem and SyncSkill do not (R10-F).
- **Health that names the build it loaded.** Orca's `--version`/health carries the built commit; ccmem and SyncSkill must.
- **A single writer per store.** Orca (SQLite + service lock), ccloop (lease + epoch), ccmem slice 1 (epoch fence, with
  slice 2 pending). No second writer path may be introduced silently.
- **Recovery as a tested matrix, not a hope.** Orca's 14 driver crash points and ccloop's lease tests are the model;
  ccmem intake slice 2 and SyncSkill need the same shape before they are called durable.
- **Observability that separates signal from load.** Every bench in this document names its command, its load and its
  commit; `known-load-flakes.md` records what is a flake and why. New criteria follow the same rule.
- **Multi-agent safety.** Persistent writes carry who/when/which-commit (CLAUDE.md Rule 13); handoffs stay bounded.

### G. Success criteria for the round (each executable)

- **Release (R10-G):** `npm run test:full` exit 0 at the release commit; `orca status` shows the new release as
  `service-code` and `web` fresh; the ccloop pin check passes after `npm ci`.
- **R10-A:** a file whose transitive inputs are unchanged is reported as reused (a printed count, not a silent skip); a
  change to one of its transitive imports invalidates it; the key includes node version, vitest config, the ccloop pin
  and the git binary; `npm test` selection and `test:full` share the same hash function.
- **R10-B:** a K-file archive publishes with O(1) directory fsyncs and O(1) commits; each new crash boundary has a
  criterion seen red; the 3 data fsyncs that make a publish durable stay.
- **R10-C:** bytes written to a run state per run drops on a measured scenario; a mutation that restores the full
  rewrite turns the counter criterion red.
- **R10-D:** the generated read/local rows are byte-equal to a frozen `REGISTRY` snapshot; the cross-list coverage test
  retires with the hand rows; a dropped positional → red.
- **R10-E:** a push of N unchanged skills opens O(1) connections; a push of M changed files transfers M; a counted
  criterion on frozen inputs.
- **R10-F:** `ccmem`/`syncskill` each have `build-info.json`, `release build/use`, `store backup`, and an A→B→A drill
  criterion.

### H. Waits for a person (recorded here, carried by the handoff)

The round-nine list still stands: rotate the three secrets; delete the residual temp/worktrees/backups; the two
`branch -D` branches and four Orca branches that refuse `branch -d`; round eight's profile install, paid acceptance,
and the `context-continuations-exhausted` UI presentation. This round adds only what its own work discovers.

### §9.15 Correction (same session, after an independent review) — what §9.15 got wrong, and the ladder it replaces

An independent review re-ran every command in §9.15 and found the section wrong in ways that change the order of work.
The original text is kept verbatim above (Rule 13); this section supersedes its numbers and its ladder.

**Corrected facts.**

- **R10-A is not the per-round lever.** §9.15.A.3 read the 407-minute sum as "what an agent waits for every round".
  It is a root-only sum of independent per-file durations; the per-round changed gate selects ~222 files, and the design
  note itself says reuse "rarely fires" on `npm test` (the selection is the change's shadow) and "the first gate of a
  tree is unchanged". R10-A's value is the **release gate** on a changed tree and a sound answer to "is this file's
  result still valid" — real, but not a per-round order of magnitude. It also omits the 272 `web/tests/*.test.tsx` files
  (37.5k lines): the suite is 1,596 files / 220,193 lines by `*.ts`+`*.tsx`, not 1,322 / 182,428.
- **R10-B's premise is R9-4's before-state.** R9-4 landed batched registration (`captureTree` → one `artifacts` fsync +
  one transaction), and a new artifact now pays one data fsync plus one staged-directory fsync (`publishOnce` C2), so an
  archive costs ≈2K+1 fsyncs and one commit — not "6 fsyncs × K + K commits". The remaining saving is the K staged-dir
  fsyncs (mergeable to one). "O(K)→O(1)" is withdrawn; G's "3 data fsyncs" was wrong (there are K, one per artifact).
  `archiveRunV2` goes through `captureTree`, not `archiveFile` per log file.
- **R10-C's inventory was wrong both ways.** `grep -rn 'writeRunState('` finds **4** call sites (one is a comment in
  `ownedRunStateWriter.ts`): the writer itself, `settleSavedResult.ts` ×2, `settleLostWorker.ts` ×1 — **three bypass the
  writer**, exactly the paths that file already lists as "still open". `runLoop.ts` calls the writer **20** times, not
  5. R10-C must cover the settle paths or exclude them with a reason. It also violates §2 anti-goal 4 (a path not on
  the measured hot list, at the cost of clarity): §9.4 measured `writeRunState` at 0.20–0.27 ms; 20 per run is
  milliseconds. **Demoted**: it is booked as debt, not performance, and it runs last.
- **R10-D's mass was the whole `domains/` directory** (5,169 lines across write rows and handlers too). The read/local
  rows are 24 + 29 rows; their own file mass is ≈300–800 lines. They also carry behaviour closures (`compose` 10,
  `paths` 28, `format` 18), so "a read descriptor declares positionals/flags/projection, the handler stays" needs a
  data/closure boundary defined first. No cross-list coverage test retires for read rows; the sentence is withdrawn.
- **ccmem's source mass** was the top level only (10,814); with `scripts/lib/**` and `scripts/daemon/**` it is ≈24,449
  by `*.mjs` under those two trees. Orca's number is `src` only; the four repos are not on one basis.
- **The vitest-cache distribution is not durable evidence.** The cache is mutable (a round's standalone runs overwrite
  entries) and the measured file was not kept. Any re-use of the figure must copy `results.json` into
  `docs/research/` with the script and label it "sum of independent per-file durations, root-only, not wall clock".
- **R10-E's connection oracle is already green**: issue 538 landed multiplexing (`ControlMaster=auto`), so connections
  are already one per server. The oracle is **ssh process count and round trips** per N-skill push, not connections.
  "22 spawn/exec sites" is 22 matching lines, ~14 call expressions.
- **`orca status`'s ccloop line did not show a mismatch**: it checks the *selected release's* checkout (which pins and
  installs `85d78a9` consistently). The mismatch is source pin `f49f748` vs the running release's `85d78a9`; the
  comparison is `~/.orca/panel/releases/*/package.json` against the main `package.json`.
- **`src/scheduler/run.ts` was deleted in `2b4c5669`** (round seven's dead-code sweep), not in the S5 commits
  (`eef1d4e2`/`cbbf1e16` retired the engine and left `run.ts` as a re-export shim). `6dfe2a9d` is a commit; its tree is
  `da99210e053d…`.
- **`allow-push` is not a standing grant.** CLAUDE.md Rule 15 admits a push only in the session whose message started
  with it (12 h window); recording the grant text in a durable spec invites a later agent to treat it as pre-authorized.
  The correct record is "authorization given in session `<id>` at `<time>`; re-confirm before push".

**The ladder §9.15.E is replaced by this one.** The operator's priority is performance > little debt > good algorithms >
maintainability > less code; §9.15.E put pure debt (R10-D) ahead of performance (R10-E) and the largest production gap
(R10-F) last. This order is by the operator's priority, with the one real dependency (a truthful gate before measuring)
kept:

```
R10-G  release the panel (rounds 7–9)                    [a truthful gate before anything is measured]
R10-A  content-addressed test results (release-gate reuse) [performance of the release loop]
R10-B  K staged-dir fsyncs merged to one per archive       [settle latency; durability re-proved]
R10-E  SyncSkill push spawns / round trips                 [performance: spawn count]
R10-F  release unit + build-named health for ccmem/SyncSkill [deployable: rollback and identity]
R10-C  ccloop writeRunState (4 sites, settle included)     [debt: write bytes, not latency]
R10-D  read/local CLI rows from descriptors                 [debt: one table]
```

R10-B and R10-E swap ahead of F because they are measured performance; R10-F moves ahead of C/D because "deployable and
kept running" is the operator's stated bar and neither ccmem nor SyncSkill can be rolled back today. R10-C and R10-D
are debt and go last, in that order (R10-C is smaller and its scope is now known).

**R10-A's oracle set is the design note's nine, not §9.15.G's two.** A criterion per invalidation: transitive import,
fixture data, `web/dist`, env values, the installed dependency tree, the ccloop binary's bytes; plus blind-not-cacheable,
no-red-recorded, skip reporting, `--force`, per-git-dir storage. §9.15.G's "a reused green must be a green from the same
input hash" was a tautology and is withdrawn.

**R10-F has no "~200 lines".** ccmem has no `dist` (it is a working-tree symlink); a real artifact needs a tree snapshot,
its dependency closure and the daemon plist. SyncSkill has no control store, so `store backup` does not map to it. §F's
"health names the build" and "recovery matrix" requirements get their own oracles in R10-F; a SyncSkill recovery matrix
is a slice of its own if it is wanted.

## §9.16 Round eleven (2026-12-10) — the completion line, the end state, and the ordered remainder

Appended; nothing above is edited. Round ten's §9.15 and its Correction stay verbatim. This section sets the
**completion line** the operator chose and the ladder to it, and it **supersedes** a first draft of itself after two
independent reviews (recorded at the end). Where a first-draft number or claim was wrong, the correction is stated here,
not silently.

### A. Authorization and the operator's rulings

Authorization given in this session (`c6ce913e`, 2026-12-10): a message starting with `allow-push` (12 h window,
re-confirm before any push); "都按你的建议做"; this round may rewrite any criterion it needs to; paid real runs are
allowed; each main change may be merged into `main` locally (`--ff-only`), and the four repos may be pushed after the
work is complete; a spec gets an independent subagent review, then a plan, then implementation; blocked-on-human items
are recorded and left for the next session; if stuck, continue the unblocked parts and report at the end. The priority
order is unchanged (§9.14): performance > little technical debt > good algorithms > maintainability > less code.
**`allow-push` is not carried by this document**; a later agent must re-confirm in its own session.

The operator answered three questions this session, and they decide the shape of what is left:

1. **Completion line:** every capability survives, **+ the performance levers are measured**, **+ every one of the four
   programs has a release unit with an exercised rollback**, **+ ccmem has a durable intake**, **+ structural debt is
   closed to a staged line** (import cycles down to the named clusters, a layer-direction gate, and the dual-layer test
   files adjudicated by the mutation tool).
2. **Work structure: slices first, the gate grows with each slice.** No "move everything into four directories" pass
   (no performance, enormous churn, §2 anti-goal 4). Each slice lands with the one gate rule that pins it; layer rules
   are added once the largest extractions fix the real module sets.
3. **Staged debt, not a hard zero**: retire the largest remaining cycles, let the baseline only shrink, and leave the
   rest a named list with reopen conditions. The dual-layer files are adjudicated per file with a witness, never by size.
4. **ccmem durable intake is in this round**, starting from the design's own narrowing: the first producer is the
   diagnostic `recordWriteHistory` write, and only after the writer-exclusion gate the intake design already requires.

### B. Measured at the round's start (commands; a later agent re-measures, do not cite these as current)

Tree `24104a77`, load 3–9 on 10 cores. First-draft errors are corrected inline (see §H).

| fact | value | command |
|---|---|---|
| Orca `src` | 616 `.ts` / 115,576 lines | `find src -name '*.ts' \| wc -l`; `… \| xargs wc -l` |
| control / panel / flow / commands | 61,008 / 18,825 / 9,392 / 9,193 lines | per-directory `find … wc -l` |
| ccloop source | 25,701 lines | `find ccloop/src -name '*.ts' … wc -l` |
| ccmem source | 24,449 lines | `find ccmem/scripts/{lib,daemon} -name '*.mjs' … wc -l` |
| syncskill source | 17,112 lines (`src`), 17,966 (`src`+`scripts`) | `find syncskill/src … wc -l` |
| test files | 1,476 (`*.test.ts` + `*.test.tsx`) | `find tests web/tests -name '*.test.ts*' \| wc -l` |
| import gate | 20 cycles / 109 files / largest 20 / 200 cyclic edges; boundaries 0; web type graph 91 | `node scripts/check-imports.mjs --json` |
| read budgets | summary 8→8, 32→32 parses; acceptance 51/45 → 186/180; health flat 6 | `node --import tsx scripts/check-read-budgets.mts` |
| empty layer dirs | `src/contracts`, `src/ports` exist and are empty; no four-layer dirs | `ls src/{contracts,ports}` |
| R10-A cacheable share (NEW) | **101 / 1,476 = 6.8%**; blind: 1,127 spawn, 247 non-literal load, 1 computed read | `/tmp` scan over every test file with `notCacheableReason` |
| ccloop `writeRunState` | **4 call sites** (writer `ownedRunStateWriter.ts:185`, `settleSavedResult.ts:73,89`, `settleLostWorker.ts:90`); `runLoop.ts` does not call it | `/usr/bin/grep -rn 'writeRunState(' ccloop/src` |

**The R10-A ceiling, measured (`docs/research/2026-12-10-r10a-ceiling/`).** Across every test file, only 6.8% is
cacheable under R10-A's conservative rule. The block is not the classifier's caution but the code: 76% of files reach a
module that spawns a process (`src/service/serviceLock.ts` alone reaches 495 tests), and a spawned child's inputs cannot
be hashed. So R10-A's reuse is **capped at ~7% of the suite even on a perfect re-run** — it is not the per-round or even
per-release order of magnitude §9.15 claimed. Widening the rule is not a fix; it would cache a green whose inputs it
cannot see. R10-A's real value is the *soundness* of selection (a reused result is provably the same input), and it is
kept for that, not for speed.

**The real cycle clusters (corrected).** SCCs over `imports-baseline.json` (20 components, size > 1): the two named
targets are `flow/kinds/* + flow/params + flow/rerun + flow/kernelBase` (10 files; R9-6 split `kernel.ts` but its
successor `kernelBase` cycle survives) and `control/executionDriver + control/driverHandoff` (2 files). `webService.ts`
appears in **zero** edges and is not a cycle member — the first draft named it wrongly.

### C. The end state

#### C.1 Orca
- **Surface (writes done).** `src/panel/operations.ts` is the one declaration for writes.
- **Reads (closed).** `readGroupFacts` is not extracted; the read path is per-group constant and 1 ms-class (§9.14
  Closed 1). The read/local CLI rows stay hand-written **as a performance item**; retying them to descriptors is pure
  debt and is **not scheduled** (S11-10 withdrawn; see §D).
- **Layering (staged).** Retire the two real clusters above by moving values/rules to leaves, each naming its removed
  edges. Then a **layer-direction gate**: the five named forbidden edges are added to `check-imports.mjs` as module
  sets (the browser-boundary rules already exist). The baseline only shrinks.
- **Tests (staged).** Of 1,476 files, the reducible mass is the files that both import `src` and spawn the CLI; the
  mutation tool adjudicates each with a witness. Completion = every adjudicated file has a mutation-backed verdict
  (merged with a witness, or a recorded reason to keep both halves), not a target count.
- **Test gate (R10-A).** Kept for soundness, not speed (§B). Reuse is reported, never silent.

#### C.2 ccloop
- **One authoritative log** (§9.15.B.2); no storage-format switch (§9.4 stands).
- **Write amplification:** the 4 `writeRunState` call sites all rewrite the whole run state. End state: write when
  meaningful fields change. Oracle: bytes written per run (a counter), not latency.
- **Release unit:** ccloop already ships `dist/build-info.json` and is consumed by exact pin; its rollback is a repin
  to the previous commit. The completion line is satisfied by `build-info.json` + a documented repin drill (the pin is
  the artifact). No new verbs.

#### C.3 ccmem
- **One writer, durable intake.** Slice 1 (lock takeover + epoch fence) is landed; `consumeOwnedWrite` has no
  production caller. Slice 2's first producer is `recordWriteHistory` (diagnostic; the hook returns context
  synchronously and does not read it). Before it may default, the **writer-exclusion gate** (2026-12-05 design) must
  prove no old SessionStart insert, retention DELETE or old CLI still writes the moved tables. `memory_feedback`,
  `session_context`, Stop and the CLI stay off the path until their ordering consumers are proven.
- **Release unit (production gap):** `build-info.json`, a `release build`/`release use` pair over a tree snapshot +
  dependency closure + the daemon plist, `store backup`, and an A→B→A drill on the real daemon.

#### C.4 SyncSkill
- **Transport: done.** Push has batched since 2026-12-08 (`batched-push.test.ts`); pull batched in R10-E
  (`batched-pull.test.ts`). A push of N skills is one rsync + one promote, fallback per skill. Oracle: counted rsync/ssh
  invocations on frozen inputs (already green). **No remaining transport slice** — the first draft's S11-2 was stale.
- **Release unit (production gap):** `build-info.json` is written (R10-F). The rollback drill and a receiver recovery
  matrix are the remaining production work.

### D. The ladder (order, dependencies, oracle per row)

| # | slice | repo | why here | oracle (executable) |
|---|---|---|---|---|
| S11-1 | R10-B: batch the staged-dir fsyncs in a tree capture | Orca | settle latency; 690→558 ms per 60-artifact archive (probe) | a counted criterion: `captureTree` of K files calls `syncFile` K times and `syncDirectory` K+1 times, **all directory fsyncs after all data files are staged and before any rename**; wall clock on the frozen bench drops and every existing crash criterion stays green |
| S11-2 | ccmem release unit + A→B→A drill | ccmem | production: no previous deployment exists today | `build-info.json`; `release build` → `release use A` → `release use B` → `release use A` on the real daemon; `store backup` restores |
| S11-3 | ccmem durable intake, first producer (`recordWriteHistory`) | ccmem | production: no write loss, no hook lock contention | writer-exclusion gate green; crash matrix around admission/apply/commit; same ID different bytes refuses; session order survives restart; daemon-absent = accepted only; drain before rollback |
| S11-4 | layer-direction gate (five named edges) | Orca | pins layering permanently; cheap | `check-imports` exit 0; a reintroduced forbidden edge is red; baseline only shrinks |
| S11-5 | R10-C: `writeRunState` on meaningful change | ccloop | debt: write bytes per run | a counter of bytes per run drops; a mutation restoring the full rewrite turns it red |
| S11-6 | retire the `flow/kinds+kernelBase` (10-file) and `executionDriver/driverHandoff` (2-file) cycles | Orca | debt on the main path | `check-imports` baseline lowered; each extraction names its removed edges; a reintroduced edge is red |
| S11-7 | dual-layer test adjudication | Orca | debt: duplicate evidence | every adjudicated file has a mutation-backed verdict; `npm run test:dedup -- replay --report <file>` exit 0 |
| S11-8 | SyncSkill receiver recovery matrix + rollback drill | SyncSkill | production: rollback and recovery | disconnect-after-promote and disconnect-after-manifest criteria; a prior build is restored |

S11-1 first: measured performance, smallest scope. S11-2/S11-3 are the production gaps and run in ccmem as their own
worktrees. S11-4 is cheap and permanent. S11-6/S11-7 are the largest structural slices and go last by priority.
S11-8 completes the fourth release unit.

**Withdrawn:** R10-D (read/local rows from descriptors). It re-opens §9.14 Closed 1, whose withdrawn cross-list-coverage
sentence was the only thing that made it look free; it is pure debt with no measured cost. Reopen only if the operator
asks for one table over two.

### E. Closed, with reopen conditions (stands alone)

1. S4 `readGroupFacts`; S1's read/local rows as a **performance** item; `webService` split as a **performance** item;
   `commandScope`. Reopen: cold `/open-groups` p50 > 100 ms or > 10 ms incremental at the real group count.
2. ccmem prompt-hook embedding latency as a performance slice. Reopen: an operator product decision after an offline
   evaluation.
3. Production-side direct git instead of the xcrun shim (~13 ms per call). Reopen: a named hot path.
4. Panel idle RSS/CPU. Reopen: the operator reports it.
5. "Half the code" as a literal target (source duplication 1–2%).
6. zod 3→4, SyncSkill Vitest major.
7. ccmem intake beyond the first producer (feedback/session_context/Stop/CLI) — separate slices, each with an ordering
   qualification.
8. R10-A **widening** beyond the conservative rule. Reopen: a way to hash a spawned child's inputs, which would lift the
   brute-force 6.8% ceiling.

### F. What "done" means for #644 (each executable)

- `node scripts/check-imports.mjs` exit 0 with a baseline at or below the round's start; the two named clusters' edges
  named in the diff; the five layer edges enforced.
- `node --import tsx scripts/check-read-budgets.mts` exit 0.
- R10-B: the counted fsync criterion green; wall clock on the frozen bench down; crash criteria green.
- R10-A: the reused count printed on an unchanged tree (no silent reuse); the 6.8% ceiling recorded.
- ccmem: `build-info.json` + A→B→A drill green; intake first producer passes its crash matrix; no write loss under a
  killed daemon; writer-exclusion gate green.
- SyncSkill: receiver recovery matrix green; a prior build restorable.
- ccloop: bytes-per-run counter down; the mutation red.
- Tests: every adjudicated dual-layer file has a verdict.

### G. Independent review of the first draft (recorded; the corrections are §B, §D, §H)

Two independent reviews re-ran every command and found blocking errors in the first draft, all taken:
- §F restated two withdrawn claims ("fsync count constant", "O(1) connections"); withdrawn again and replaced with
  executable forms (§F).
- The named cycle targets were wrong: `webService.ts` is in no cycle; the real clusters are `flow/kinds+kernelBase` (10)
  and `executionDriver/driverHandoff` (2). Corrected (§B, S11-6).
- R10-D re-opened a closed slice and assumed a non-existent frozen snapshot; withdrawn (§D).
- The completion line requires all four release units; the ladder had only ccmem. Added ccloop (pin drill) and SyncSkill
  (receiver drill) (§C.2, S11-8).
- ccmem intake's writer-exclusion prerequisite was missing; added as S11-3's gate (§C.3).
- R10-B's file-layout draft (`artifacts/<id>` a file) was a bad trade: 4 production readers (2 blocking) and 33 test
  sites for ~170 ms per 60 artifacts, and it introduced an empty-directory crash state. Rejected; the shape is the safe
  batch that fsyncs all staged directories after staging and before any rename, which preserves today's crash matrix
  (probe: 690→558 ms per 60 files).
- Several table values did not reproduce and the source bases differed across repos; corrected in §B with the command
  next to each row.
- "runLoop.ts calls the writer 20 times" is **correct** (`grep -c 'writeOwnedRunState(' src/controller/runLoop.ts` = 20; the
  owned wrapper then calls `writeRunState`), while §9.15's "5 call sites" was the error: `writeRunState` has 4 direct call
  sites (writer, `settleSavedResult` ×2, `settleLostWorker` ×1). One review flagged the 20 as wrong; re-measured here, it
  is right — the review meant `runLoop.ts` does not import `writeRunState` directly, which is also true and is the point.

### H. First-draft numbers corrected here

| first draft | corrected |
|---|---|
| Orca src 615 / 115,528 | 616 / 115,576 |
| child_process files 191 | 194 (union of `node:child_process` and bare `child_process` import forms) |
| computed reads 78 (unreproducible command) | dropped; not a cited figure |
| syncskill 17,916 (mixed basis) | 17,112 `src`; 17,966 `src`+`scripts` |
| cycles: `webService` and `executionDriver` | `flow/kinds+kernelBase` (10) and `executionDriver/driverHandoff` (2) |
| R10-A "measure then widen" | measured: 6.8% ceiling; widening unsafe |
| R10-B "O(1) fsyncs / file layout" | safe batch, K+1 fsyncs but concurrent staging; 690→558 ms |
| S11-2 SyncSkill push | already done (2026-12-08); no slice |

## §9.17 Round fourteen (2026-12-10, Orca session `ec0b2db0`) — the end state by authority boundary, the ordered remainder, and what is not worth reworking

Appended; nothing above is edited. §9.16 records the completion line and the round-eleven ladder. This section answers the
operator's question from this session — "what, across Orca / ccloop / ccmem / SyncSkill, should be restructured so the system
stays small, maintainable and fast, and what is no longer worth fine-toothing?" — and it **supersedes two claims above**:
§9.16.B's "100× is capped at ~7%" is a ceiling for the R10-A test-reuse slice, not for the system; and §9.16's reading of
"structure" as file/cycle rearrangement is retired in favour of **authority boundaries**. The operator's ruling this session
(`allow-push`; "都按你的建议做"; "这次批准改写所有必要的判据"; paid real runs allowed) is recorded in the handoff, not here.

### A. The organising idea: authority boundary, not module boundary

A **boundary** in this design is a place where **one component owns a kind of decision and its durable record**, and every
other component reaches it only through an interface that can be described in one paragraph. The four programs already are
four such boundaries; the debt is where a boundary is **crossed for work that does not need the boundary's authority**.

| boundary | owns | must not own | the interface it presents |
|---|---|---|---|
| Orca | orchestration, explicit dependencies, settlement, human gates, decision ledger | running a single task; calling a provider itself; storing memory | `orca <domain> <action>` (CLI v2), operations descriptor, web socket |
| ccloop | one run's execution and its raw evidence (transcripts, proof, artifacts) | scheduling, cross-run state, UI | `ccloop control <method>` over the pinned binary |
| ccmem | memory, its writes, and their durable order | orchestration; calling models on Orca's behalf | `ccmem` CLI / `export --json` |
| SyncSkill | skill versions, source snapshots, delivery to receivers | which skills a run uses (that is the contract) | `syncskill` CLI / receiver protocol |

A **cross-boundary call is justified only when the caller needs the owner's authority for that call** (an attested fact, a
fenced write, a signed artifact). A call that merely *reads a value the caller could have kept*, or *asks the owner to
recompute something the caller already has*, is **debt**: it pays a process, a lock or a round trip for nothing.

The measured heat today, from the round-thirteen trace (one complete Flow, exact pin, fake provider): 120 control calls, 58
`capabilities`, 30 `read-evidence`, 11 `read-task-result-evidence`, 10 `collect`; `capabilities` p50 ≈ 106 ms, sum ≈ 6.45 s
overlapping. `collect`'s own read of a 13-event ledger is ≈ 108 ms cold, and a 10,000-event ledger is ≈ 197 ms — the read is
**not** history-proportional at realistic sizes, so changing the ledger format is not where the time is.

### B. The slices, in order (each row is one plan)

| # | slice | repo | why it is here (not later, not never) | oracle (executable) |
|---|---|---|---|---|
| S14-1 | **The pump reads the agent catalogue only when a run at a boundary resolves roles** | Orca | `refreshAgents()` runs every pump pass (5 s). `deps.agents()` is consumed only by `resolveRoles` at a start and by a `work` step **without** a role; today's read is unconditional. Removing 58-of-120 calls' worth of avoidable probes is the largest single lever the trace shows | a counted criterion: a pump pass with no role-resolving run calls `listAgents` **0** times; one with such a run calls it once; a step carrying an explicit role does not; a catalogue failure still marks open runs' `lastError`; idle CPU of the panel process with 0 open runs drops measurably on a fixed bench |
| S14-2 | **Batched, per-run evidence reads** | Orca × ccloop | After S14-1, the remaining process-per-read cost is the evidence reads (30 + 11). They can be one call per (run, credential) only if each ref keeps its own identity/size/hash check and the manifest/result authority stays separate. **Not** a TTL; **not** a merge of authorities | a counted criterion: one Flow issues ≤ ⌈reads/8⌉ evidence calls with byte-identical payloads; an unknown ref in a batch refuses the batch; the two authority scopes (`evidence`, task-result manifests) are refused when merged; the trace's summed process time drops on the frozen fixture |
| S14-3 | **Qualify, then activate, ccmem durable intake** | ccmem | Production gap: synchronous writes. First producer `recordWriteHistory`. Must first fence old managed/unmanaged entry points (proven-not-possible, not TTL) | writer-exclusion witness: a legacy CLI/wrapper/loaded job cannot write or control the new instance; then admission/apply/commit crash matrix; same-ID-same-bytes idempotent, different bytes refused; cross-session order survives restart; drain before rollback |
| S14-4 | **ccmem / SyncSkill real A→B→A drills** | ccmem, SyncSkill | Completion line requires all four release units exercised. Needs the human's terminal (launchctl / SSH) | `release use A`, `use B`, `use A` on the real daemon / receiver restores the prior build and bytes |
| S14-5 | **Adjudicate the dual-layer tests** | Orca | Debt = duplicate evidence. Per file, with `test:dedup --witness`; no witness ⇒ keep both | every adjudicated file has a witness-backed verdict (`replay --report` exit 0), or a recorded reason |
| S14-6 | **Retire the last large cycles as a by-product of slices, never for the cycle count** | Orca | If a slice has to move a value to a leaf, take the removed edges; otherwise leave them | `check-imports` baseline only shrinks; each extraction names removed edges |
| S14-7 | **Static-cacheable producers (optional, only if measured)** | ccloop | `collect`/`read-evidence` produce pure projections of on-disk state keyed by content. If they stay hot **after** S14-1/S14-2, a **paper certificate** — `capsules` plus `build-info.json` — proves what a resident copy runs. This is a considered option, not a promise; it is the only path to a cold-process "100×", and it is only worth it if S14-2's numbers say process start still dominates | resident and cold executions of the same `collect` **agree byte-for-byte**; artifact hash mismatch ⇒ refuse and fall back; two capsules both work; production rollback = repin to the previous commit |

### C. The end state per repo

- **Orca.** One operations descriptor (already landed). Reads stay hand-written and fast. The pump advances only what is
  pending; catalogue reads ride on the run that needs them. Single-call plumbing (claim, stop, recovery, settlement) is one
  implementation with purpose-specific rules; `webService` splitting is **not** a goal.
- **ccloop.** One authoritative log; mechanical evidence is already `evidence-<sha256>.bin` (content-addressed), so a static
  producer is **already half-built**. Write state only on meaningful change (landed, R10-C). Optional capsule stream above.
- **ccmem.** One writer; hook context delivered synchronously; deferrable writes accepted durably and consumed by the daemon;
  release unit exercised A→B→A.
- **SyncSkill.** Batched transport (landed). One immutable source snapshot per operation **only if** a representative
  multi-target load shows local resolution/hashing dominates; otherwise unchanged. Release unit exercised A→B→A.

### D. What is not worth fine-toothing (stands alone; reopen only on the named trigger)

1. **Cycle count and module-file splits.** `webService.ts` (2.9k lines) and `operations.ts` (5.4k) are large **data or
   routing** files, not entangled logic. Splitting them buys nothing measured. Reopen: a named reader that must load both.
2. **R10-A widening** (test-result reuse beyond the conservative rule). Ceiling 6.8% measured; widening caches a green whose
   inputs it cannot see.
3. **R10-B archive file layout.** Rejected in §9.16 for churn + crash-state cost.
4. **R10-D re-describing read commands.** Closed; pure debt.
5. **ccloop ledger format change.** 13-event read ≈ 108 ms; 10k ≈ 197 ms; not history-proportional here.
6. **ccmem vector-loop micro-optimisation.** Already at ~11.5 ms bit-identical; no result-preserving speedup found.
7. **SyncSkill snapshot store.** Probe shows duplicate work but no end-to-end payload; controller/receiver pairing is the
   real gap.
8. **"Code halved" and "100×" as targets.** Directions only. 100× is pursued only where a named hot path is
   history-proportional or per-item today (S14-1/S14-2, and the optional S14-7), and claimed only with its own bench.

### E. How performance is accepted (not asserted)

Four load states — **idle**, **runnable**, **waiting**, **burst-completion** — each reports end-to-end P50/P95/P99, process-tree
CPU, resident and peak memory, transport bytes, queue depth and state freshness age, on frozen fixtures, against the same
pinned peers. A slice that changes a latency claim must show its bench on both arms; a sum of overlapping calls is not a
latency attribution.

### F. Deletion and test-cost rules

- Delete **parallel implementations** and **duplicate witnesses**, never capability or a supported entry point.
- A test file may be merged or dropped only with a **witness** that proves it caught nothing the survivor caught, or that it is
  fully subsumed; when in doubt, keep both and record why.
- Seams follow one-adapter-is-hypothetical: introduce a seam (a port, an interface) only when something actually varies across
  it, and prefer a **deep module** (small interface, large behaviour) over a shallow pass-through.

### G. Independent review of this section

To be recorded here after review (this round dispatches one reviewer; its findings and their disposition go in §G, not
silently).

### H. Correction after independent review — controlling design for this round

Review of the preceding text returned approve-with-fixes. All six Important findings and the factual corrections are taken:

1. **S14-1 is demand at the actual reader, not a predicate in the pump.** Never duplicate the Flow kernel's readiness,
   holds, rewind or phase logic. Fresh starts resolve declared roles from the current ordered catalogue (scheduled and
   explicit, including a cold panel); a matching replay returns first. Empty roles need no catalogue for this step.
   Roleless `work` reads the default only when its start reaches selection, including a restart/resume with no recorded
   child; named roles use the run's frozen role. Existing child polls, stop delivery, feedback and non-work steps keep
   progressing. A failed demand never uses an old answer; it is reported on the affected run or start, and an actual
   successful list resets the deduplicated catalogue diagnostic. Idle pumps no longer probe the catalogue just to report
   an outage; explicit agent discovery still reports it. Selection freeze, policy checks and ccloop's launch-time checks
   are unchanged; neither a new TTL nor a process-wide catalogue result cache is part of this design.
2. **Attribution first, not highest proven gain.** The R13 58 calls were the whole capabilities bucket. A new isolated
   paired-pin fixture trace split 61 into 56 Flow catalogue calls (including fixture preload), one selection freeze, four
   profile observations. The fixture uses a 50 ms kick cadence and one explicit-role work step. A separate empty panel
   exercised 12 manual pump turns with the same pin, 12 successful catalogue calls (one per turn). These are count
   witnesses, not production savings or a comparison of all optimization levers. Measure active/idle separately and
   count actual calls and unchanged outcomes. Limit any wall-time claim to paired repeated runs at the same cadence and pin.
3. **Withdraw the static collector and capsule certificate in S14-7.** `collect` observes liveness and can publish stop
   proof. File bytes, `build-info.json` and a quiet parity fixture are not an authority certificate. If IPC remains
   material after removing avoidable work, consider transport reuse of individually qualified handlers with fresh checks;
   no cached live `collect`. Require exact loaded runtime identity, lifecycle fencing on repin, independent rights and
   bounded queues/output; no transport commitment or multiplier prediction in this round.
4. **S14-2 is qualified per scope and opportunity, not `ceil(all reads/8)`.** Task-result manifest validation precedes
   the knowledge of its member refs; treat the manifest as a separate dependency. Distinct envelopes, manifest/capsule/
   settlement identities and byte ceilings cannot be combined. Count actual bounded candidate batches and assert
   equivalence of bytes, named refusals, archive ownership and publish/settle order. Another fixture trace saw 30 normal
   reads across two runs, and 11 task-result reads across three manifests in one run (3/4/4). Observing repeated refs or
   shared scopes across time is not evidence that all can be coalesced without waiting or changing behavior.
5. **S14-4 does not replace the ccloop pin rollback drill.** Prove build identity actually loaded on each daemon leg,
   independent of desired plist and pointer; SyncSkill exercise the paired remote controller and receiver again after
   restoring (including auto-deploy on the subsequent operation). The exact ccloop pin build/use/rollback qualification
   stays independent. None of these is claimed complete by the fake supervisor or local receiver witness.
6. **Correct §F's reversed witness.** Deleting a test requires a replayable positive witness that the retained test(s)
   subsume the candidate's kills and contractual coverage. A unique kill or inconclusive outcome keeps it.

Additional corrections: `webService` has policy logic; file size alone is not a reason to split it. The ccloop ledger is
fully read and validated before cursor filtering; the short arm does not justify a writer/format switch or weaker prefix
validation. Reopen on named workloads under the same durability and validation requirements. The linked-worktree cache
path finding stays open. §9.15's two 100× claims were withdrawn, not merely bounded: 6.8% is the observed cache-eligible
file share, not an overall latency ceiling, and safe-batch preserves K+1 directory syncs. The early handoff accurately
stated there was no push grant **at that point**; the later user message explicitly began with `allow-push` and the hook
recognized it, with the user's timing and pin restrictions. It neither renews earlier grants nor authorizes force.

## §9.18 Round fifteen (2026-12-11, Orca session `cf39e14b`) — bound the work before replacing the scheduler

This qualification proposal records the order and retirement criteria under §9.17.H; the authority boundaries and completion line still apply. Implementation, push, and live activation remain separately authorized operations. The operator asked for performance first, then lower debt, sound algorithms, maintainability, and less code. Half the code and 100× are directions, not gates. Separate an implemented change from locally qualified artifacts and from deployed behavior.

1. **Orca driver selection before a new scheduler.** #541 moved most history decoding from JS to SQLite; that still scans history via the `runs` primary-key index. Qualify a single derived partial index on the production candidate predicate first. The paired file-backed baseline query versus rewritten query plus partial index (`DELETE`, `synchronous=FULL`, 20,000 synthetic cleaned history rows, Node 24.22.3/SQLite 3.54.1) measured candidate read p50 23.16→0.050 ms and p95 28.92→0.086 ms. The three-autocommit write bundle p50 was 1.84→1.50 ms and p95 13.38→13.48 ms; this run does not establish a write win. The index took 43.41 ms to build and added one 4 KiB page in this fixture. Command and raw output at this checkpoint: `TMPDIR=/tmp node --no-warnings --import tsx /tmp/644-driver-candidate-probe-cf39e14b.mts /Users/biran/code/skills/orca/Orca`, source product `5a198995` (checkpoint-only tree `0722ce32`), `/tmp/644-driver-candidate-probe-cf39e14b.log`. This is not a whole-driver or production claim. Qualify actual query plan, corruption behavior, supported old writer replay, and restore separately. Do not add a pending queue or rewrite the graph just because a slope existed. A durable wake design reopens only on an attributed successor-deadline, ready backlog, or settlement-queue delay; preserve existing per-lane authority and correctness reconciliation.
2. **ccloop worker lifecycle.** A handoff request cutoff and the end of source ownership are different times. Keep one observer, stop consulting the handoff file once latched/finalized, and retain the source identity through guarded publication and sealing. A late registration must still refuse its prompt without changing a frozen outcome. An ownership check before an awaited multi-file helper is not atomic filesystem fencing. Keep provider-specific behavior, run formats, live collect and stop proofs unchanged. Qualify the exact published S14 pin independently, including rollback; do not bundle unqualified worker changes into it. Any further transport reuse stays conditional on residual IPC measurements and §9.17.H.3.
3. **ccmem supervisor first.** Persist a release intent and distinguish selected files, actual loaded argv and route, and the running instance and owner. No fake supervisor proves the last two facts on real launchd or ensures exclusion of retained legacy entry points. Keep synchronous writes until those facts are independently qualified. Do not ship an unused production recovery module as a way to count a slice. The first post-bootstrap recovery witness must run only on private routes; no intake or schema change follows from passing it.
4. **SyncSkill preflight deferred.** The version that preserves per-target local refusal precedence and real execution-stage re-observation cannot remove local reads/hashing or SSH; it merely skips manifest row construction and reconciliation and would add ordering/compatibility surface. Do not build it as a performance change. Even the provably idempotent outer reconcile is a separate small cleanup, and not worth another slice now. Reopen on representative multi-target latency attribution or a whole obsolete path to retire. Controller/receiver remote disconnection/rollback remains a separate release drill, not a transport redesign.
5. **Retirement is evidence, not a source-line quota.** Record what ceases running and what compatibility shape remains for rollback. Prefer one common implementation only for a common invariant. Do not delete an escape path before a real pairing and rollback exercise; do not keep a second authoritative writer. Use targeted RED/mutation witnesses and the normal repository gates. Deferred: all-suite dedup, broad import/module reshuffles, exact test-count/LOC targets, wider test-reuse eligibility, ledger switch, ccmem cosine micro-optimization, live collect caching, and larger snapshots or resident transports without new evidence.
