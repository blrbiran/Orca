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
| wider-structural | 1 | 1 | `SetGroupIntegrationPayloadV1`, which the server's `webProtocol#RepositoryIntegrationV1` is assignable to |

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

Three conditions come with the mechanism. All three were found by the independent review (§8).

- **`web/tsconfig.json` gains `"isolatedModules": true`.** Without it, a type re-exported as `export { X }` instead of
  `export type { X }` passes `tsc`. It then fails only in Rollup at build time, and in `vite` dev it makes the browser
  fetch the server module at runtime. `isolatedModules` makes `tsc` refuse it. Both typechecks were measured at exit 0
  with it at main. `verbatimModuleSyntax` is not used, because it can change which imports are elided, and so the bundle.
- **`web/tsconfig.json` names `"node"` in `types`.** Re-exported server types reach about 57 more `src` files,
  including `store.ts`, `migrations.ts` and `ledger/writer.ts`. Some of them use Node globals. Today `@types/node`
  reaches the Web program only through vite's own `.d.ts` reference. Without that path, the review measured 184 errors.
  - **Trade-off:** Node's globals become visible to Web code at type level. One risk is DOM `setTimeout` (`number`)
    against `NodeJS.Timeout`. The bundler still refuses any `node:*` value import (`browser-node-reach`), so this is
    type-level only. Any typecheck change it causes in `web/src` is reported in the commit.
- **`scripts/test-affected.mjs` must run the Web typecheck when the Web program's types change.** Today (l.467) it runs
  it only for `web/` paths and `src/control/webProtocol.ts`. 8 of the 45 types live elsewhere, so after R8-5 deletes the
  frozen parity, drift in those homes would reach `main` unseen. The rule becomes: any changed file in the set
  `tsc --listFilesOnly -p web/tsconfig.json` reports under `src/` triggers the Web typecheck. The set is cached by the
  tree hash of `src/` and `web/tsconfig.json`.
  - **Mutation:** add a field to a type in `src/flow/views.ts` that a Web consumer would miss → `npm test` selects and
    runs the Web typecheck, which goes red. This is a precondition of R8-5.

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
- **Oracle (master ruling 3).** Before the move, copy `web/src/controlTypes.ts` from `main` verbatim to
  `tests/panel/fixtures/controlTypes.frozen.ts`, with a header naming the source commit.
  - The compile-time file `tests/panel/controlTypesFrozen.typecheck.ts` asserts **exact** equality for every moved name:
    `Equals<Frozen.X, X>` with the standard conditional-type identity check. Plain mutual assignability is not enough,
    because it cannot see `any` or `readonly`.
  - The names list is generated once and is not hand-maintained afterwards.
  - **Frozen-copy policy (controller ruling, 2026-12-09):** the frozen copy is an oracle for the *move* only. A legitimate
    wire change during R8-1 to R8-5 updates the frozen copy in the same commit, and the commit message carries a one-line
    reason.
  - The frozen copy and the typecheck file are deleted in R8-5, with a ledger entry.
- **Criteria:**
  1. `npm run typecheck`: exit 0. This includes the frozen parity, so a moved type that changed shape is red.
  2. `npx tsc --noEmit -p web/tsconfig.json`: exit 0, with `isolatedModules` and `types: [..., "node"]` (§2).
  3. `node scripts/check-imports.mjs`: exit 0. It gains a `browser-type-import` rule: a `web/src` *type* edge into
     `src/**` is a violation unless one of these holds:
     - it comes from `web/src/controlTypes.ts`;
     - its target is under `src/shared/` or `src/contracts/`.

     At main this rule sees one edge: `web/src/TaskCost.tsx:9` imports type `CheckRetry` from
     `src/control/taskResultProtocol.js`. R8-1 routes that import through `controlTypes.ts`, so the baseline is 0 when
     the rule lands.
     - **Caveat:** the gate is conservative. `check-imports.mjs` (l.69–75) counts a mixed `import { a, type B }` as a
       value edge, so such an import is never classified as type-only.
  4. **The Web program's server set is capped.** `scripts/check-web-type-graph.mjs` counts the `src/**` files that
     `tsc --listFilesOnly -p web/tsconfig.json` lists, and compares the count with a checked-in cap: field
     `webTypeGraph.srcFiles` in `imports-baseline.json`, set in the R8-1 commit.
     - It ignores `node_modules`. A count above the cap exits 1.
     - R8-3 may raise the cap only in the commit that needs it, with the added files named in the message.
     - **Mutation:** `controlTypes.ts` adds `export type { ControlStore } from "../../src/control/store.js"` → the count
       rises above the cap → red.
  5. **The Web build is byte-identical.** Compare the sha256 of every file in `web/dist` except `build-stamp.json` —
     `index.js`, `index.css` and `index.html` — with the same build at the merge-base.
     - `vite.config.ts` flattens the assets (`assetsDir: "."`). An `assets/*.js` glob would match nothing and could
       never go red.
     - `index.css` is included because Tailwind v4 scans string literals in `web/src` (`web/src/index.css:11`). A CSS
       difference must be explained in the commit, not ignored.
- **Mutations, each to be seen red:**
  - (a) the `generationNo` rename from §1.1: criterion 2 goes red at `TaskResults.tsx` / `GroupResults.tsx`;
  - (b) one re-export replaced by `Record<string, any>`, and separately one field changed to `any`: criterion 1 goes red
    in the exact-equality check;
  - (c) a `web/src/*.tsx` adds `import type … from "../../src/control/webProtocol.js"`: criterion 3 goes red;
  - (d) `export type { X } from` changed to `export { X } from`: criterion 2 goes red under `isolatedModules`, and
    without that option the build goes red ("X is not exported");
  - (e) the criterion-4 mutation above.
- **Rollback:** revert the one commit. There is no runtime artifact to roll back, because criterion 5 proves the bundle
  is the same bytes.
- **Cannot claim:** any speedup, or that the mirror is gone. 195 types remain after this slice.

### R8-2 · D1: the driver's primitives move to a leaf `src/control/driverCore.ts`

- **Seam (measured, M9).** Ten modules import from `executionDriver.ts` and sit in its 15-file cycle. Eight of them
  import only primitives. `integrationPass.ts` also imports `groupRepoId`, which already lives in `dirGroup.ts`.
  `driverHandoff.ts` imports orchestration as well — `advance`, `stepC`, `collectInto`, `settleLostWorker`, `newDrive`
  and `persistStatus` — which is mutual recursion, so its edge stays.
- **The full closure that moves**, with every type the moved declarations reference that would otherwise point back into
  the cycle (review finding 5):

  | Kind | Names |
  |---|---|
  | functions | `describeError`, `readDriverRun`, `saveDriverRun`, `admitted`, `admittedAsync`, `archiveAdmission`, `write`, `blockRun`, `groupStopped`, `savedReport`, `portFor` |
  | classes | `DriverCrash` |
  | types | `CrashPoint` (l.108–129), `DriverRun`, `DriverContext`, `ExecutionDriverDeps`, `DebugCheck` (l.248) |
  | types brought in from cycle members | `IntegrationCrashPoint` (`integrationPass.ts:40`), `DirPlacementCrashPoint` (`dirPlacement.ts:45`), `MultiLandingCrashPoint` (`multiLanding.ts:45`), `AcceptCheck` (`acceptAttemptDriver.ts:55`), `PostMergeCheck` (`driverLanding.ts:499`), `MultiPrecheck` (`multiLanding.ts:90`), and its unexported parts `Prechecked`, `CheckSpec` and `PrecheckResult` (`multiLanding.ts:84–86`). The leaf exports these; the byte check allows an added `export` keyword |

  The independent review checked the other 24 imports these declarations use: none reaches back into the cycle. If the gate's printed
  numbers differ from the estimate, the closure was incomplete, and the gate output is the claim.
