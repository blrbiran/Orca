# gc asks the driver whether it is finished with a run (#670, #813) — design

2026-12-26 · session `83b17c90` · base `e2dd52bd9` · replaces the `not-cleaned-up` rule of #366 and the `!uncleaned`
clause of `2026-12-18-orphan-gc-design.md` R2.5/R3.4 (that text stays as written).

## 1. What is wrong (observed)

Automatic orphan reclaim (TTL 30 days) would delete nothing, for ever. On a copy of the real store with the clock at
2027-01-20 both orphan groups are held `live-run: not-cleaned-up`, while `doctor` promises they go from 2027-01-19.

Two rules answer one question, "is the driver finished with this run":

- the driver: `isDriverRun` (`executionDriver.ts`), a function of state, `cleanedUp`, `publishError` and acceptance;
- gc: `basicSkip` (`gc.ts`), which holds any run whose `drive.cleanedUp` is not true, whatever its state.

`cleanedUp` is the driver's progress mark for the states it cleans (`settled`, `settled-failed`). A run settled
`settled-restartable`, `settled-recoverable` or `settled-unrecoverable` is outside the driver's scope: nothing will ever
write the mark. All 48 runs that hold gc on this machine are single calls of that kind; the driver's own scan returns none
of them. `--include-uncleaned` only passes the contradiction to a person, and it also overrides the one case where the
mark matters (a settled-failed run still waiting for ccloop's stop proof).

Three more blocks sit behind that one, found while reading the path:

- **An empty handle is "dirty".** A run's workspace is a `git worktree add --no-checkout` handle: it holds only `.git`
  (workspace.ts `ensureWorkspace`). `git worktree remove` without `--force` refuses it ("contains modified or untracked
  files", measured, rc 128), so gc can never remove one and the group is held `file-held:worktree-dirty`.
- **A removed project's run can never be cleaned by the driver.** `stepE`/`stepCleanupFailed` resolve the repository through
  the registry; an unregistered project throws `control-target-not-allowed` every round, for ever. An orphan group is by
  definition one whose project is unregistered, so a failed run not yet cleaned when its project was removed holds its
  group for ever. A repository deleted from disk fails the same way in `git worktree list`.
- **#813**: the "repository is really gone" rule (`repositoryAbsent`) is switched on only by the orphan pass.

## 2. Rules

**R1. One predicate.** New `src/control/driverScope.ts`: `driverWork(run)` answers `"state" | "cleanup" | "publish" |
"acceptance" | null` from the run body alone. It is the text of `isDriverRun` after its ownership test, unchanged in
meaning. `isDriverRun` = owned by the driver && `driverWork !== null`. `basicSkip` calls `driverWork` and holds the run
`cleanup-pending` (detail: `drive.cleanupError`), `publish-pending` or `acceptance-pending`. gc has no ownership test: a
body with a `drive` record was written by the driver, and without the test gc only holds more. The SQL prefilter
`driverRunCandidates` stays a superset and is not changed.

**R2. No override.** `--include-uncleaned`, `includeUncleaned` (gc, orphan, artifact options, both socket bodies, the plan
token) and `GcItem.uncleaned` are deleted. An older CLI that still sends the field gets the existing `query-invalid`.

**R3. An empty handle is removed without force.** When a registered workspace is a directory whose only entry is a `.git`
regular file (read again at removal), there is no work in it to lose. gc unlinks that file, `rmdir`s the directory (so
anything that appears meanwhile survives), then runs the unforced `git worktree remove` it already uses for a registration
whose path is gone. Anything else keeps today's path: unforced removal, and git's refusal is a skip. The registration sweep
reads `<stateDir>.workspaces` as well as `<stateDir>.runs`, so a crash or a refusal between the two steps is an orphan
registration the next pass finds; a failed unregister is a skip that names the run, and so holds its group.

**R4. The driver cleans where it built.** The two cleanup steps ask, in order: the registry (a project registered again at
another path answers with the new one), the recorded `drive.targetRepo`, the repository the workspace's own `.git` names.
In `removeOwnPath`, a repository git cannot read that is absent in the sense of `repositoryAbsent` has no registration left,
and a directory with its own `.git` *directory* (clone mode) was never one: both are deleted as the plain directories they
are. An unmounted volume is still "not readable": retried, never treated as gone. `repositoryAbsent` moves to
`workspace.ts`, the lower module both callers use; gc reads a clone-mode workspace by the same rule.

**R5. Absence is a fact, not an option.** `absentRepositories` is deleted; every gc pass applies `repositoryAbsent`.

**R6. A date is shown only for a group the plan would delete.** `doctor --storage` and `gc --orphans` evaluate
`planOrphanReclaim` once with the clock far enough ahead that age alone holds nothing, and with the person's holds. A seen
group it plans gets "not before `max(firstSeenAt, lastActivityAt) + TTL`", a lower bound: the three passes, a tie to a
younger group and the files are judged when the pass runs. A seen group it holds is listed with its reason and no date. When
the plan cannot be made, `doctor` says so by code instead of printing nothing.

**R7. A run's leaves go with the run.** A run may own more under `<stateDir>.workspaces` than `<run>`: `<run>.dir-<key>`,
`skills-<run>` (read-only), and `<step>-<run>` for the check, landing, conflict, reconcile, post-merge, accept, accept-check
and ledger trees. Holding on `cleanedUp` was
also what kept their owner's row. gc now lists every leaf that names a run and treats each as it treats the workspace, so no
row goes while a leaf it owns stays. `group-acceptance-*` and `landing-watch-*` name a group and are not touched here.

**R8. The only copy is named.** A work run whose result copy no complete archive holds (`archive-partial`, a v1 extra) is
marked "not fully archived" in the plan. It is not held: gc already deletes such copies of cleaned failed runs.

## 3. What changes for a person

- `orca gc` plans the leftover trees of closed groups that needed the flag before, 30 days after they ended. That includes
  the result copy and, with `--include-artifacts`, the archive of a run that ended `settled-recoverable` or
  `settled-unrecoverable` and was never continued. Closing the group is the person's statement that it is over; a cleaned failed run is already treated so. The
  default is still a dry run.
- Not done: attempts at a removed project whose ccloop never proves the stop stay held as `cleanup-pending`
  (`cleanup-awaiting-stop`): an agent may still be writing. A failed run with a v2 snapshot, not archived before its
  repository was deleted, stays held too, with the archive's error as the detail: nothing can prove what it held.

## 4. Failing observations first (Rule 1), and the mutation each test catches

1. `settled-restartable`, `cleanedUp:false`, closed, old: planned by default (today `not-cleaned-up`). Mutation: hold on
   `cleanedUp !== true` for every state.
2. `settled` and `settled-failed` with `cleanedUp:false`: held `cleanup-pending`. Mutation: drop the cleanup clause.
3. For every combination of state × cleanedUp × publishError × acceptance, gc holds a terminal run exactly when
   `isDriverRun` accepts it. Mutation: change either side alone.
4. A real `--no-checkout` worktree is removed and unregistered; one with an extra file is kept `worktree-dirty`. Mutation:
   drop the only-`.git` test / drop the fast path. A handle deleted but still registered is unregistered by the next pass.
5. A settled-failed run whose project is unregistered is cleaned from its recorded path; with the repository deleted it is
   cleaned too (its archive complete); a repository that exists and cannot be read is not. Mutation: registry only / treat
   unreadable as absent.
6. The orphan pass with a single-call run deletes its group on the day the doctor names. Mutation: date from `seen` alone.
7. A held group is printed with its reason and no date.
8. `skills-<run>`, `check-<run>` and `<run>.dir-<key>` go with the run. Mutation: list only `run-*` names with a row.

Then on the copy of the real store: the pass plans both orphan groups at 2027-01-20.

## 5. Cost

One flag and one concept fewer, about even in code. `doctor --storage` and the orphan dry run do one more store scan (to be
measured on the real copy). No schema change; an old panel reads the same rows, so rollback is a release switch.

## 6. Independent review (2026-12-26, before the plan): approve with changes; 1 blocker, 8 should-fix, 5 nits

By reading only. Taken as proposed: B1 (sweep both roots, R3), S3, S5, S6, S8, N1, N3, N5. Taken in a simpler form: S1 (the
leaves are removed with the run instead of holding it, R7), S2 (a mark, R8), S4 (the registry is asked first, which also
keeps today's answer for every registered project), S7 (a lower bound worded as one, not an exact date). N4: the plan token
keeps its version; a mismatch refuses safely. The review found no reader of a result copy after the driver is done.

## 7. Independent code review (2026-12-26): no blocker; 3 should-fix, 3 nits

Each should-fix was reproduced by a probe and is fixed. (1) The conflict, reconcile and other step trees of R7 were not
listed: `conflict-<run>` and `reconcile-<run>` outlive every reconciled run. (2) R8 missed a v1 extra behind a complete
archive, which holds the primary result only. (3) When git refuses to unregister a handle already taken apart (a locked
worktree), and the run recorded no repository, nothing could find the registration again: the handle is now put back. A
process that dies between the two steps still leaves that one case; R4's order also applies to a run that never started,
so such a run is rare. Nits taken: a relative `.git` path is resolved against its workspace; an archive row without
`missing` is not complete. Not taken: a settled run with a `drive` but no claim row is held for ever; no such row is known.
