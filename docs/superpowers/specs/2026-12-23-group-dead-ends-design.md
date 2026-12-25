# Groups that stop with no way on

Written 2026-12-23, session `e9fcad69`, base `8717c3899`. The person asked for the old "known gaps" that leave a group
stuck to be checked against the code and the surviving ones fixed at their cause. Three read-only audits ran each case
with fake agents in a scratch clone. This spec covers the cases that reproduced. Cases that no longer exist are only
struck from the handoff.

## Principle

A group may stop dispatching only when going on could be wrong: money spent is unknown, or evidence of what ran is
missing. When it stops, some command must exist that ends the stop, and the advice Orca prints must name that command.

## D1. A failed publication does not stop dispatch

**Today.** `recoverControl` turns every undelivered `projection`, `task-handoff` or `group-handoff` row into a
`publication-unresolved` obligation, and any obligation sets `store.dispatchBlocked` for the whole store. While the panel
is running the same failure blocks nothing. So a lasting write failure is harmless until the next restart, and then stops
every group. In addition `drainPending` stops at the first failing row, so one group's bad row holds back every later row.

**Why the block is not needed.** The files are derived output (`projections/`, `exports/groups/`). No dispatch code reads
them; the source is the store, and the rows stay pending until written.

**Rule.**
1. `store.dispatchBlocked` is true when some obligation other than `publication-unresolved` exists. The obligation is still
   recorded, listed by `orca recovery list` and the Recovery page, and cleared by the pump as today.
2. `drainPending` tries every row. A row that fails stays pending; after the last row the first failure is thrown, so
   callers log and record `publishError` as they do now. A gate that is draining (`panel-draining`) stops the pass at once.
3. The setter `dispatchBlocked = true` adds the bare latch when dispatch is not blocked, and keeps listed publication
   obligations. `dispatchBlocked = false` clears everything, as today.
4. The Overview keeps showing the problem: a store with a publication obligation but open dispatch gets the global
   `recovery-review` step with the code `publication-unresolved`.

**Supersedes** the sentence in `2026-12-22-recovery-obligations-and-judge-outcomes-design.md` that a publication failure
with no run identity is still a block. A named correction is appended there.

**Red observation.** Make the export path unwritable, settle a run, run recovery: the next task's start wake is armed and
the obligation is listed. Two rows, the first failing: the second is delivered.

## D2. A shutdown never freezes a run that restart recovery can collect

**Today.** `shutdownGroup` leaves Web runs alone only when this process has an execution driver. A panel that booted once
without a usable ccloop or agents table therefore freezes every active run on a normal stop. Nothing in that process can
deliver the handoff it asked for, and after the next healthy boot a person has to resume each group. A run that was still
working is stopped for no reason.

**Rule.** Whether a run is frozen depends on the run: a run with Web claim evidence (`isWebWorkRun`, `isRequirementCallRun`)
is never frozen by a shutdown. `exemptDriverRuns` is removed. Other active runs are frozen as before. Existing shutdown
intents are not lifted automatically, because one may have replaced a person's pause; Resume still lifts them.

**Red observation.** Claim a Web run, shut down with no driver, start a driver: no stop intent, and the run is collected.

## D3. Every single call with unknown usage can be settled

**Today.** `settleableSingleCallBlock` accepts only `clarify` and `split` (and flow calls), and only when blocked at C.
- A `requirement-review`, `no-change-judge` or `quota-probe` call with unknown usage in a token-limited group blocks at C.
  `orca recovery list` recommends `recovery retry --run`, which resumes the run, reads the same record and blocks again.
- A call that a stop closed while it was still in flight (`settled-*`, unknown usage, no block) cannot be settled by any
  command, and keeps the group's usage-unknown flag set.

**Rule.** One predicate decides from facts. A single call is settleable when its usage is unknown and either
(a) it is blocked at C with its own purpose's usage-unknown reason, or (b) it is closed (`settled-*`).
Every purpose has a reason; the table is total over `SingleCallPurpose`, so a new purpose cannot be left out.

Settlement keeps its present meaning: charge the remaining grant, or the observed floor; never zero; the acknowledgement is
required; an agent may not charge more than 250,000 tokens of a non-flow call.
- (a) for a group purpose: charge, resume to accepted, and let the purpose's own `completeInTransaction` finish it as failed,
  exactly as the driver does for a call that failed with known usage. `requirementCallTargetMoved`, `queueRequirementCall`
  and the `clarifying` condition apply to clarify and split only.
- (b): charge `used` only, because the stop already released the reservation; no completion, since the stop already
  interrupted the call's round, draft, review or probe. The marker's `blockedReason` is null when there was none.
- When a stop closes a call in flight and ccloop's record carries a usage floor, the floor is kept on the run, so
  `charge-observed-floor` works.

`orca recovery list` and the group view derive their advice from the same predicate and so name the command that works.

