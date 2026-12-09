# The spine remainder: what is still hand-kept, what is worth retiring, in what order

Issue #644 · round eight · 2026-12-09 · branch `design/644-r8-spine` · every measurement at `b7bf4100`
(`docs(handoff): Orca round seven — …`) unless a row names another commit. Design only: nothing here is implemented.

This document extends `2026-12-07-four-repository-refactor-master-design.md` (the "master"). It does not rewrite the
master. Where it changes a master decision, it says so here, and master §9.13 points to this document (Rule 13).

The person's direction is unchanged: total optimum, least technical debt, minimal human intervention, production grade,
and every capability kept. "Halve the code" and "100×" are directions, not quotas. The priority order is performance,
then low debt, then good algorithms, then maintainability, then less code.

**No slice in this document claims performance.** Each one is a debt or structure slice. It is ranked by how much hand
duplication or cycle mass it removes with proof, not by line count.

## 1. Measurements (command → result, at `b7bf4100`)

Probe scripts are checked in under `docs/research/2026-12-09-*.cjs`. Their JSON output is
`docs/research/evidence/644-r8-control-types-delta.json`. Typecheck wall times were taken at load average 126 (`uptime`),
so they are not comparable. Only file counts and error counts are used as numbers.

| # | What | Command | Result |
|---|---|---|---|
| M1 | sizes | `wc -l web/src/controlTypes.ts src/control/webProtocol.ts src/panel/controlViews.ts src/control/webService.ts src/control/executionDriver.ts src/panel/operations.ts` | 1,765 / 3,393 / 2,920 / 2,945 / 2,927 / 5,391 |
| M2 | `controlTypes.ts` exports | `grep -c '^export ' web/src/controlTypes.ts` | 247 (240 types, 7 values) |
| M3 | per-type delta against `src/` | `node docs/research/2026-12-09-control-types-delta.cjs "$PWD"` | see §1.1 |
| M4 | importers of `controlTypes` | `grep -rl controlTypes web/src \| wc -l` (same for `web/tests`, `tests`) | 80 / 200 / 6 files |
| M5 | hand-mirror tax: commits touching `controlTypes.ts`, then those that also touch `webProtocol.ts` | `git log --since=2026-11-09 --format=%H -- <file>`, then `comm -12` | 30 days: 151, **123 also touch `webProtocol.ts` (81%)**. Since 2026-09-10: 300 / 238 |
| M6 | compile-time parity bridge | `grep -c '' tests/panel/webParity.test.ts`; named `function …(x: Server…/Web…)` | 455 lines; 91 named bridge functions (more written inline, e.g. the results pair at l.445–448) |
| M7 | Web type graph | `npx tsc --noEmit -p web/tsconfig.json --extendedDiagnostics` | 781 files / 71,692 lines; probe with `import type {GroupViewV1,…} from "../../src/control/webProtocol.js"`: **838 files / 89,353 lines, exit 0** |
| M8 | import gate | `node scripts/check-imports.mjs` | 17 cycles, 121 files, largest 20, 254 cyclic edges; 1 boundary violation (`web/src/GroupFullSuiteWarning.tsx -> src/control/suiteCountEvidenceProtocol.ts`, a value import that ships zod to the browser) |
| M9 | big files in cycles (from `imports-baseline.json`) | edges `from ->` / `-> to` per file | `webService.ts` 0/0, `controlViews.ts` 0/0, `executionDriver.ts` 8 out / 10 in (a 15-file component), `flow/kernel.ts` 8/9 (a 15-file component) |
| M10 | `REGISTRY` rows by kind | `node --import tsx` over `src/commands/registry.ts`'s `REGISTRY` | 207 = verb 126 + read 36 + local 45 |
| M11 | read paths: server templates vs Web literals | `grep -ohE 'app\.(get\|post\|put\|delete)\(…/api/control/…'` over `src/panel/*.ts`, normalised `:x`; same over `web/src/*.ts*` with `${…}` → `:x`; `comm -13` | 66 server / 59 Web. All 18 Web-only literals resolve: descriptor-registered command routes (`operations.ts`), `src/agentTranscript/routes.ts`, or a `${query}` suffix. **No drifted path found.** |
| M12 | read model | `node --import tsx scripts/check-read-budgets.mts` (exit 0); `grep -rn readGroupFacts src \| wc -l` | detail 15→102 / 60→237 SQL; summary 8→163 / 32→607 SQL; body parses 8/32; acceptance 51/186; health 6/6. `readGroupFacts`: 0 |
| M13 | churn over 30 days | `git log --since=2026-11-09 --format=%h -- <file> \| wc -l` | `webProtocol` 180, `controlViews` 157, `controlTypes` 151, `reads.ts` 120, `executionDriver` 88, `webService` 62, `operations.ts` 7 |
| M14 | `webService.ts` | `grep -rn 'webService.js"' src`; method count | one value importer (`panel/controlAssembly.ts`), three type importers; one class, 124 methods; not on the CLI start path (`tests/commands/startupLoadSet.test.ts`) |

