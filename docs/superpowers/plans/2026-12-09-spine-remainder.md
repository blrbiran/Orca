# Plan: the spine remainder (#644 round eight)

Spec: `docs/superpowers/specs/2026-12-09-spine-remainder-design.md`, with the §8 disposition applied.
Branch: `design/644-r8-spine`.

**Rules for every task:**

- **Commits:** one commit per slice. Do not merge into main and do not push. Report to the controller after each slice.
- **Logs:** verification runs go to files in the session scratchpad and are read back whole (Rule 14).
- **Mutations:** run only in `git clone --local` copies under the scratchpad, with `node_modules` symlinked.
  - Each named mutation is seen red, then the copy is restored.
  - Restore proof: `git diff | wc -c` and `git diff --cached | wc -c` both print 0.
- **Gate per slice:** each of these must exit 0:
  - `npm test`
  - `npm run typecheck`
  - `npx tsc --noEmit -p web/tsconfig.json`
  - `node scripts/check-imports.mjs` (baseline only shrinks)
  - `npm run build`

## R8-1 · S3a (with R8-1b and the §2 conditions)

1. **Oracle first.**
   - Copy `web/src/controlTypes.ts` at `b7bf4100` to `tests/panel/fixtures/controlTypes.frozen.ts`, with a header naming
     the commit and the policy.
   - Generate `tests/panel/controlTypesFrozen.typecheck.ts`: one exact `Equals<Frozen.X, X>` assertion per name in
     `docs/research/evidence/644-r8-control-types-delta.json`'s equal-name rows.
   - It must compile green **before** the move. The frozen copy and the live file are the same text, which also proves
     the checker accepts identical types.
2. **Web tsconfig.** Add `"isolatedModules": true` and add `"node"` to `types`. Record any `web/src` typecheck change.
3. **Move.** Replace the 45 declarations with `export type { X } from "<server module>"`, grouped by module. Route
   `TaskCost.tsx`'s `CheckRetry` through `controlTypes.ts`.
4. **Gate rules.**
   - `check-imports.mjs` gains `browser-type-import`, with `src/shared/` and `src/contracts/` exempt and
     `web/src/controlTypes.ts` allowed.
   - `scripts/check-web-type-graph.mjs` reads the cap `webTypeGraph.srcFiles` from `imports-baseline.json` (set in this
     commit) and exits 1 above it.
   - `scripts/test-affected.mjs` adds the Web typecheck trigger on the Web program's `src` set. The set comes from
     `tsc --listFilesOnly`, cached by tree hash.
5. **R8-1b.** Add `tests/panel/webPathsResolve.test.ts`: every `web/src` `/api/control/…` literal resolves to a router
   path of a booted fixture app or an `OPERATIONS` route.
6. **Retire** the `webParity.test.ts` bridges whose two sides are now one symbol. Add a ledger entry
   (`retired-behaviour`).
7. **Bundle identity.** Build `web/dist` here and in a clone at the merge-base. The sha256 of every file except
   `build-stamp.json` must be equal.
8. **Mutations:**
   - (a) the `generationNo` rename;
   - (b1) a re-export replaced by `Record<string, any>`;
   - (b2) a field changed to `any`;
   - (c) a direct `import type` from `webProtocol` in a component;
   - (d) `export type` changed to `export` under `isolatedModules`;
   - (e) the cap: re-export `ControlStore` from `store.ts`;
   - (f) a renamed server GET path, for R8-1b;
   - (g) a test-affected mutation: a changed file in the Web program's `src` set selects the Web typecheck.

## R8-2 · D1 driver core

1. Write `src/control/driverCore.ts` with the closure table from spec R8-2. Old modules re-export the moved names, and
   importers inside the cycle switch to the leaf.
2. Byte-check log: each moved range against the merge-base, ignoring an added `export`.
3. Run `check-imports --write`. The diff may contain only removals, apart from new leaf edges outside cycles.
4. Mutation: `driverLanding.ts` imports `write` from `./executionDriver.js` → gate exit 1.

## R8-3 · S3c, one wire family per commit

For each family (results, flows, schedules, plan library, agents, requirement):

1. Name the producer module for each type.
2. Export a named server type: `z.infer` of the response schema, or `Jsonify<T>`.
3. Run the non-JSON check.
4. Extend the frozen `Equals` list.
5. Re-export the type from `controlTypes.ts`.
6. Mutation: rename a field on the server → Web typecheck red.

## R8-4 · S3b

Builders in `web/tests/fixtures` get the server-required fields. The literal fixtures in the 64 files use the builders.
The nine types are re-exported, and the matching `??` normalisations retire. The grant is recorded in spec §6.

Mutation: drop one default from a builder → Web typecheck red.

## R8-5 · S3d

1. Move the value lists to `src/shared/` leaves, and retire the runtime parity `it`s.
2. Fix the boundary violation (baseline 1 → 0).
3. Add `controlTypesSurface.test.ts` with a ceiling on `WEB_ONLY_TYPES`.
4. Make the build stamp cover the transitive `src/shared|contracts` closure.
5. Delete the frozen oracle and the `executionDriver.ts` test re-exports.
6. Re-measure M5 30 days later; that is not a gate.

## Hand-off (2026-12-09, session 20e64d09, branch `refactor/644-r8-spine-3` on `c6c2f6e6`, after `6963ab77`)

Stopped early: the context hook reported about 318k tokens, near the Rule 6 per-task budget (330k). This is the budget
stop the brief asks for. It is not a failure.

