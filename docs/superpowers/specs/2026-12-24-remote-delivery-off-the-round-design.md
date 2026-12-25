# A delivery that talks to a remote runs off the driver's round

Session `3cfef477`, 2026-12-24, base `d27119969`. Status: reviewed; Revision 1 (§7) replaces what it names.

## 1. Problem

The driver advances every run of every group in one round at a time. Two passes of that round talk to a remote and are
awaited in it: `integratePendingGroups` (`src/control/integrationPass.ts`) for `push-target`, `push-branch` and
`github-pr`, and `landMultiDirGroups` (`src/control/multiLanding.ts`) when a member directory is `push-target`. Each child
is bounded by `ORCA_INTEGRATION_TIMEOUT_MS` (60 s). A remote that hangs therefore stops all groups for up to 60 s per
child, again after every backoff (30 s to 10 min): nothing is claimed, collected or landed meanwhile, and nobody is told.

## 2. Invariants

- I1. A round never waits for a child that talks to a remote on behalf of a delivery.
- I2. At most one delivery action per group at a time, whichever pass starts it.
- I3. Deliveries to remotes never overlap each other (one lane per driver), as today.
- I4. The records do not change: write-ahead, publish, settle, `schemeHash` guard, backoff, crash points.
- I5. `stop()` returns only when no delivery is running. A crash point still ends the driver.
- I6. The pass's scan of the groups table is not repeated for the lane.

## 3. Design

A delivery is **remote** when its scheme names a remote (`"remote" in scheme`); a multi group when any member's scheme is
`push-target`. Local, working-tree and history deliveries stay in the round: they are local git, and later passes of the
same round read their result.

1. `DriverContext.remoteDeliveries: Map<string, Promise<boolean>>` holds the groups queued or running on the lane, and
   `remoteLane` its tail. This is the settle lane's shape (`startSettle`), which already lets landings overlap this pass.
2. Both passes take an optional `offRound: { busy(groupId): boolean; start(groupId, deliver): void }`. Without it (direct
   callers) they behave as today.
3. With it, the pass skips a busy group **entirely, before any work on it**. That includes the removal of leftover
   conflict copies: a copy is materialised before its conflict is recorded, so the round would otherwise delete the copy
   the lane is making. It also covers a scheme changed from remote to local while the old delivery runs: both use the
   workspace `integrate-<groupId>`.
4. A due remote group is handed over as `start(groupId, deliver)`. When its turn comes `deliver` reads the group again
   and applies the pass's own checks (stopped, draining, archived, `idle`, `retryAfter`, group stopped), then does what
   the pass does today for one group. A group in `resolving` whose scheme is remote is handed over the same way, because
   collecting a resolution publishes to the remote.
5. `unreachable` (one timeout per remote, not one per group) lives as long as the lane has entries, then starts empty.
6. When a delivery moved a record the driver is kicked, so the passes that read it (done, review) run at once.
7. `round()`'s caller waits for the deliveries that round started, as it does for settles; the next round does not.
8. Failures: a crash point ends the driver as on the settle lane; `panel-draining` ends the delivery quietly; anything
   else is the pass's own per-group handling.

## 4. What can now overlap a remote delivery

- A landing moves `orca/<g>` while its earlier tip is being pushed. The push names a commit, `lastIntegrated` is set to
  that commit, and the next round finds the newer tip due. The settle lane already allows this today.
- A local delivery in the same repository. Different refs; the scratch refs and workspaces are named by group; `git
  worktree` races are retried since `a3e670dd8`'s batch.
- `markGroupsDone`, delivered acceptance and requirement review read records only. An unsettled delivery reads as not
  delivered, so they wait.
- A person changes the scheme, archives or stops the group. These already arrive between two awaits of the pass.

## 5. Rejected

- Awaiting the pass for a grace period: what a round has done would depend on load.
- One lane per remote: a hung remote would not delay another remote's deliveries. Nobody runs two; add it when needed.
- A shorter timeout: a real push of a large branch needs it.

## 6. Checks (each with the mutation that must turn it red)

1. A `push-target` whose child never answers: another group's run is claimed and advances. Mutation: await the lane.
2. While it hangs, further rounds start no second delivery of that group. Mutation: `busy` always false.
3. A conflict copy being materialised on the lane survives a round. Mutation: clean copies before the busy check.
4. Scheme changed to local during the push: the local delivery starts only after the push ended.
5. Two groups on one hung remote cost one timeout. Mutation: a fresh `unreachable` per delivery.
6. `stop()` waits for the lane, and queued deliveries do not start. Mutation: do not await it.
7. A crash point on the lane ends the driver. A delivery that moved a record leads to `done` without a timer tick.
8. The same as 1 for a multi group with a `push-target` member.

## 7. Revision 1 (independent review, 2026-12-24; session `3cfef477`)

All seven blocking findings are accepted. Where this section and the text above differ, this section holds.

- **Multi landing stays in the round** (B1, B2). A multi group may move a local target and write the person's folder in
  the same plan as a push, reads the live branch tip when it places, and answers a moved target with `partial`, which
  needs a person. Exception to I1: a multi group with a `push-target` member still holds the round while its remote
  hangs. Nobody has one. Check 8 is dropped, and so is `offRound` for that pass.
- **Runs can now land during a push; before, they could not** (B2 corrects §4). For one repository this is harmless: the
  push names a commit.
- **`git worktree` retry** (B3). `integrationGit.ts` gets the retry `gitExec.git` has, for the same subcommand and message.
- **Dueness is decided in the round**, with the local git the pass already runs before it talks to a remote. Only a group
  that is due is handed over, so `busy` never covers an idle group.
- **The turn decides again** (B7): it returns when the group is archived, stopped, not `idle`, not frozen, backing off or
  no longer remote. The round then has it.
- **Resolution**: only the collect step, which publishes, is handed over. Starting the agent stays in the round.
- **`unreachable` is not used on the lane.** It protected the round; on the lane each timed-out group backs off itself.
  Check 5 is dropped (it still holds for direct callers of the pass).
- **Kick** (B4, B5). `kick` chains on the pass and its settles, not on deliveries. A delivery that moved a record asks for a
  round; if a pass is in flight the request is kept and the next round starts when it ends. This holds for rounds
  the driver started itself; a direct `round()` caller gets the deliveries' result and no background round.
- **A turn never rejects** (B6): the whole turn, the re-read included, is caught, as a settle is; it does nothing once the
  driver crashed.
- §4 said an unsettled delivery holds `done`. It does not for a remote scheme: `prerequisiteDone` is true for those today,
  hung or failed. Unchanged here. Requirement review does wait.

Checks: 1 (driven by `kick()` with no timer), 2, 3, 4 (mutation: no busy skip), 6, 7 (a record moved while another pass is in
flight leads to another round; mutation: drop the kept request), and a turn that throws does not stop the next group's turn (mutation: no
catch), a group switched to `local` while queued is delivered by the round (mutation: no second decision).

Review of the implementation (2026-12-24, same session): the pass lists the conflict copies and reads every group before
its loop, so a turn that ended meanwhile could have its new copy deleted by the old record. The record is read again
before a copy is removed. A remote group is now usually `done` before its push settles; before, a successful push came
first within the same round. `close-group` still refuses while a delivery is owed.

## 8. Correction to §7, B1 and B2 (2026-12-25, session `c0a392e9`)

A multi landing no longer waits for its remotes in the round. The lane only asks the remote; the local branch, the folder and every
record are still written in the round, so the reasons B1 and B2 gave for keeping the landing there still hold. See
`2026-12-25-multi-remote-off-the-round-design.md`. I1 has no exception.