### 1.1 `web/src/controlTypes.ts`, type by type (M3)

| Class | Types | Lines | Meaning |
|---|---:|---:|---|
| equal-name | 45 | 477 | a `src/` type with the same name exists, and the two are mutually assignable |
| wider-name | 9 | 376 | the server type is assignable to the Web type, but not the reverse. The Web side makes fields optional: `GroupSummaryV1`, `RunViewV1`, `GroupViewV1`, `WorkItemViewV1`, `RequirementViewV1`, `ControlSummaryV1`, `GroupDecisionsViewV1`, `RepositoryIntegrationV1`, `OverviewV1` |
| equal-structural (candidate) | 101 | 342 | mutually assignable to a server type with another name. The probe reports 104. Three of those match `proposalReopen.ts`'s `Body = Record<string, any>`, which accepts anything, so they are false positives and are counted under "none" |
| none | 80 | 377 | no named server type. Mostly the server builds these inline (`open-groups` in `controlApi.ts:391`, `schedules/views.ts`), so they have no exported name |
| incompatible / generic | 2 / 2 | 10 / 2 | `WorkKind` and `FlowExecutionViewV1` differ from the server. `CheckSourcedV1` and `FlowSourcedV1` are generic |

The master's C2 said the file "is not a mirror". That was true of the names: only 46 are shared. It was not true of the
shapes. The table shows that 155 of the 240 types (1,195 lines) are mutually assignable to, or are strict widenings of,
a server type. The reason recorded for the widenings is in `webParity.test.ts`'s own comments: a field is optional on the
Web "so literal fixtures need no edit". **That is a test-fixture convenience, not a wire requirement.**

Experiments ran in a `git clone --local` of `b7bf4100`, with `node_modules` symlinked. Each replaced declarations with
`import("…").Name` using `docs/research/2026-12-09-control-types-replace.cjs` and then ran `tsc -p web/tsconfig.json`:

| Replaced | `controlTypes.ts` lines | Web typecheck |
|---|---:|---|
| the 45 equal-name | 1,765 → 1,311 | **exit 0**. `check-imports` unchanged (17/121/20/254, boundary 1) |
| + the 101 structural candidates | → 1,005 | exit 2: 30 errors in 11 files, 4 of them in `web/src/RequirementReviewPanel.tsx`. So the candidates need confirming one type at a time |
| the 9 wider only | 1,765 → 1,394 | exit 2: **120 errors, all in 64 `web/tests` files, 0 in `web/src`** |

**Drift mutation, seen red.** In the clone, the server's `runResultsSchema` field `generation` was renamed `generationNo`:

- At `b7bf4100`, the Web typecheck still exits **0**: the Web compiles against its stale copy. The root typecheck goes red
  only inside `webParity.test.ts` (4 errors at l.445–448).
- With the 45 equal-name re-exports applied, the Web typecheck exits **2** at the real consumers:
  `src/TaskResults.tsx:28` and `src/GroupResults.tsx:18`.

The clone was restored afterwards: `git diff` and `git diff --cached` are 0 bytes each.

## 2. The S3 mechanism, decided: neither a generated file nor a `.d.ts` emit

Master §3.1 S3 and §10 left a choice: "a `.d.ts` emit vs a checked-in generated file". Three options were measured or
reasoned:

1. **`.d.ts` emit** (`tsc --emitDeclarationOnly` over a barrel). For `z.infer<typeof s>` the emit keeps `z.infer`
   and the schema's declared `ZodObject<…>` type. The Web would then need zod's types and the whole server declaration
   graph, plus a build step before every Web typecheck. **Rejected.**
