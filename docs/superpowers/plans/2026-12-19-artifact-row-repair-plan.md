# Plan: artifact row repair (spec 2026-12-19-artifact-row-repair-design.md, rev1 + §8 rev2)

Orca session `ce93dd9a`, 2026-12-19. Executed by a subagent; the session reviews and merges.

1. `artifactReclaim.ts`: `rowWithoutBytes(stateDir, id, pinned)` (wraps `dataBytes`, false for pinned); planner's
   `dataMissing` branch uses it (R2.3). `removeArtifacts(store, items, { recursive })` — directory first (recursive for gc
   apply, `rmdirSync` for the repair), rows of removed directories deleted by `id AND hash` in one transaction (R2.1);
   `applyArtifactReclaim` calls it.
2. `artifactRowRepairStep(store, now, transact, pinned)`: day gate on `meta.artifactRowRepair` (R2.7 codes only); root
   check; scan outside the write (R2.5); `no-row-has-bytes` guard (R2.2); inside the admitted write re-check candidates and
   call `removeArtifacts(..., { recursive: false })`; never throws into the round.
3. `executionDriver.ts`: call it next to `recordPruneStep`, unconditionally, through `write(deps, fn)`; comment on why not
   `serializeGc` (R2.6). `ARTIFACT_HOLDER_TABLES.artifacts` comment (D4).
4. `usageSettlement.ts` `settlementArtifact`: absent row → `artifact-data-missing` (R2.4).
5. `status --disk` line for the last repair (D4); doctor hint (R2.9).
6. Tests T1–T8 (rev1 §5 + R2.8) and the settlement test; each mutation in a `git clone --local` copy.
7. `npm test -- --base main` with the pinned ccloop build; deferred related files run directly; typecheck; build.