**Done:** R8-3 flow settings family, commit `6963ab77`. It moved 9 types, from `flow/settings.ts` and
`flow/settingsSchema.ts`. The Web graph cap is 84 → 85, and the added file is `src/flow/settings.ts` itself. All gates
are green, the bundle is byte-identical, and the mutation was seen red at `web/src/FlowSettings.tsx:237`. Evidence is in
`docs/research/evidence/644-r8-3/flowsettings-*`. `npm test` has **not** run on this branch yet.

**Helpers checked in** (`docs/research/`):

- `2026-12-09-r8-gate.sh.txt`: the per-family gate. It runs root and Web typecheck, check-imports and build, then
  hashes `web/dist`. Compare its hashes with `grep -v '^#' evidence/644-r8-4/bundle-sha.log`.
- `2026-12-09-r8-mut.sh.txt`: a `git clone --local` mutation runner. It covers HEAD plus the uncommitted diff, one
  `perl -pi` substitution, the Web or root typecheck, and the restore byte counts.
- `2026-12-09-r8-5-split-driver-imports.cjs`: the codemod for R8-5 (g). Run `node … tests web/tests`. It moves the
  driverCore names in `executionDriver.js` imports onto a `driverCore.js` import. It has not been run yet.
- `2026-12-09-r8-5-suiteCountEvidence.draft.ts.txt`: a draft of `src/shared/suiteCountEvidence.ts` for R8-5 (c). It is
  a plain-TS guard `isSuiteCountEvidenceView`, mirroring `suiteCountEvidenceViewSchema`. It has not been compiled.
  - It needs a root test that runs one corpus through the zod schema and the guard and requires the same verdict.
  - Mutation: drop the sha check, and that test goes red.
  - `GroupFullSuiteWarning.tsx` then imports the guard from `src/shared/`, and its type through a new `controlTypes.ts`
    re-export, `SuiteCountEvidenceViewV1`.

**Remaining, in order:**

1. **R8-3, `toolRules`:**
   - `FlowToolRulesReportV1` comes from `src/control/toolRules.ts#ToolRulesReport`.
   - `FlowToolRuleStatusV1` needs a new server name, `ToolRulesReport["rules"][number]["status"]`.
   - Mutation: rename a field of `toolRulesReportSchema` and see `web/src/FlowRunPage.tsx` go red.
2. **R8-3, plan library:** `src/control/planLibrary/views.ts` builds its views inline.
   - Add `export type … = ReturnType<typeof versionView | entryView | planLibraryListView | planLibraryEntryView>`.
   - `LibraryOriginV1` comes from `store.ts#LibraryOrigin`.
   - The Web types are `PlanLibraryVersionV1`, `PlanLibraryEntryV1`, `PlanLibraryListViewV1` and
     `PlanLibraryEntryViewV1`. Check `archivedBy?` against the server's conditional spread with Exact.
3. **R8-3, transcripts:**
   - Moving: `TranscriptFieldV1` comes from `redact.ts#FieldHead`, and `TranscriptEventV1` from `window.ts#ServedEvent`.
   - Residue, with reasons:
     - `TranscriptCallV1` (`listing.ts`, +48).
     - `RunTranscriptsV1`, `TranscriptWindowV1` and `TranscriptPageV1`: `agentTranscript/routes.ts` builds them inline.
       The page answer also carries `runId`, `attempt`, `phase` and `seq`, which the Web copy lacks.
   - Residue for the heavy homes, as spec §11 lists them: the schedules family, `FlowTemplatesV1`, the run view family,
     `OpenGroupsV1` / `GroupHistoryV1` / `TerminalCountV1`, `SessionCleanupEntryV1`, `CorrectionListItemV1`,
     `FlowListV1` and `FlowRunScheduledV1`.
4. **R8-5, in the spec's (a)–(h) order:**
   - Value-list homes, measured:
     - `ACTIVITY_KINDS`: `control/activity.ts`.
     - `SYSTEM_LABELS` and `CUSTOM_LABEL_PREFIX`: `control/labels.ts`.
     - `WORK_ITEM_CATEGORIES`: `control/workItemCategory.ts`.
     - `FLOW_EFFECT_CLASSES` and `FLOW_LOCKABLE_PATHS`: `flow/settingsSchema.ts`.
     - `DECISION_KINDS`: `ledger/types.ts`.
     - `CORRECTION_KINDS`: `corrections/schema.ts`.
     - `METRICS_FIELDS`: `metrics/types.ts`. Its order is deliberately not declaration order, and
       `WEB_REPORT_FIELDS` has no `web/src` runtime reader.
     - `LIST_FIELDS`: `panel/listProjection.ts`.
     - `CHAIN_VIEW_FIELDS`: `panel/chains.ts`, pinned by `chainsApi.test.ts` C10.
     - `WEB_LOOP_PLANS`: derived from the `loopPlans.ts` registry, pinned by `taskLoopApi.test.ts:82`.
   - Keep each server module's `satisfies` constraint as a type-level check after the list moves.
   - Retire these with ledger entries:
     - the identity bridge `flowSettingsServerToWeb` / `WebToServer` in `webParity.test.ts`, now one symbol;
     - the runtime `it`s.
   - (g) ratchet: 63 declarations, by `docs/research/evidence/644-r8-2/ratchet.cjs`.
   - Test mocks: no test `vi.mock`s `executionDriver.js`.
   - (h) deletes `tests/panel/fixtures/controlTypes.frozen.ts` and `tests/panel/controlTypesFrozen.typecheck.ts`, with a
     ledger entry.