2. **A checked-in generated file**, as with `controlCommandPaths.ts` and `--check`. This needs a printer over the
   checker. `typeToString` expands every nested shape inline, so the ~80 nested names the Web uses today would have to be
   re-invented by the generator. It would be a generator, a drift check and a 1–2k-line artifact, all to restate shapes
   the compiler already knows. **Rejected:** it adds a representation to retire one.
3. **Type-only re-export from the server's own declarations.** `controlTypes.ts` keeps its name and its 286 importers
   (M4) do not change. Each moved declaration becomes `export type { X } from "../../src/…"`. **Chosen.** Types vanish at
   build, so the browser bundle cannot change. M7 shows the Web type graph grows by 57 files and still compiles.

The strongest counter-argument (Rule 1) is that this couples the Web *typecheck* to server modules. A server-internal
refactor can then break the Web build, and hovers and errors show expanded zod shapes (the clone's errors print the full
inline type). The answer:

- That coupling is exactly the drift detection the mirror lacked. The mutation above shows it moving from a side-file
  (`webParity`) to the consumer.
- The import gate already draws the runtime line at *value* edges (`scripts/check-imports.mjs`'s `browser-value-import`
  and `browser-node-reach`), and a type-only edge is neither.
- The Web graph's growth gets a deterministic cap (criterion S3a-4), so "the Web typecheck slowly loads the whole server"
  cannot happen silently.

The move is reversible (one revert, no data, no runtime change), so by the Rule 1 ladder the agent decides it.

**Correction to master §3.3.3**, recorded here and pointed to from master §9.13. The rule "`web/src` may import only
generated types + pure `shared/` values" is replaced by: **`web/src` may *value*-import only `src/shared/` and
`src/contracts/`, transitively free of `node:*` (enforced today); it may *type*-import server declarations, and only
through `web/src/controlTypes.ts`** (new criterion S3a-3).

## 3. Slices, in order

Common rules for every slice:

- Mutations run only in a `git clone --local` copy. Restoration is proven by `git diff` / `git diff --cached` byte
  counts, not by eye.
- Every retired test or representation gets a `docs/superpowers/deletion-ledger.json` entry.
- The gate is `npm test` (Rule 18; not the full gate) plus the named commands.
- Expected deltas are estimates from §1. The commit message carries the measured numbers.

### R8-1 · S3a: the 45 equal-name types become re-exports (do first)

- **Retires:** 45 hand declarations (−454 lines, measured), and the `webParity.test.ts` bridge functions whose two sides
  become the same symbol. Those functions reduce to `x => x` and can no longer go red. 14 of the 45 names have named
  bridge functions (28 functions). Inline bridges such as the results pair are counted at implementation.
- **Oracle (master ruling 3):** before the move, copy `web/src/controlTypes.ts` from `main` verbatim to
  `tests/panel/fixtures/controlTypes.frozen.ts` (header: source commit). Add the compile-time file
  `tests/panel/controlTypesFrozen.typecheck.ts`, which checks mutual assignability between `Frozen.X` and the new `X`
  for every moved name. It is generated from the names list once and is not hand-maintained after that. The frozen copy
  and this file are deleted in R8-5, with a ledger entry.
- **Criteria:**
  1. `npm run typecheck`: exit 0. This includes the frozen parity, so a moved type that changed shape is red.
  2. `npx tsc --noEmit -p web/tsconfig.json`: exit 0.
  3. `node scripts/check-imports.mjs`: exit 0. It gains `browser-type-import`: a `web/src` *type* edge into `src/**`
     from any file other than `web/src/controlTypes.ts` is a violation. Baseline 0.
  4. The Web type graph is capped. `--extendedDiagnostics` `Files:` must stay at or below the value measured in the
     slice's commit plus 5%. It is asserted by a small script, `scripts/check-web-type-graph.mjs`, which exits 1 over
     the cap.
  5. **The browser bundle is byte-identical.** The sha256 of every `web/dist/assets/*.js` after
     `npm run build --workspace web` equals `main`'s. Types are erased, so any difference is a defect in the slice.
- **Mutations, each to be seen red:**
  - (a) the `generationNo` rename from §1.1: criterion 2 goes red at `TaskResults.tsx` / `GroupResults.tsx`;
  - (b) one re-export replaced by `Record<string, any>`: criterion 1 goes red in the frozen parity;
  - (c) a `web/src/*.tsx` adds `import type … from "../../src/control/webProtocol.js"`: criterion 3 goes red;
  - (d) a value import of `src/control/*` added to a component: the existing `browser-value-import` goes red.
