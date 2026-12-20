# Plan: one installed build (spec 2026-12-20-one-installed-build-design.md, rev 2 + §9)

Session `orca-dev-1220b`, worktree `Orca-wt/1220b-one-build`, branch `feat/one-installed-build`. Serial, one commit per task.

1. **Web (D6).** Delete `OPEN_READ`, the `scopedTasksHistory` prop and the branches only their `false` values reach,
   `fetchControlSummary`, the `summary` reducer event, `onTerminalWanted` on the Tasks list. Move the tests that pinned the
   legacy Tasks walk to the Board surface (same group-history walk), the reducer tests to `open-summary`, the two poll
   tests to an `/open-groups` server. Oracle: web typecheck + full web suite green; `/api/control/summary` named by no
   web source.
2. **`--artifact newest` (D3).** Oracle: A3 test; mutation "oldest" red.
3. **identify (D5').** `identifyPanel` asks `GET health`; a 404 route-not-found is answering. Update identify tests and
   the fake panel. Oracle: A8 (no `summary` request); mutation "path summary" red.
4. **release use restarts a running panel (D2').** `runChild` seam; `--no-restart`; `restart` in the JSON body; output to
   stderr; exit 1 naming `orca panel restart` on a failed child. Registry text and examples. realSmoke adjusted.
   Oracle: A2' tests; mutations "no restart", "checkout entry instead of new current", "restart when not answering" red.
5. **CLI fallbacks out (D4').** narrowReads (4), reads.ts (runEntryOf, group-list probe/legacy, `--full`), status
   (sharedSummary, V1 work-health, `compactWorkHealth`), the panel's `GET work-health`, the V1 types after re-homing;
   the mismatch hint in `openSession().read`. Delete/adjust the fallback tests. Oracle: A4, A5 (status and doctor);
   mutations "restore one fallback", "no hint" red.
6. **status D1'.** treeSha256 comparison with a release selected; Web fix text. Oracle: A7' unit test with two
   build-info files; mutation "compare builtAt" (identical tree, new builtAt warns) red.
7. Docs: `npm run gen:cli-docs`, README update/deploy paragraph, handoff deploy line. Gate `npm test -- --base main`,
   deferred files directly, ff-merge, post-merge gate in a `git clone --local`, mutations in a clone, deploy with the new
   flow, A7' on this machine.
