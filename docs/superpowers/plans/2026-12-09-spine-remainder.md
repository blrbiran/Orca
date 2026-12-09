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

## Hand-off (2026-12-09, session 20e64d09 continued, branch `refactor/644-r8-spine-3`, code tip `af360ede`)

Replaces the previous hand-off (its R8-3 remainder and R8-5 (a)–(h) are done; the as-built record is spec §13 and §14).

**Done:** R8-3 remainder (toolRules `2167aec8`, plan library `194e0ce6`, transcripts `3a4a3247`, session cleanup
`dc5d80af`, residue comments `676c82b1`) and R8-5 (a)–(h) (`98f83b44` b, `b6ee2aef` c, `24c4f551` f, `097b3ac9` d,
`dbff85dd` e, `64f7eae0` g, `af360ede` h; (a) is evidence only). Boundary violations 0, Web graph cap 91,
`controlTypes.ts` 403 lines with 49 listed own declarations (ceiling 49). `npm test` exit 0 on `676c82b1` and `097b3ac9`
(each in a `git clone --local` copy; logs in the evidence dirs). **Open:** `npm test` on `af360ede` (R8-5 e–h) was still
queued behind another agent's gate lock at hand-off (log `/private/tmp/claude-501/s/957305457100/scratchpad/logs/
r85b-npmtest.log`); a direct vitest run of the six touched files passed (not a gate). Read that log's EXIT line, or run
`npm test` once on the tip, before merging.

**Not done / for the controller:**

- Not merged into `main`, not pushed (`awaitingHuman`: the merge is `git merge --ff-only` once reviewed; push needs
  `allow-push`).
- R8-5 step 6: re-measure M5 30 days after the merge (not a gate).
- The residue (spec §13) needs a leaf or a `webProtocol` schema per family to move further: the run view family, the
  schedules family, `FlowTemplatesV1`, the terminal counts, `TranscriptCallV1`, the inline-built transcript and
  correction answers. Each removal lowers `WEB_ONLY_CEILING` in `tests/panel/controlTypesSurface.test.ts`.
- `web/src/types.ts`' remaining bridges (metrics report, coverage, list rows, correction kind) stay until that file gets
  the same treatment (spec R8-5, out of scope).