**Red observation.** Limited group, review call fails without usage: the acknowledged retry clears the flag, the review
leaves `reviewing`, the token limit is unchanged. Clarify call stopped in flight without usage: after the stop is lifted,
the acknowledged retry clears the flag and the next clarify call is accepted.

## D4. A partial handoff stop can be lifted

**Today.** When a frozen run has no usable checkpoint (a submodule, an unresolved LFS pointer, a file that changed while it
was copied), the stop ends `handoff-partial`. `resume-from-handoff` refuses it, `task retry` is refused because the group is
stopped, and archiving is the only way out, for the sibling tasks too.

**Rule.** `handoff-partial` means the stop is finished and some run has nothing to continue from.
1. `resume-from-handoff` accepts `handoff-partial` as well as `handoff-complete`. Each selection is still checked, so an
   unrecoverable run cannot be selected for continuation.
2. `task retry` accepts a current run in `settled-unrecoverable` as a fresh run when it is inactive, its task is blocked,
   its usage is known and both allocations are terminal. The remainder is not released twice. The receipt says that the
   earlier attempt's uncommitted work is not carried over. The usage-unknown refusal stays first.
3. `task settle-usage` accepts a run whose unrecoverable reasons include `usage-unsettled` among others. Settling the usage
   does not make the run recoverable when another reason remains.
4. The web text and the resume button follow rule 1. A flow child keeps its own rule (`childPort.ts`): a flow never
   resumes a child from a partial handoff.

**Red observation.** Repository with a submodule, stop, resume with no selections: accepted. `task retry`: a new run is
claimed, and `used` and `reserved` equal those of a retry after a known failure.

## D5. Conflict resolution survives an agent CLI update

**Today.** The execution port answers `agent-version-drift` by re-probing the installation, recording the new version and
asking once more (`ccloopPort.ts` `resolveAgent`). Conflict resolution calls `ccloop run --agents` directly (`runTask`), so
a CLI that updated itself blocks the run at R, and `recovery retry` blocks it again until someone refreshes the table.

**Rule.** `runTask` takes the port's `resolveAgent` and calls it with the frozen selection before it clones or spawns. Both
callers pass it: landing conflicts (`driverLanding.ts`) and conflicts with the target branch (`integrationResolve.ts`). A
failure of that call other than drift does not decide anything; `ccloop run` gives the authoritative refusal.

**Red observation.** Two accepted tasks conflict, the CLI's version changes before the second landing: both settle with no
command from a person.

## D6. Waiting for an archived, unfinished group is shown as needing the person

**Today.** Archiving a prerequisite that is not done leaves its dependents in `waiting-prerequisite` for ever, with
`needsYou: false`. Adding such an edge is already refused.

**Rule.** A group that waits to start, and has an unmet prerequisite that is archived, has the group problem
`group-prerequisite-archived`, naming the prerequisite; `next` is `orca group undepend <group> --on <prerequisite>`. Orca
does not drop the edge by itself, because it cannot know whether the missing work is needed. An archived prerequisite that
finished is met, as today. Unarchiving clears the problem.

**Red observation.** Depend, confirm, archive the prerequisite: `needsYou` is true and `next` names the undepend command.

## D7. A retried conflict resolution keeps one-at-a-time

**Today.** Step D starts at most one resolution per group (N2). `recovery retry` of a run blocked at R puts it straight back
to `reconciling`, so a second paid resolution can run beside a sibling's, from a tip that is already stale.

**Rule.** In step R, when the next action is to spawn, and another run of the group is reconciling or the group branch is no
longer the recorded old tip, the run returns to `collected` with its reconcile record cleared. Step D then queues it under
N2. A finished but uncollected resolution is still collected first.

**Red observation.** Three conflicting tasks, one resolution failed and retried while a sibling's runs: never two live
resolution processes, three spawns in all.

## D8. A changed installation names its way out

A run refused with `control-config-hash-mismatch` means someone edited `configDir`, the kind or kind-specific fields of a
frozen installation. Orca must not re-freeze it: `configDir` decides which account pays. The block's advice says so:
restore the installation's previous record (keep the new one under another id), then `orca recovery retry --run <run>`.

## Order and verification

D1–D2, D3–D4 and D5–D8 are three separate changes with disjoint modules, integrated in that order. Each rule gets a criterion that is seen red with its branch disabled in a
`git clone --local` copy. The affected gate and its deferred files run on the final tree.

## Amendments after independent review (2026-12-23)

The review read the code against the text above. Where they differ, this section wins.

**D1.** A row's parse, build, write and commit all sit inside its own try. A run records `publishError` only when a row of
its own group failed; another group's bad row does not mark it. The legacy `disposeControlled` path does not turn a
publication failure into `execution-unresolved`. Recovery moves the projection when the set of listed obligations changes,
also for an ownerless one. The Recovery page, the Overview and `orca status` show the obligation while dispatch is open.