- **Rollback:** revert the one commit. There is no runtime artifact to roll back, because criterion 5 proves the bundle
  is the same bytes.
- **Cannot claim:** any speedup, or that the mirror is gone. 195 types remain after this slice.

### R8-2 · D1: the driver's primitives move to a leaf `src/control/driverCore.ts`

- **Seam (measured, M9).** Ten modules import from `executionDriver.ts` and sit in its 15-file cycle. Eight of them
  import only primitives:

  | Kind | Names |
  |---|---|
  | functions | `describeError`, `readDriverRun`, `saveDriverRun`, `write`, `blockRun`, `groupStopped`, `savedReport`, `archiveAdmission`, `portFor` |
  | classes and types | `DriverCrash`, `DriverRun`, `DriverContext`, `ExecutionDriverDeps` |

  These live at `executionDriver.ts` l.132–400 and l.1808.

  The other two import more than primitives:
  - `integrationPass.ts` also re-exports `groupRepoId`. That already lives in `dirGroup.ts`.
  - `driverHandoff.ts` imports orchestration as well: `advance`, `stepC`, `collectInto`, `settleLostWorker`,
    `newDrive`, `persistStatus`. That is mutual recursion, not a misplaced primitive, so its edge stays (as `flow/kernel.ts`'s do, §4).

- **What the leaf must also take:** the three types that `ExecutionDriverDeps`/`DriverContext` reference from cycle
  members: `AcceptCheck` (`acceptAttemptDriver.ts:55`), `PostMergeCheck` (`driverLanding.ts:499`) and `MultiPrecheck`
  (`multiLanding.ts:90`). Otherwise the leaf's type edges re-enter the cycle. This is the §9.11 lesson: 142 of 197 files
  sat in that cycle only through type edges.
- **Retires:** nothing is deleted. It is a byte-for-byte move with re-exports from `executionDriver.ts`, the same
  pattern as §9.12. Importers inside the cycle switch to `driverCore.js`. Test importers may keep the re-export.
- **Oracle:**
  1. the `npm test` selection on the moved files' mirror directories (`tests/control`), which is unchanged;
  2. a byte check of the move. `scripts/` gains nothing. The commit records, for each moved declaration,
     `git show main:src/control/executionDriver.ts | sed -n '<range>p' | shasum` equal to the same range in
     `driverCore.ts`, logged to a file.
- **Expected delta:** `node docs/research/2026-12-09-cycle-estimate.cjs src/control/executionDriver.ts
  src/control/driverHandoff.ts` estimates the gate at **cycles 17 → 19, files 121 → 112, cyclic edges 254 → 228,
  largest 20 → 20**. The cycle count rises because the 15-file component splits; files and edges are the measures that
  only shrink. The gate's printed numbers after the move are the claim, and the baseline is lowered in the same commit.
- **Criteria:** `node scripts/check-imports.mjs` exits 0 with the lowered baseline, and `npm test` exits 0.
- **Mutation:** `driverLanding.ts` imports `write` from `./executionDriver.js` again → the gate exits 1 (seen red).
- **Rollback:** revert. No behaviour moves.
- **Cannot claim:** a smaller load set. The panel loads both modules either way.

### R8-3 · S3c: structural candidates and unnamed shapes

- **Scope:**
  - **101 candidates (342 lines).** Each one is confirmed by reading the route that sends it. A name match by
    assignability alone is not proof: the all-at-once experiment gave 30 errors.
  - **80 unnamed shapes (377 lines).** For each, the producing function on the server gets a named export:
    `export type OpenGroupsV1 = …` beside the builder, or `ReturnType<typeof readSchedules>`. Then the Web re-exports it.
- **Batches:** one wire family per commit (results, flows, schedules, plan library, agents, requirement). Each batch
  reuses R8-1's frozen file and criteria 1–5. The frozen-parity file grows by generation from the batch's names list.
- **Retires:** up to ~720 lines of `controlTypes.ts`, and every bridge function in `webParity.test.ts` that becomes an
  identity.
- **Residue:** a type that is genuinely different stays hand-declared, with a one-line reason. Known ones are `WorkKind`,
  `FlowExecutionViewV1` and the two generics.
- **Mutation per batch:** the batch's own rename (a field the batch moved, renamed on the server) → Web typecheck red.
- **Rollback:** revert per batch.

### R8-4 · S3b: the nine widened views become the server's (needs one grant, §6)

- **What it is:** the nine wider types (−371 lines, measured). `web/src` already compiles strict against them. The cost
  is fixture only: **120 type errors in 64 `web/tests` files**, all literals that omit server-required fields.
- **Plan:** give the builders in `web/tests/fixtures/board.ts` (`workItem`, `run`, `view`) and `requirement.ts` the
  missing fields with the server's absent-meaning defaults. These are the same defaults the ~18 `??` normalisations in
  `webParity.test.ts` already encode, such as `blockedReason ?? null` and `continuable ?? false`. Then point the literal
  fixtures at the builders.
- **Assertions:** none change. Only test inputs gain fields.
- **Retires:** the nine declarations and the ~18 normalisations, with the bridge functions they live in.
- **Mutation:** drop one default from a builder → the Web typecheck is red in that fixture's tests.
- **Rollback:** revert.
- **Grant needed:** this edits 64 criterion files. That is within "rewrite criteria", which earlier rounds were granted
  per session (handoff §3, 2026-12-07). This session has no recorded grant, so it waits (§6).

### R8-5 · S3d: value lists, the boundary violation, and the end state

- **Value lists:** the 7 value lists in `controlTypes.ts` and the 5 in `web/src/types.ts` (`WEB_ACTIVITY_KINDS`,
  `WEB_SYSTEM_LABELS`, …) are hand copies kept equal by `webParity`'s runtime `it`s. Each list moves to a
  `src/shared/` leaf that the server and the Web both import. The server module re-exports it, so its callers are
  unchanged. The matching runtime `it` retires.
- **Boundary violation:** `suiteCountEvidenceProtocol.ts` (21 lines; it imports `zod` and two `schema.js` helpers) is
  the one boundary violation. The Web uses its *type* plus a `safeParse`. It is fixed by validating with a shared
  plain-TS guard, or by keeping the zod parse server-side and sending the parsed view. That decision is made in the
  slice. Either way: **boundary baseline 1 → 0**, and a re-added value import → gate exit 1.
- **End-state criterion:** a new test, `tests/panel/controlTypesSurface.test.ts`, parses `controlTypes.ts`. Every
  declared (non-re-exported) type must appear in `WEB_ONLY_TYPES` with a reason string. The list may only shrink.
  - **Mutation:** add a hand `export type Foo = {…}` → red.
- **Deleted at the end:** the frozen copy and its parity file from R8-1, and `webParity.test.ts`'s remaining bridges for
  moved types. Bridges for `web/src/types.ts` (metrics, list rows) stay until that file gets the same treatment, which
  is out of scope here.
- **Expected end state:**
  - `controlTypes.ts` becomes re-exports plus the residue. An estimate of ~300 lines, to be reported as measured.
  - The co-change tax M5 should fall toward 0 for `controlTypes.ts`. Re-measure it 30 days after R8-5 with the same
    command. This is the slice's real outcome metric; it is not a gate.

## 4. Closed by evidence (not scheduled; each with what would reopen it)

**S1 remainder: `REGISTRY` read rows (36) and local rows (45).** The master §9.4 correction stands, re-measured (M10,
M11):

- The rows are not a verb mirror. Nothing routes, tiers or dispatches them.
- Their paths are functions that compose ids, query flags and multi-path reads (`reads.ts`: `run show`'s compose,
  `group show`'s two paths).
- The one duplication they share with the server and the Web is the path *string*, and M11 found no drifted path among
  66 server templates and 59 Web literals.

A shared read-path table would touch ~160 sites to prevent a defect with no recorded instance. Folding the rows into
`OPERATIONS` would add a descriptor field with one consumer. That is the anti-goal: a fifth copy.

**Reopen when** a CLI read or Web fetch hits a renamed route in a real defect. Then do one table that the server, the
CLI and the Web all import, modelled on `src/shared/controlCommandPaths.ts`.

**S4: `readGroupFacts` as a standalone slice.** The master §9.4 B' decision stands, re-measured (M12):

- The budgets are unchanged since that decision: detail is linear, and there is one body parse per group.
- The Web's steady polls are flat after A0/#646e (§9.5–§9.9).
- The defect class S4 would prevent is real: projections that disagree.
  - `git log` shows it four times since 2026-11-13: the brief vs the group view (#230, `d3f38022`); card and run view
    vs the recovery list (`84ee8927`); card and brief (#432, `5b01ce74`); Overview vs Tasks needs-you (follow-up K).
  - Each was fixed by extracting the one fact both sides need. `groupNeedsYou` in `src/panel/controlOverview.ts` is
    the template, pinned by `tests/panel/needsYouParity.test.ts`.
- That per-fact extraction is cheaper than a ~2,900-line reorganisation with four golden corpora. It already works.

**Reopen when** a fifth disagreement appears *and* the fact involved is derived in three or more projections. Then the
slice is the extraction of that fact set:

- **Oracle:** a frozen golden corpus from `main` of `/summary`, `/groups/:id`, `/group-history` and `/overview` bytes
  over the corpus shapes (archived, blocked, requirement, multi-dir).
- **Budget arm:** `check-read-budgets` asserts "fact derivations per group == 1".
- **Mutation:** bypass the shared fact → the budget goes red.

**Splitting `webService.ts`.** M9 and M14:

- It is in no cycle.
- It has one value importer.
- It is off the CLI start path.
- Its churn (62 commits in 30 days) is the lowest of the large files.

Splitting the class by domain would move ~2.4k lines for maintainability alone. Under the stated priority order, with
no measured cost to remove, it is the lowest-value item. **Not scheduled.**

**Reopen when** a measured cost appears:

- a cycle through it;
- a load-set regression (`startupLoadSet` or a new consumer that needs one domain's handlers without the class);
- or a merge-conflict rate on it that a round records.

**`flow/kernel.ts`.** Its 15-file cycle is real. Estimate: `node docs/research/2026-12-09-cycle-estimate.cjs
src/flow/kernel.ts` gives 254 → 222 edges *if every inbound edge went*. But `messages.ts`, `feedback/intake.ts`,
`rerun.ts` and `kinds/clarify.ts` import kernel *behaviour* (`advanceRun`, `applyOutcome`, `startQueued`), which is
the registry's mutual recursion and not a misplaced primitive. Breaking it is dependency inversion (the kinds receive
`advanceRun` through `FlowDeps`), and that is a design change of its own. It is named here as the next structural
candidate after R8-2, and not specified.

## 5. What "half" and "100×" mean for this remainder

Sum of the provable mass, in `src` and `web/src`:

| Slice | Lines |
|---|---:|
| R8-1 | −454 |
| R8-3 | up to −720 |
| R8-4 | −371 |
| R8-5 | ~−50 |
| R8-2 | ±0 |
| **Total** | **≈ −1.6k** |

On the test side, `webParity.test.ts` loses most of its 455 lines and fixtures gain a few dozen.

Against Orca's ~110k `src` lines this is ~1.5%. "Half" is not reachable here without removing capability, as §9.1 C6
already showed.

The real yield is not the line count. Two things are worth more:

- a representation that 81% of its commits had to co-edit by hand (M5) stops existing;
- a 15-file cycle shrinks to its one genuine recursion.

No 100× exists in this remainder. Nothing in it is history-proportional.

## 6. What needs a person

1. **R8-4's grant.** Editing fixtures in 64 `web/tests` files counts as rewriting criteria. Assertions are untouched;
   only inputs gain fields. Earlier rounds granted this per session, and this one has no recorded grant. Everything else
   (R8-1, R8-2, R8-3, R8-5) is reversible and runs without a person.
2. Push and merge stay the person's (Rule 15). This branch is only committed locally.

Nothing else needs a ruling.

- The §2 mechanism and the §3.3.3 correction are reversible design choices, which the ladder assigns to the agent.
- The closures in §4 confirm earlier recorded decisions with fresh numbers and give explicit reopen conditions.

## 7. Order and dependencies

```
R8-1 S3a (45 re-exports, frozen oracle, gate rule, bundle identity)
  ├─ R8-3 S3c (per wire family; needs R8-1's oracle and gate rule)
  ├─ R8-4 S3b (after the grant; independent of R8-3)
  └─ R8-5 S3d (after R8-3/R8-4; deletes the frozen oracle)
R8-2 D1 driver core (independent of S3; any time; touches only src/control/* driver files)
```

R8-1 goes first because it has the best-measured ratio of retired mass to risk:

- −454 lines;
- a removed co-edit tax;
- a provably unchanged bundle;
- and it builds the oracle and gate the other S3 slices reuse.

R8-2 can run in parallel in its own worktree, because the two share no file.