- **Retires:** nothing is deleted. It is a byte-for-byte move. The old modules re-export every moved name, the same
  pattern as §9.12. Importers inside the cycle switch to `driverCore.js`.
  - The re-exports from `executionDriver.ts` are kept only for test importers.
  - **Ratchet:** the commit records the number of `executionDriver.js` imports of moved names under `tests/`. A later
    test that touches those files switches them, and R8-5 removes the re-exports once that number is 0.
- **Oracle:**
  1. the `npm test` selection on `tests/control`, unchanged;
  2. a byte check of each moved declaration. `git show <merge-base>:<old file>` is compared range by range with
     `driverCore.ts`, ignoring an added leading `export`, and the result is logged to a file.
- **Expected delta:** `node docs/research/2026-12-09-cycle-estimate.cjs src/control/executionDriver.ts
  src/control/driverHandoff.ts` estimates the gate at **cycles 17 → 19, files 121 → 112, cyclic edges 254 → 228,
  largest 20 → 20**. The independent review reproduced this.
  - The 15-file component leaves three 2-file cycles: `driverHandoff ↔ executionDriver`, `correctionState ↔ debugGroup`
    and `integrationPass ↔ integrationResolve`.
  - The cycle count rises because a component splits. Files and edges are the measures that only shrink.
- **Criteria:** `node scripts/check-imports.mjs` exits 0 with the baseline lowered in the same commit, and `npm test`
  exits 0.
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
- **What may be re-exported (review finding 9).** Only the type of what the route actually puts on the wire:
  - the `z.infer` of the response schema the route serialises or validates with; or
  - for a route that sends a plain object, a `Jsonify<T>` of the builder's return type.

  A per-batch check walks each re-exported type and refuses `Date`, `Map`, `Set`, functions or `bigint` anywhere in it,
  because none of those survive JSON.
- **Producer module named per type.** The probe matched some types to the wrong home. For example, `EstimateHistoryV1`
  matched `src/commands/domains/verbs.ts`, a CLI module. Each re-export therefore names the module that produces the wire
  answer, and the commit lists the pairs.
- **Mutation per batch:** the batch's own rename (a field the batch moved, renamed on the server) → Web typecheck red.
- **Rollback:** revert per batch.