**D2.** The `driverOwnedGroup` branch then answers the same as `unchanged-idle` and is deleted. `skipped-driver-owned` stays
in the protocol enum for stored receipts.

**D3.**
- The claim that a stop interrupts every call is false. It does for clarify and split; a requirement review stays
  `reviewing` and a judge stays `pending` with nothing left to end them, even when the usage was known. New rule: when a stop
  closes a review's run, the round ends `failed` and the review becomes `not-passed` (or `noted` where that is the purpose's
  own rule for a failed review); when it closes a judge's run, the judge becomes `failed`. Both in the stop's own transaction,
  whatever the usage, and rows left behind by an older version are ended the same way. Red observation: stop a group whose
  review is in flight, resume, `requirement review-rerun` is accepted.
- Where the soft path applies (`approximateUsageApplies`: no token limit), a stop books the observed floor as step C does, so
  no person is needed.
- The marker schema allows a null `blockedReason`; `bookCallFloor` gets a fixed reason for a closed call.
- `blockedCallRows` also lists inactive single calls with unknown usage in groups that are not archived, with a bounded query.
- A quota probe settled by a person keeps the verdict its blocked run already stores.
- `clarifying` decides only whether a wake is queued, not whether the charge is admitted.
- After settlement a failed review may ask one more bounded paid call where the driver would today.

**D4.**
- The retry moves the source run to `settled-failed`, `recoverable: false`, `cleanedUp: false`, without a second release, and
  records what proves it. `validateRetryGrantSource` accepts that proof. The class joins released, closed and abandoned
  everywhere those are used together. Both funding modes are tested.
- A run whose outcome was `succeeded` but which settled unrecoverable is admitted too; the receipt names the discarded attempt.
- `orca recovery list` and the task's failure advice name `task retry`, or `task settle-usage` first when usage is unknown.
- Rule 3 (composite reasons with `usage-unsettled`) is **not built**. It needs a new settlement disposition for a run that
  cannot continue. Until then, a frozen run that both has unknown usage and lacks a complete snapshot, in a group with a token
  limit, still ends only by archiving the group. The advice says so.

**D5.** Both callers resolve the agent before the write that marks the spawn, and check stop and drain again after the await.
`runTask` does not change.

**D6.** Archiving and unarchiving mark the groups that depend on the archived one as changed. `next` also offers
`orca group unarchive <prerequisite>`.

**D7.** The sibling check is in the same write as the spawn mark and excludes the run itself; the branch tip is read just
before it.

**D8.** Covers the block before start and `reconcile-refused:control-config-hash-mismatch`.

## D9. A landed task is done even when its snapshot is incomplete (added 2026-12-23)

**Today.** A task becomes `done` only when its checkpoint is `complete`, and step E calls it `partial` whenever the archive
names missing evidence. A repository with a submodule, or with an unresolved LFS pointer, always names some. So in such a
repository every task lands its change, passes its checks and stays `blocked`; the group never finishes.

**Rule.** Two questions stay separate, as the ruling of 2026-09-22 says. *Can this checkpoint be continued from* needs the
whole snapshot and does not change: `recoverable` stays false, `missing` stays recorded, and the working folder is kept.
*Did the task finish* needs a settled run, a verified acceptance (`acceptanceEvidence`: checks passed and a landing or a
measured no-change), and a checkpoint that is `complete`, **or** whose run ended `succeeded` and which is partial only because
`missing` is not empty. A partial checkpoint that names nothing missing was stopped short and still never finishes a task.
A person's or a judge's no-change decision likewise accepts a settled run that ended `succeeded`.

Not changed: `repairAcceptedWork`, which serves only runs from before the driver; tasks an older version left blocked.

**Red observation.** Repository with a submodule, one task, no stop: the change lands and the task is `done`.

### D4 and D9 after a second independent review (2026-12-23)

- **D4.** Another ended run's unknown usage refuses this retry (`usage-unknown`), as it does for held and released runs: the
  group claims nothing while it lasts, so an accepted retry only waited out of sight. Every stopped task's row, and the
  card, then name the command that ends that usage, or archiving where nothing can.
- **D9.** "Missing" is any evidence the checkpoint names, not only submodules and LFS pointers: a lost log does not undo a
  landing. A flow's effect step that succeeded and changed no file is finished under the same rule.
- **Known and left.** A run that ended `succeeded` whose checkpoint is `partial` and names nothing missing keeps its task
  `blocked`. The review found one possible cause in ccloop by reading (a handoff deadline just before the settle); it has not
  been observed.

### Correction (2026-12-25, session `c0a392e9`)

"Rule 3" of D4, not built here for want of a settlement disposition, is built by
`2026-12-25-settle-usage-of-an-incomplete-stop-design.md`: a stop with unknown usage *and* an incomplete checkpoint is settled with
`task settle-usage` and then retried. Archiving is the only way only when the evidence itself is gone.