### R8-4 · S3b: the nine widened views become the server's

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
- **Grant:** this edits 64 criterion files. The person granted this round 「批准改写所有必要的判据」 ("approve rewriting
  all necessary criteria"), relayed by the controller on 2026-12-09. The grant covers these edits, so the slice does not
  wait.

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
  declared (non-re-exported) type must appear in `WEB_ONLY_TYPES` with a reason string.
  - `WEB_ONLY_TYPES.length` is checked against a checked-in ceiling, so "may only shrink" can actually fail: the ceiling
    is lowered with each removal and never raised without a reason in the commit.
  - **Mutation (a):** add a hand `export type Foo = {…}` → red.
  - **Mutation (b):** add Foo to the list → red against the ceiling.
- **The build stamp must see `src/` inputs (review finding 10).** `web/build-stamp.mjs`'s `buildInputs` digests only
  `web/**` and the root manifests, and `orca status` (`src/commands/status.ts` l.209–243) trusts it. `web/src` already
  value-imports 11 `src/shared|contracts` modules.
  - R8-5 adds their transitive value closure, the same walk as `check-imports.mjs`'s `valueReach`.
  - **Mutation:** edit `src/shared/controlCommandPaths.ts` without rebuilding → `orca status` reports the Web bundle
    stale.
- **Re-export ratchet from R8-2:** the `executionDriver.ts` re-exports kept for test importers leave here, once their
  count is 0.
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

**Instead of waiting for a defect (controller decision on review finding 12):** a deterministic check of about 50
lines joins `npm test`.

- `tests/panel/webPathsResolve.test.ts` collects every `/api/control/…` literal in `web/src`. A `${…}` becomes a
  parameter, and a trailing `${query}` suffix is dropped.
- It requires each literal to resolve to one of three things: a server route registered by the panel app (read from
  the Express router stack of a booted fixture app), a descriptor route in `OPERATIONS`, or the transcript routes.
- **Mutation:** rename one server GET path → red, naming the Web literal.

This is slice **R8-1b** and lands with R8-1. The shared table stays closed.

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

**R8-6, a batched group-facts query for performance: measured, and not justified (review finding 11).** The summary
costs about 18.5 SQL per group: 607 SQL at 32 groups, M12. The question was whether that N+1 shape costs a person
anything at about 200 open groups.

Log: `docs/research/evidence/644-r8-bench-200-open.log`. Command: `BENCH_SIZES=0 BENCH_OPEN=200 node --import tsx docs/research/2026-12-08-web-poll-cost-vs-history.mts`, at
`b7bf4100`, Node v24.22.3, 9 rounds. Load averages were 91.5 before and 103.4 after (`uptime`); that was the quietest
this machine got this session.

| arm (what the Web calls it for) | p50 | p95 | bytes |
|---|---:|---:|---:|
| `/summary` cold (page load) | 36.13 ms | 79.85 ms | 15,188 |
| `/open-groups` cold (page load, the Web's default) | 37.83 ms | 130.37 ms | 15,261 |
| `/open-groups` delta, nothing changed (every tick) | 1.66 ms | 11.93 ms | — |
| `/open-groups` delta, one group changed | 2.19 ms | 5.42 ms | — |
| `/summary` delta | 0.70 ms | 0.99 ms | 130 |

- The per-group SQL is paid on the **cold** read only, once per page load. The steady poll is a delta and stays at
  about 2 ms at 200 groups.
- A cold read under 40 ms p50, measured at load 90–100, is below what a person notices on page load. The person's real
  panel holds 11 groups (§9.10).
- **Caveat:** the bench's extra open groups are light (about 75 bytes per group on the wire), so a real group costs
  more per row. That is why the threshold below names the real panel.
- **Decision:** no R8-6 now.
- **Reopen** (numeric) when any of these holds at load ≤ 10:
  - `/open-groups` cold p50 > 100 ms for the person's real open-group count;
  - a steady delta poll p50 > 10 ms;
  - `check-read-budgets` summary SQL per group above 25.

  The slice would then be one query that reads all groups' fact rows with `IN (…)` under `withReadScope`. Its
  criterion would be a SQL-per-group budget arm (≤ 3) in `check-read-budgets`, seen red by restoring the per-group loop.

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
| R8-1b | +~50 (a check, not mass) |
| **Total** | **≈ −1.6k** |

On the test side, `webParity.test.ts` loses most of its 455 lines and fixtures gain a few dozen.

Against Orca's ~110k `src` lines this is ~1.5%. "Half" is not reachable here without removing capability, as §9.1 C6
already showed.

The real yield is not the line count. Two things are worth more:

- a representation that 81% of its commits had to co-edit by hand (M5) stops existing;
- a 15-file cycle splits into three 2-file cycles (`driverHandoff ↔ executionDriver`, `correctionState ↔ debugGroup`,
  `integrationPass ↔ integrationResolve`). The first is genuine recursion; the other two are left for a later round.

No 100× exists in this remainder. Nothing in it is history-proportional.

## 6. What needs a person

1. ~~R8-4's grant~~ — given: the person granted this round 「批准改写所有必要的判据」, relayed by the controller on
   2026-12-09.
2. Push and merge stay the person's (Rule 15). This branch is only committed locally. The controller merges
   incrementally.

Nothing else needs a ruling.

- The §2 mechanism and the §3.3.3 correction are reversible design choices, which the ladder assigns to the agent.
- The closures in §4 confirm earlier recorded decisions with fresh numbers and give explicit reopen conditions.

## 7. Order and dependencies

```
R8-1 S3a (+ R8-1b path check, tsconfig, test-affected trigger)
  ├─ R8-3 S3c (per wire family; needs R8-1's oracle and gate rule)
  ├─ R8-4 S3b (granted; independent of R8-3)
  └─ R8-5 S3d (after R8-3/R8-4; deletes the frozen oracle)
R8-2 D1 driver core (independent of S3 in code)
R8-6 closed with a numeric reopen threshold (§4)
```

R8-1 goes first because it has the best-measured ratio of retired mass to risk:

- −454 lines;
- a removed co-edit tax;
- a provably unchanged bundle;
- and it builds the oracle and gate the other S3 slices reuse.

R8-2 shares no source file with R8-1, but both write `imports-baseline.json`: R8-1 adds the `webTypeGraph` cap, and
R8-2 lowers the cycle numbers. They are therefore built and merged one after the other: R8-1, then R8-2 rebased on it.

## 8. Independent review disposition (2026-12-09, appended after the review of `26c6aacd`)

The verdict was approve-with-fixes. Every finding was taken, and the text above was fixed in place. The document is
unpublished on its branch; master §9.13 stays as appended.

| # | Finding | Where fixed |
|---|---|---|
| 1 | The bundle hash glob `assets/*.js` matched nothing, because `vite.config.ts` uses `assetsDir: "."` | R8-1 criterion 5: every `web/dist` file except the stamp, CSS included, compared against the merge-base; mutation (d) |
| 2 | `test-affected` runs the Web typecheck only for `webProtocol.ts`, but 8 of the 45 types live elsewhere | §2, third condition; a precondition of R8-5 |
| 3 | "Baseline 0" was false at main (`TaskCost.tsx` → `taskResultProtocol`); mixed imports count as value edges | R8-1 criterion 3 |
| 4 | Without `isolatedModules`, `export { T }` passes `tsc` and fails in Rollup and dev | §2, first condition; mutation (d) |
| 5 | The R8-2 closure was incomplete (`CrashPoint` unions, `MultiPrecheck`'s parts, `DebugCheck`, `admitted*`) | R8-2 closure table |
| 6 | Mutual assignability is blind to `any` and `readonly` | R8-1 oracle: exact `Equals`; mutation (b) |
| 7 | The type-graph cap had no stored value and no mutation, and it counted `.d.ts` files | R8-1 criterion 4 |
| 8 | `@types/node` reaches the Web program only through vite | §2, second condition, with the trade-off |
| 9 | R8-3 must re-export only wire types, and name each producer | R8-3 |
| 10 | The build stamp ignores `src/shared` inputs | R8-5 |
| 11 | Performance first: measure summary at ~200 groups | §4 R8-6: measured, closed with a numeric threshold |
| 12 | Replace "reopen on a defect" with a deterministic path check | §4: R8-1b |
| 13 | The §1.1 table summed to 239, not 240 | §1.1: wider-structural row added |
| 14 | §5 said "one genuine recursion"; three 2-cycles remain | §5 |
| 15 | The R8-2 re-exports had no removal slice | R8-2 ratchet, removed in R8-5 |
| 16 | R8-1 and R8-2 both touch `imports-baseline.json` | §7: sequential |
| 17 | "May only shrink" could not fail | R8-5: checked-in ceiling, mutation (b) |

The controller also ruled on the frozen-copy policy during R8-1 to R8-5 (R8-1 oracle) and recorded the person's grant
(R8-4, §6).

## 9. As built: R8-1 (2026-12-09, branch `design/644-r8-spine`)

Where the build differs from §3, the build is what is recorded here. The evidence logs are in
`docs/research/evidence/644-r8-1/`. Each mutation ran in a `git clone --local` copy, and each restore was 0 / 0 bytes.

- **42 types moved, not 45.** The three left are `CorrectionListItemV1` (`correctionState.ts`), `FlowListV1` and
  `FlowRunScheduledV1` (`flow/views.ts`). Their homes reach 337 and 345 `src` files. Re-exporting them took the Web
  program from 781 to 1,163 files.
  - They move in R8-3, after their server declarations move to leaf type modules.
  - With the 42, the Web program reaches 83 `src` files, measured by the gate; `tsc --extendedDiagnostics` counts 853
    files in all.
  - `controlTypes.ts` is 1,765 → 1,319 lines.
- **The oracle is three checks, not one.** Exact `Equals` was red for 12 of the moved types at the clean move. A property
  walk showed why: the server declares optional fields the hand copy never had, such as `CommandErrorV1.activeRuns` and
  `RunResultsV1.run.usageDetail`.
  - `controlTypesFrozen.typecheck.ts` therefore holds `Mutual` (mutual assignability) and `NoAny` (a deep check that no
    `any` appears) for every moved type.
  - It holds `Exact` (identity after normalising `?: T | undefined` and readonly arrays) for 31 of the 42 moved types
    and for `FlowListV1` and `FlowRunScheduledV1`.
  - `Exact` is waived for the other 11 moved types and for `CorrectionListItemV1`. The waiver names the extra fields
    beside each type.
- **The type-graph cap lives in `check-imports.mjs`, not in a separate script.** It is
  `webTypeGraph.srcFiles` in `imports-baseline.json`, which `--write` records. That is one gate and one baseline.
- **`test-affected.mjs` computes the Web program's `src` set lazily, without a cache.** It parses, without checking, and
  only when a changed `src` file is not already known to select the Web typecheck.
- **R8-1b's segment rule.** A Web `${…}` segment matches any one route segment. `${leaf}` stands for fixed words such
  as `locks`, so the rule is deliberately loose there. A renamed fixed segment is still red (mutation f).
- **Bundle identity.** `vite build` at `b7bf4100` (clone) and at R8-1 gives the same sha256 for all 10 files in
  `web/dist` apart from the stamp: `index.js`, `index.css`, `index.html`, the fonts and the favicon. The diff is empty.
- **Retired:** 34 identity bridges in `webParity.test.ts` (455 → 366 lines). Ledger entry `644-r8-1-identity-bridges`.

Mutations, each seen red:

| Mutation | Result |
|---|---|
| (a) the `generationNo` rename | Web typecheck red, 22 errors at `TaskResults.tsx` / `GroupResults.tsx`. Before R8-1, only `webParity` was red, and the Web typecheck exited 0 |
| (b1) a re-export replaced by `Record<string, any>` | frozen oracle red |
| (b2) a server field set to `z.any()` | frozen oracle red, including `NoAny` |
| (c) `import type` from `webProtocol` in `TaskResults.tsx` | gate exit 1, `browser-type-import` |
| (d) `export { Amount as … } from` | TS1205 under `isolatedModules`. The control run without the option: `tsc` exit 0, `vite build` exit 1 ("is not exported") |
| (e) re-export a type from `flow/views.ts` | gate exit 1, 352 > 83 |
| (f) a server GET path renamed | `webPathsResolve` red, naming `controlApi.ts: /api/control/groups/:p/decisions` |
| (g) `tokenPolicy.ts` changed alone | `npm test --dry-run` selects the Web typecheck. A change to `scheduler/preflight.ts` does not. The `b7bf4100` rule did not select it for `tokenPolicy.ts` |

## 10. As built: R8-2 (2026-12-09, branch `refactor/644-r8-spine-2`, on `367d6fae`)

Appended after publication (Rule 13): the text above is unchanged. Evidence is in `docs/research/evidence/644-r8-2/`.
Each mutation ran in a `git clone --local` copy, and each restore was 0 / 0 bytes (`git diff`, `git diff --cached`).

- **The leaf.** `src/control/driverCore.ts` (283 lines) holds the §3 R8-2 closure exactly: 11 functions and constants,
  `DriverCrash`, the 5 driver types, and the 9 types brought in from cycle members. `CheckSpec` and `Prechecked` gained
  an `export`; nothing else changed. Its imports are 6 value modules (`archive`, `budget`, `ccloopPort`, `errors`,
  `queries`, `singleCall`) and 19 type-only ones; none is in the driver's cycle.
- **Byte check** (`bytecheck.cjs` over `ranges.json`, against `367d6fae`): 17 ranges, all byte-identical; one with an
  added `export`. A one-character edit in a moved range turns it red (exit 1).
- **Re-exports.** `executionDriver.ts`, `integrationPass.ts`, `dirPlacement.ts`, `multiLanding.ts`,
  `acceptAttemptDriver.ts` and `driverLanding.ts` re-export what they gave up. All 15 `src` importers of the moved names
  now import `driverCore.js` (or `dirGroup.js` for `groupRepoId`), the ones outside the cycle too, so the
  `executionDriver.ts` re-exports serve tests only. `driverHandoff.ts` keeps its edge (orchestration recursion).
- **Ratchet** (`ratchet.cjs tests`): **63** import declarations in 63 test files take a moved name from
  `executionDriver.js` (76 names). `web/tests`: 0. R8-5 removes the re-exports when this is 0.
- **Import gate:** cycles 17 → **19**, files in cycles 121 → **112**, largest 20 → **20**, cyclic edges 254 → **228**,
  boundary 1, Web type graph 83. That is the §3 estimate exactly, so the closure was complete. The baseline diff is two
  count lines and 26 removed edges, no added edge.
- **Hygiene:** `tsc --noUnusedLocals` prints the same diagnostics as `main` (`noUnusedLocals-diff-vs-main.log`, 0 bytes):
  the imports the move left unused were removed.
- **Gate:** `npm test` exit 0: 210 files selected, 1,450 passed, 3 skipped (the three env-gated real-tool tests,
  named in the log), 119 deferred to `test:full` (≥ 30 s or real ccloop), load 43–42. `npm run typecheck` exit 0.
  `npm run build` exit 0. Bundle: the sha256 of all 10 `web/dist` files except the stamp equals R8-1's.
- **Line delta:** `src` +342 / −282 (`driverCore.ts` +283; `executionDriver.ts` 2,927 → 2,731).

| Mutation | Result |
|---|---|
| `driverLanding.ts` takes `write` from `./executionDriver.js` again | gate exit 1: 7 new cyclic edges, 228 → 235 |
| one character changed in moved `savedReport` | byte check exit 1, naming `executionDriver.ts:1808-1812` |

## 11. As built: R8-3 (2026-12-09, branch `refactor/644-r8-spine-2`, partial)

Appended after publication (Rule 13): the text above is unchanged. Evidence is in `docs/research/evidence/644-r8-3/`
(per family: `<family>-gate-{root,web,imports}.log`, `<family>-build.log`, `<family>-mut-web.log`,
`<family>-restore.log`). Each mutation ran in a `git clone --local` copy of the family's tree (the family's diff
committed in the clone), and each restore was 0 / 0 bytes (`git diff`, `git diff --cached`).

- **What was moved, and how.** 12 family commits on top of R8-2, the first (`496a4ce6`, results) before this session.
  Each re-exported name is one of: an existing server type; a new `export type X = z.infer<typeof schema>` beside the
  schema the route parses (or `rawAuthorityCommandVariants` validates, for a request); or an indexed access into such a
  z.infer (`NonNullable<GroupSummaryV1["landingWatch"]>`, `RequirementViewV1["drafts"][number]`) where the wire shape is
  an inline part of a parsed schema. No `Jsonify` helper was needed: every producer in these families parses with a
  schema. A request type was moved only where its schema has no default and no transform.
- **The probe's homes were hints.** A schema probe (z.infer of every `src` schema const, exported or not, against each
  remaining declaration) found the webProtocol.ts schemas the routes actually parse for most types. Several probe homes
  were wrong or too heavy and were not used: `EstimateHistoryV1` (a CLI module), `HandoffFileStateV1`
  (`taskHandoffs.ts`, +42 files), `DebugClosingV1` (`debugChecks.ts`, +57), `RunSkillLockV1` (`syncskill.ts`).

| Family | Commit | Moved | Exact waived | Residue added | `controlTypes.ts` lines |
|---|---|---:|---|---|---|
| results | `496a4ce6` | 6 | — | `SavedResultEligibilityV1` | 1,319 → 1,279 |
| payloads | `12bb1d31` | 19 | `ProposalEditPayloadV1`, `ConfirmPayloadV1`, `RetryTaskPayloadV1` | (`SetTaskLoopPayloadV1`, commented in `b091742c`) | 1,279 → 1,227 |
| requirement | `f9ea40c4` | 20 | `ClarifyResultV1`, `RoundBodyV1`, `SplitTaskV1`, `MultiSplitTaskV1`, `DraftViewV1`, `RequirementDraftAcceptPayloadV1` | `RequirementDraftEditPayloadV1` | 1,227 → 1,080 |
| acceptance | `d8e2fed8` | 16 | `AcceptanceTestChangesV1`, `GroupAcceptanceV1`, `PostMergeCheckV1`, `PreexistingFailureV1` | `ConfirmKnownRedV1` | 1,080 → 1,010 |
| spend | `6d7b9a18` | 11 | — | — | 1,010 → 982 |
| checks | `8efbfc43` | 8 | `ScheduledCheckV1` | `ChecksLayerV1`, `ReviewFindingV1`, `ReviewRecordV1` | 982 → 972 |
| agents | `d6e6f93a` | 17 | `FrozenSlotV1`, `SlotOutcomeV1` | `ModelListState` | 972 → 936 |
| loops | `b091742c` | 3 | `LoopInputsV1` | `LoopPlanViewV1`, `SetTaskLoopPayloadV1` | 936 → 934 |
| group sub-shapes | `331e6b64` | 6 | `GroupSystemDebugV1`, `GroupCriteriaReviewV1` | — | 934 → 880 |
| integration | `a655549a` | 3 | — | — | 880 → 860 |
| decisions and run records | `f97e2638` | 5 | — | — | 860 → 847 |
| corrections | `3b1b6226` | 4 | — | `CorrectionListItemV1`, `CorrectionListV1` | 847 → 842 |

- **Totals.** 112 types moved in this session (118 with results). `controlTypes.ts`: 1,279 → **842** lines
  (`wc -l`), 81 declarations left (a compiler-API walk of its statements).
- **Exact waivers (19).** Each is Mutual, NoAny and Json green; a property walk named the difference, recorded beside
  the type in `controlTypesFrozen.typecheck.ts`. 18 are optional fields the server declares and the hand copy never
  had. One, `ScheduledCheckV1`, has no property difference: `params` is `z.object({}).strict()`, typed `{}`, where the
  frozen copy wrote `Record<string, never>`.
- **Residue with reasons** (each commented in `controlTypes.ts` with `// R8-3 residue:`):
  - `SavedResultEligibilityV1`: its schema's `.refine`s do not narrow `recoveryOf`, so the z.infer is wider (results).
  - `RequirementDraftEditPayloadV1`: the server also accepts `narrow-target-path` and `drop-target-path`, which the
    Web never sends (Mutual would be red).
  - `SetTaskLoopPayloadV1`: `skills` is `loopSkillsSchema`, a `z.unknown().transform`, so z.input is not z.infer.
  - `LoopPlanViewV1`: wider than `loopPlanViewSchema` (`documentChecks` optional for literal fixtures), the R8-4 shape.
  - `ConfirmKnownRedV1`: the route sends `knownRedAtBase.ts`'s plain object; that module reaches 83 more src files.
  - `ReviewFindingV1`, `ReviewRecordV1`: the route sends the stored record body unparsed; the only schema
    (`modelReview/findings.ts`) reaches 51 more src files.
  - `ChecksLayerV1`: no route sends it and nothing in `web/` reads it. A deletion candidate for R8-5.
  - `ModelListState`: the Web's own UI state, not a wire type.
  - `CorrectionListItemV1`, `CorrectionListV1` (R8-1 leftover): `correctionState.ts` reaches 206 more src files. A leaf
    type module is possible but needs `CorrectionClosedState` moved and `ClosingRecord` re-homed (`debugChecks.ts`
    reaches 57 more), so it was not forced. `FlowListV1` and `FlowRunScheduledV1` (R8-1 leftovers) were not attempted.
  - `AcceptedIdeaShapes` was not moved: it is a module-local alias, so the frozen oracle cannot name it.
- **Web type graph.** Cap 83 → **84** in `d6e6f93a` (`check-imports.mjs --write`). The added file is
  `src/control/agentInstallationProtocol.ts`, which imports only `zod` and `./schema.js`. Cycles 19, files in cycles
  112, largest 20, cyclic edges 228 and boundary violations 1 are unchanged in every family.
- **Bundle.** `npm run build` exit 0 in every family. The sha256 of all 10 `web/dist` files except the stamp equals
  the R8-2 bundle each time. Comment-only residue edits made after a family's build are type-file comments.
- **Bridges.** The `webParity.test.ts` payload and requirement-payload bridges are now identities (both sides one
  symbol). They were not retired in this round; that is listed below.

Mutations, each seen red:

| Family | Mutation (server, in the clone) | Result | Restore |
|---|---|---|---|
| payloads | `retryTaskPayloadSchema` `taskId` → `taskIdX` | Web typecheck exit 2 at `ControlGroupView.tsx:241`, `ObservedPathRetry.tsx:16/25`, `TaskDetail.tsx:361` | 0/0 |
| Json check | `handoffStopPayloadSchema` `handoffDeadlineAt` → `z.date()` | root typecheck exit 2 at the oracle's `HandoffStopPayloadV1_json` line (226), and Mutual/Exact | 0/0 |
| requirement | `splitTaskSchema` `successCondition` → `successConditionX` | Web typecheck exit 2 at `web/tests/fixtures/requirement.ts:35` (no `web/src` reader) | 0/0 |
| requirement | `clarifyResultSchema` `acceptanceCriteria` → `acceptanceCriteriaX` | Web typecheck exit 2 at `RequirementsPanel.tsx:941` | 0/0 |
| acceptance | `landingWatch.regressions` → `regressionsX` | Web typecheck exit 2 at `ControlGroupView.tsx:638`, `LandingWatchProblem.tsx:13` | 0/0 |
| spend | `capStatusSchema` `headroom` → `headroomX` | Web typecheck exit 2 at `UsagePanel.tsx:271` | 0/0 |
| checks | `checkStateSchema` `paused` → `pausedX` | Web typecheck exit 2 at `ChecksSettings.tsx:152` | 0/0 |
| agents | `selectionProvenanceSchema` `agent` → `agentX` | Web typecheck exit 2, 26 errors, at `AgentFields.tsx:217`, `AgentSelectionEditor.tsx:62/130/178` | 0/0 |
| loops | `loopInputsSchema` `nonGoals` → `nonGoalsX` | Web typecheck exit 2, 19 errors, at `LoopPlanCard.tsx:97/124` | 0/0 |
| group sub-shapes | `placement.changedTotal` → `changedTotalX` | Web typecheck exit 2 at `FolderPlacement.tsx:31/42` | 0/0 |
| integration | `groupIntegrationViewSchema` `schemeHash` → `schemeHashX` | Web typecheck exit 2 at `BudgetEditor.tsx:332`, `IntegrationScheme.tsx:214` | 0/0 |
| decisions and run records | decisions' `flag.reason` → `reasonX` | Web typecheck exit 2 at `ControlGroupView.tsx:382/817`, `RunDecisions.tsx:99` | 0/0 |
| corrections | `correctionClosePayloadSchema` `undoHow` → `undoHowX` | Web typecheck exit 2 at `CorrectionsView.tsx:217` | 0/0 |

**Corrections to the family commit messages** (the messages are not rewritten):

- `d8e2fed8` (acceptance) says `controlTypes.ts` went 1,080 → 1,030. Measured, it is 1,080 → **1,010**. It also says
  each read route returns its schema's parse. That is not true of `GET /groups/:groupId/brief`: it builds a plain
  object (`controlApi.ts` `groupBrief`). `groupBriefV1Schema`, the home of `KnownRedAtBaseV1`, is the schema its reader
  `orca group brief` validates it with (`reads.ts:950`).
- `d6e6f93a` (agents) names the preview route `/groups/:groupId/agent-selection-preview`. It is
  `GET /api/control/groups/:groupId/agent-preview`, which returns `agentSelectionPreviewSchema.safeParse(...)` through
  `controlViews.ts` `readSelectionPreview`. The refresh is `POST /api/control/agents/refresh-versions`.

**Gate:** `npm test` exit 0 on `3b1b6226` (`npm-test-summary.log`): 269 files selected (268 root, 1 web), 146 deferred to
`test:full` (>= 30 s or real ccloop, listed in the log); root 268 files, 1,880 passed, 3 skipped (the three env-gated
real-tool tests, named in the log); web 1 file, 16 passed. Typecheck included. Load 99.5 at start, 31.5 at end.

**Remaining for R8-3** (declared, not residue; measured closure costs from a walk over the Web program at 84–85 files):

- flows: `FlowSettingsReadV1` and its parts (`flow/settings.ts`, +1), `FlowToolRulesReportV1` (`toolRules.ts`, +0),
  `FlowTemplatesV1` and its parts (`flow/startForm.ts`, +182), the run view family `FlowRunViewV1`… (`flow/views.ts`,
  +203; `flow/spend.ts` +197; `flow/rerun.ts` +181). The heavy ones need a leaf or a `webProtocol` schema.
- schedules (`schedules/model.ts`, +185; the views are built inline), plan library (`planLibrary/store.ts`, +1),
  transcripts (`agentTranscript/listing.ts` +48, `window.ts` +11, `redact.ts` +1), `SessionCleanupEntryV1`,
  `OpenGroupsV1`, `GroupHistoryV1`, `TerminalCountV1` (`terminalCounts.ts`, +43).
- The R8-1 leftovers `CorrectionListItemV1`, `FlowListV1`, `FlowRunScheduledV1`.
- Retire the `webParity.test.ts` bridges that became identities, with a deletion-ledger entry.

## 12. As built: R8-4 (2026-12-09, branch `refactor/644-r8-spine-2`, on `709a1c8f`, commit `4ee426ca`)

Appended after publication (Rule 13): the text above is unchanged. Evidence is in `docs/research/evidence/644-r8-4/`.
Each mutation ran in a `git clone --local` copy (`709a1c8f` for "before", `709a1c8f` plus this slice's diff committed
in the clone for "after"), and each restore was 0 / 0 bytes (`git diff`, `git diff --cached`; `restore.log`).

- **What moved.** The nine wider types of §1.1 and their two companions, as type-only re-exports from
  `src/control/webProtocol.ts`. Producer of each (the schema the route parses with):

  | Web name | Server type | Producer |
  |---|---|---|
  | `GroupSummaryV1` | `GroupSummaryV1` | `groupSummarySchema` (`controlViews.ts:1134`) |
  | `ControlSummaryV1` | `ControlSummaryV1` | `controlSummarySchema` (`controlViews.ts:1341`) |
  | `OverviewV1` | `OverviewV1` | `overviewSchema` (`controlOverview.ts:253`, `:290`) |
  | `GroupViewV1` | `GroupViewV1` | `groupViewSchema` (`controlViews.ts:2177`) |
  | `RunViewV1` | `RunViewV1` | `runViewSchema`, inside `groupViewSchema.runs` and `runResultsSchema.run` |
  | `WorkItemViewV1` | `WorkItemViewV1` | `workItemViewSchema`, inside `groupViewSchema.workItems` |
  | `LoopPlanViewV1` | new `z.infer<typeof loopPlanViewSchema>` | `workItemViewSchema.loopPlan` |
  | `RequirementViewV1` | `RequirementViewV1` | `requirementViewSchema` (`controlViews.ts:2379`) |
  | `GroupDecisionsViewV1` | `GroupDecisionsViewV1` | `groupDecisionsViewSchema` (`groupDecisions.ts:131`) |
  | `RepositoryIntegrationV1` | `RepositoryIntegrationV1` | `repositoryIntegrationSchema` (`controlApi.ts:735`) |
  | `ResultRunViewV1` | `RunViewV1` | `runViewSchema` already requires `blockedReason` and `continuable` |

- **Residue: none.** A property walk of the frozen copy against the server type found, for all 11, no field the copy
  has that the server lacks. Every difference is a server-required field the copy made optional, or an optional server
  field the copy never had. `ResultRunViewV1` has no reader in `web/`; it is a deletion candidate for R8-5.
- **The oracle for widened types is not Mutual.** The frozen copy is wider by construction, so Mutual is red for all
  11. `controlTypesFrozen.typecheck.ts` gives them four checks instead:
  - `Wider`: the server type is assignable to the frozen copy.
  - `NoAny` and `Json`, as before.
  - `Shape`: `Exact` after every field is made optional at every depth. It catches a renamed field that the copy made
    optional, which `Wider` does not (mutation c).

  `Wider`, `NoAny` and `Json` are green for all 11. `Shape` is green for `GroupDecisionsViewV1` and
  `RepositoryIntegrationV1`. It is waived for the other 9. Each waiver names, beside its line, the optional fields the
  server also declares: the fields R8-1 and R8-3 already waived on these types' parts, plus
  `RequirementViewV1.spendCapBlock`.
- **Fixtures.** `web/tests/fixtures/board.ts` exports the server's always-sent fields at their absent-meaning values.
  These are the defaults the `??` lines in `webParity.test.ts` encoded:

  | Constant | Fields and values |
  |---|---|
  | `RUN_DEFAULTS` | `blockedReason` null, `continuable` false |
  | `WORK_ITEM_DEFAULTS` | `agent` null, `agentProvenance` null |
  | `GROUP_VIEW_DEFAULTS` | `agents` `{ reconcile: null }` |
  | `LOOP_PLAN_DEFAULTS` | `documentChecks` false |
  | `CARD_BUDGET_DEFAULTS` | the six finite dimensions, each 0 |
  | `DECISION_DEFAULTS` | `importance` major, `flag` null |
  | `IMPORTANCE_DEFAULT` | `importance` major |
  | `DECISIONS_VIEW_DEFAULTS` | `flaggedCount` 0, `groupFlags` [] |
  | `REPOSITORY_INTEGRATION_DEFAULTS` | `chosen` true |

  - The builders `workItem`, `run`, `view` and `PLAN` use these constants. A literal fixture spreads the constant it
    needs first, so a value the fixture names itself still wins. Most fixtures are local builders or literals, so
    spreading a constant was the smaller edit than rewriting each one to call `board.ts`'s builders.
  - 58 `web/tests` files changed, +222 / −149 lines (`git diff --numstat`).
  - No assertion changed: 0 changed lines contain `expect(`.
  - One input is cast instead of extended. `deliveryChoice.test.tsx` omits `chosen` on purpose, to model an older
    panel's read, so it is cast to `RepositoryIntegrationV1`.
  - `requirement.ts` needed no edit.
  - Right after the move, the Web typecheck had 116 errors in 58 `web/tests` files and 0 in `web/src`
    (`clean-move-web.log`). The fields they named are exactly the ones in the table above.
- **Retired:** 47 identity bridges in `webParity.test.ts`, which went from 366 to 178 lines.
  - The 11 view bridges, carrying 16 `??` normalisations.
  - The 13 payload pairs and 5 requirement-payload pairs that R8-3 left as identities.
  - `setTaskLoop` stays, because `SetTaskLoopPayloadV1` is R8-3 residue. The metrics, coverage, list-row, kind and flow
    pairs stay because their types are not moved.
  - Ledger entry: `644-r8-4-identity-bridges`.
- **`controlTypes.ts`:** 842 → **449** lines (`wc -l`). Type, interface and const statements went from 88 to 76, by a
  compiler-API count. `AcceptedIdeaShapes`, now unused, went with `RequirementViewV1`. `web/src` changed only in
  `controlTypes.ts` (+31 / −424). `src` gained 2 lines (`LoopPlanViewV1`).
- **Gates:**
  - Root typecheck exit 0; Web typecheck exit 0.
  - `check-imports` exit 0: 19 / 112 / 20 / 228, boundary 1, Web type graph 84 = cap.
  - `check:deletions` exit 0.
  - `npm run build` exit 0. The sha256 of all 10 `web/dist` files except the stamp equals R8-2's (`bundle-sha.log`).
  - Npm test exit 0 (423 files selected: 269 root, 154 web; 146 deferred to test:full; root 1,887 passed, 3 skipped -- the three env-gated real-tool tests; web 154 files, 1,361 passed; typecheck included; load 74.5 at start, 32.6 at end) (`npm-test-summary.log`).

Mutations, each seen red:

| Mutation (in the clone) | Result | Restore |
|---|---|---|
| (a) `RUN_DEFAULTS` without `blockedReason` (its `Pick` too) | Web typecheck exit 2, 14 errors, including `web/tests/fixtures/board.ts:44` (the `run` builder), `controlPanel.test.tsx:54`, `stopBanner.test.tsx:22`, `evidenceLink.test.tsx:59` (`mut-a-web.log`) | 0/0 |
| (b) `runViewSchema` `failureCode` → `failureCodeX`, before (`709a1c8f`) | root exit 2, including `webParity.test.ts:218` and `:235`. Web exit 2, but only in `web/tests` result fixtures (through `RunResultsV1`, moved in R8-1), with no `web/src` error: the widened copy hid the readers | 0/0 |
| (b) the same, after R8-4 | Web exit 2 at `web/src/ControlGroupView.tsx:1091` and `RunReason.tsx:48/63/87`. Root exit 2 at the oracle's `RunViewV1`, `GroupViewV1` and `ResultRunViewV1` `Wider` lines (652, 656, 684) | 0/0 |
| (c) `repositoryIntegrationSchema` `chosen` → `chosenX` | root exit 2 at `RepositoryIntegrationV1_shape` (l.678) only | 0/0 |

## 13. As built: R8-3 remainder (2026-12-09, branch `refactor/644-r8-spine-3`, on `c6c2f6e6`)

Appended after publication (Rule 13): the text above is unchanged. Session `20e64d09` (continued). Evidence is in
`docs/research/evidence/644-r8-3/` under each family's prefix; mutations ran in `git clone --local` copies (the
worktree's HEAD plus its uncommitted diff, committed in the clone), each restore 0 / 0 bytes.

| Family | Commit | Moved | Web graph cap | `controlTypes.ts` | Mutation (seen red) |
|---|---|---|---|---|---|
| flow settings | `6963ab77` (previous session) | 9 | 84 → 85 | 449 → 429 | see the commit |
| toolRules | `2167aec8` | `FlowToolRulesReportV1`, `FlowToolRuleStatusV1` (new `ToolRuleStatus`) | 85 | 429 → 423 | `agentKind` → `agentKindX`: Web exit 2 at `FlowRunPage.tsx:125` |
| plan library | `194e0ce6` | `LibraryOriginV1`, `PlanLibraryVersionV1`, `PlanLibraryEntryV1`, `PlanLibraryListViewV1`, `PlanLibraryEntryViewV1` (new `ReturnType` names in `planLibrary/views.ts`) | 85 → 87 | 423 → 415 | `versionView` `via` → `viaX`: Web exit 2 at `PlanLibraryView.tsx:99`, `ScheduleSettings.tsx:111/375` |
| transcripts | `3a4a3247` | `TranscriptFieldV1` (`redact.ts#FieldHead`), `TranscriptEventV1` (`ServedEvent`, moved from `window.ts` into the leaf `events.ts`; `window.ts` re-exports it) | 87 → 89 | 415 → 413 | `ServedEvent` `at` → `atX`: Web exit 2, 23 errors, at `AgentTranscript.tsx:185/218/235/238` |
| session cleanup | `dc5d80af` | `SessionCleanupEntryV1` (new indexed access in `webProtocol.ts`) | 89 | 413 → 409 | `detail` → `detailX`: root exit 2 at the oracle's `SessionCleanupEntryV1` lines (no `web/src` reader names the type) |
| residue comments | `676c82b1` | — | 89 | 409 → 418 | comment-only |

- **Exact waivers:** none in this remainder; every moved type was Mutual, NoAny, Exact and Json green.
- **Bundle:** byte-identical to the flow-settings family in every family (`<family>-bundle-sha.log`).
- **Residue, commented beside each declaration** with its home and spec §11's closure cost: `TranscriptCallV1`
  (`listing.ts`, +48), `RunTranscriptsV1` / `TranscriptWindowV1` / `TranscriptPageV1` (built inline in
  `agentTranscript/routes.ts`; the page answer also carries `runId`/`attempt`/`phase`/`seq`, `routes.ts:145`), the
  terminal counts / open groups / history (`terminalCounts.ts`, +43), `FlowListV1` / `FlowRunScheduledV1`
  (`flow/views.ts`, +203), `FlowTemplatesV1` and parts (`flow/startForm.ts`, +182), the run view family (`views.ts`,
  `spend.ts`, `rerun.ts`), and the schedules family (`schedules/model.ts`, +185).
- **Correction to a commit message** (not rewritten): `194e0ce6` (plan library) says `controlTypes.ts` 423 → 411; it is
  423 → **415**.
- **Gate:** `npm test` exit 0 on `676c82b1`, run in a `git clone --local` copy because the worktree already carried R8-5
  edits (`remainder-npm-test.log`): 75 files selected (74 root, 1 web), 22 deferred to `test:full`, root 689 passed,
  web 16 passed, 0 skipped. Load 103.3 at start, 53.8 at end.

## 14. As built: R8-5 (2026-12-09, branch `refactor/644-r8-spine-3`)

Appended after publication (Rule 13). Session `20e64d09` (continued). Evidence is in `docs/research/evidence/644-r8-5/`.
Mutations ran in `git clone --local` copies; every restore was 0 / 0 bytes.

- **(a) The Web-typecheck trigger, proved outside `webProtocol.ts`** (no commit; evidence only). In a clone, `versionView`
  `via` → `viaX` in `src/control/planLibrary/views.ts`, then `node scripts/test-affected.mjs --base HEAD --dry-run`
  lists `node_modules/.bin/tsc --noEmit -p web/tsconfig.json`, and that typecheck is exit 2 with 4 errors
  (`a-trigger-mut.log`). Counter-mutation: the `inWebProgram(p)` clause removed from `test-affected.mjs` with the same
  edit, and the dry run lists only `npm run typecheck` (`a-trigger-off-mut.log`).
- **(b) Value lists, `98f83b44`.** `src/shared/valueLists.ts` (no imports) holds the 11 lists; each server home
  re-exports its list and keeps its `satisfies` as a statement; `web/src` re-exports under the old `WEB_` names.
  `WEB_LOOP_PLANS` stays as residue: the server has no such list, its versions are computed from `loopPlans.ts`'s
  registry (zod); `taskLoopApi.test.ts:82` keeps its runtime pin. The eight runtime `it`s and the flow-settings and
  decision-kind identity bridges left (ledger `644-r8-5-value-lists`); the server-internal `ACTIVITY_KINDS` vs
  `activityKindSchema` check stays. Web graph cap 89 → 90 (`valueLists.ts`). **Bundle:** `index.js` 1,532,030 →
  1,532,024 bytes, other 9 files identical; with identifiers masked the only change is that the flow lists and the
  correction kinds are emitted together from the shared module and one `const …;` statement folded into a comma
  declaration (`b-lists-bundle-explained.log`).
- **(c) Boundary violation 1 → 0, `b6ee2aef`.** Decided in the slice: a shared plain-TS guard
  (`src/shared/suiteCountEvidence.ts#isSuiteCountEvidenceView`), not a server-side parse. `tests/shared/
  suiteCountEvidence.test.ts` runs one corpus (13 valid answers and every one-edit neighbour) through the guard and the
  zod schema and requires zero disagreements and both verdicts exercised. **Bundle:** zod left it, `index.js` 1,532,024
  → 1,459,387 bytes (−72,637; `ZodError` 2 → 0). `imports-baseline.json` `boundaries: []`; Web graph cap 90 → 91.
- **(f) Dead types, `24c4f551`.** `ChecksLayerV1` and `ResultRunViewV1` had no reader outside the frozen copy and its
  oracle (`f-callers.log`); ledger `644-r8-5-dead-web-types`.
- **(d) Surface ratchet, `097b3ac9`.** `tests/panel/controlTypesSurface.test.ts`: every name `controlTypes.ts` declares
  itself is in `WEB_ONLY_TYPES` with a reason; the list names nothing undeclared; `WEB_ONLY_CEILING = 49` (48 types +
  `WEB_LOOP_PLANS`). `WorkKind` turned out to be `control/types.ts#WebWorkKind` and is re-exported.
- **(e) Build stamp, `dbff85dd`.** `buildInputs` adds the transitive value closure of `web/src`'s imports under `src/`
  (regex walker; `import type` / `export type` not followed). Today it adds 9 `src/shared` files.
- **(g) Driver re-exports, `64f7eae0`.** The codemod rewrote 66 declarations (63 tests, 1 src `driverHandoff.ts`, 2
  scripts); the ratchet is 0 in tests, web/tests, src and scripts; `executionDriver.ts` no longer re-exports the
  driverCore names.
- **(h) Frozen copy and oracle deleted, `af360ede`** (1,769 + 772 lines); ledger `644-r8-5-frozen-oracle`. The
  `644-r8-1` and `644-r8-4` identity-bridge entries named the oracle as a survivor; it was taken out of their lists with
  a `survivor_note`. `check:deletions` exit 0.

Mutations, each seen red:

| Item | Mutation (clone) | Result |
|---|---|---|
| (a) | `planLibrary/views.ts` `via` → `viaX` | dry run selects the Web typecheck; Web exit 2 |
| (a) counter | the same, with `inWebProgram` removed from `test-affected.mjs` | dry run selects only the root typecheck |
| (b) pre | drop `"unclosed"` from `activity.ts` `ACTIVITY_KINDS` at `676c82b1` | the retired `it` red |
| (b) post | the same in `src/shared/valueLists.ts` | surviving `it` red; Web exit 2 at `locales/en.ts:121` |
| (c) | the guard's sha check dropped | "agrees with the schema on every value of the corpus" red |
| (c) | value import of `suiteCountEvidenceViewSchema` re-added in `GroupFullSuiteWarning.tsx` | check-imports exit 1, NEW BOUNDARY VIOLATION |
| (d) a | hand `export type Foo` in `controlTypes.ts` | "every declaration … is in WEB_ONLY_TYPES" red |
| (d) b | `Foo` declared and listed | "stays within its checked-in ceiling" red (50 ≤ 49) |
| (e) | the closure not added / no transitive walk / type-only imports followed | the new `status.test.ts` case red (at the leaf edit / at the leaf edit / at the type-only assertion) |
| (e) spec | build, then a comment appended to `src/shared/controlCommandPaths.ts`, `orca status` | "ok web" → "warn web: stale: the sources' content no longer matches …" |
| (g) | `runListing.test.ts` takes `readDriverRun` from `executionDriver.js` again | root exit 2, TS2459 |
| (h) pre / post | `toolRulesReportSchema` `agentKind` → `agentKindX` | pre: root red at the oracle (729/731) and Web red; post: Web red at `FlowRunPage.tsx:125` |

**End state** (measured at `af360ede`): `controlTypes.ts` **403** lines (`wc -l`), 49 own declarations (48 types +
`WEB_LOOP_PLANS`), every one listed with a reason; boundary violations **0**; Web type graph **91** src files;
`webParity.test.ts` 178 → 126 lines. Non-docs diff of this session (`git diff --shortstat 282e2a61..af360ede -- .
':!docs'`): 94 files, +656 / −2,857. M5 is to be re-measured 30 days after the merge; that is not a gate.

**Gate:** `npm test` exit 0 on `097b3ac9` (b–d, clone, `npm-test-b-to-d.log`): 136 files selected (132 root, 4 web),
49 deferred to `test:full`, root 1,169 passed, web 46 passed, 0 skipped. For (e)–(h), `npm test` on `af360ede` (clone) was
queued behind another agent's machine-wide gate lock (pid 39288, `test-dedup evidence --budget-minutes 300`) when this
section was written; its log is `/private/tmp/claude-501/s/957305457100/scratchpad/logs/r85b-npmtest.log` (scratch, not
checked in). In its place, a direct `npx vitest run` of the six test files (e)–(h) touched or added -- not a gate --
exit 0, 61 passed (`e-to-h-direct-vitest.log`); every (g) codemodded import is checked by the root typecheck (exit 0).

**Addendum to §14 (same session, after the hand-off):** the queued `npm test` on `af360ede` (clone) finished: exit 1,
341 root files selected (+4 web), 149 deferred to `test:full`, root 2,579 passed / 2 failed / 10 skipped, web 46
passed (`npm-test-e-to-h.log`). The two failures were `tests/control/acceptAttemptLanding.test.ts:197` (a gate check
started once, expected twice) and `tests/entry/panelSocketE2e.test.ts` C3 (the socket still present after SIGTERM). Both
are timing-sensitive, and this branch changes only one import line in the first (the (g) codemod) and nothing in the
second. `npm test -- --rerun-failed`, **a re-run, not a gate**: exit 0, 2 files, 12 passed
(`npm-test-e-to-h-rerun.log`, load 22.3 at start).
