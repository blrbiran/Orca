# Land each task as one squashed commit (#720) — design

Status: **draft for independent review. No code has been written.** Author: Orca session of 2026-12-19 (spec subagent),
base revision `aa3484e27` (main). Human ruling, 2026-12-19 (tester #720): 「规则 4（#720 按任务 squash）… 写完后接着实现」 —
each task's landing on `orca/<group>` becomes one commit; the spec is written, reviewed by an independent agent, then
implemented.

## 1. Problem and the from-scratch answer

Tester #720: a 6-task group landed on the target's `main` as 13 commits — 6 ccloop attempt commits whose subject is the bare
task goal, 6 Orca `--no-ff` merge commits titled `<taskId>: <goal>` (after `c9658960a`), and one `orca: integrate <group>`
merge. With retries and continuations (whose attempts are built on the predecessor's tree and so carry more commits with the
same goal as subject), 17 commits, titles repeated 2–4 times.

Designed from scratch, the unit of history is **the task**, because the task is what the person approved and what they would
undo. Attempts are execution detail: Orca already keeps each one under `refs/orca/runs/<runId>` and names it in the run's
ledger evidence. So a landing is one ordinary commit:

- tree = the result of the same three-way merge Orca makes today (attempt into the current group tip, plus the run's
  `.decisions/<runId>.jsonl`);
- one parent = the group tip it was produced on (`old`);
- subject `<taskId>: <goal>` (unchanged, `landingMessage.ts`), body = trailers `Orca-Group`, `Orca-Task`, `Orca-Run` (all
  three exist today) plus a new `Orca-Attempt: <attemptSha>`, which replaces what the merge's second parent used to say.

What this removes by construction:

1. **Unreadable history.** `git log base..orca/<g>` lists one line per landed task (plus the existing `orca: decisions
   <runId>` ledger-only commits of empty results). The attempt commits are no longer on the branch, so their goal-titled
   subjects cannot repeat.
2. **`git revert -m 1` for undo.** A task is undone with `git revert --no-edit <sha>`, on `orca/<g>` or on `main` after a
   merge integration.
3. **Topology-based crash recovery** and its dead end. Today a death after the compare-and-swap is recovered by finding "the
   first-parent commit whose second parent is the attempt" (`findLanding`, `src/control/driverLanding.ts:62-68`); when the
   attempt is reachable but no such commit exists it throws `recovery-blocked: landing-outcome-unknown`, which needs a
   person. Recovery by trailer has no such case (§5).
4. **`git show <landed>` showing nothing.** A clean merge commit has an empty combined diff (`git show` uses `--cc`), yet
   `src/control/criteriaReview.ts:76` tells a reviewer "the landed change (read it with git show): <landedCommit>". A
   squashed commit's `git show` is the task's whole change.

## 2. Measured on current main (read-only, this session, `aa3484e27`)

Every place that depends on the landing being a two-parent merge, found by `grep` for `^2`, `--no-ff`, `revert -m`,
`second parent`, `--parents`, `findLanding`, `rebuildMergeCommit`, `incomingRefOf`, `refs/orca/runs` over `src/` and `tests/`:

| Where | What it does today | Depends on topology? |
|---|---|---|
| `driverLanding.ts:62-68` `findLanding` | `is-ancestor attempt tip`, then `rev-list --first-parent --parents base..tip`, hit = `parents[2] === attemptSha`; reachable-but-no-hit throws `landing-outcome-unknown` | **yes** |
| `driverLanding.ts:400` (stepD), `:616` (stepDMulti), `driverHandoff.ts:533,539` (`landedUnrecorded`) | callers of `findLanding` | via `findLanding` |
| `driverLanding.ts:438,443-460` (stepD produce) | `merge --no-ff --no-commit refs/orca/incoming/<runId>`, ledger `add -f`, `commit --no-edit` (MERGE_HEAD makes it a merge) | **yes** (produces it) |
| `driverLanding.ts:683-721` `produceMultiMerge` | same, per written directory | **yes** |
| `driverLanding.ts:1065` + `scheduler/reconcile.ts:459-467` `rebuildMergeCommit` | `commit-tree <reconciled tree> -p old -p <incoming>` | **yes** |
| `driverLanding.ts:736-755` `otherSideOfWeb` | the other run's own change = `netChangeSet(base, ${landed}^2)` | **yes** (`^2`) |
| `acceptAttemptDriver.ts:221-233` `mergeOnTip` | same produce as stepD | **yes** |
| `acceptAttemptDriver.ts:190,203` `acceptanceDecision` | `undo.how = git revert -m 1 --no-edit <the merge commit on orca/<g> whose second parent is <attempt>>` | **yes** (text) |
| `acceptAttemptDriver.ts:112` staged recovery | `is-ancestor staged.next tip` (an exact sha) | no |
| `debugClosing.ts:78` | default `undo.how = git revert --no-edit <attemptSha>` | indirectly (§6.4) |
| `landingMessage.ts:12` | comment "a landing is found by its parents (findLanding)" | text |
| `scheduler/ledgerWiring.ts:101-102` | reconcile decision's undo cost/blast radius say "merge commit" | text |
| `web/src/locales/en.ts:1384`, `zh.ts:1202`, `README.md:622` | "each task lands … as one merge commit whose second parent is the task's attempt" | text |
| `scheduler/reconcile.ts:146` `materialiseConflict` | a merge **in the private copy** that records the conflict for the reconciler | no (never lands) |
| `integrationPass.ts:363-397` `computeNew` | group → target integration, `--method merge` or `squash` | no (group level, §7) |
| `checks/range.ts`, `checks/migrate.ts`, `webService.ts:1797`, `requirementReview.ts:860` | read `integratedCommit` on the target | no (group level) |
| `historyIntegration.ts` | named-source merges built from pinned source refs and the group tip's tree | no (never reads task landings' parents) |
| `landingWatch*.ts`, `multiLanding.ts`, `multiLandingRecord.ts` | read `landedCommit` / tips only | no |
| `dirPlacement.ts:457-466` `adoptedOnBranch` | already recovers its own commit **by trailer** on the first-parent chain | precedent for §5 |
| `schedulerBridge.ts:104-112` `confirmLanding` | the old scheduler's `landing` outbox intents, also `landing-outcome-unknown` | no writer exists any more (`recovery.ts:48` only reads); out of scope |

Tests that assert the merge shape (to be rewritten, §9): `tests/control/driverLanding.test.ts:27`,
`multiDirLandingD.test.ts:162,163,192,209,215,270,367`, `driverReconcile.test.ts:67`, `driverReconcileDecisions.test.ts:74`,
`debugClosing.test.ts:127`, `tests/scheduler/reconcile.test.ts:171-194`. No test exercises `landing-outcome-unknown`
(grep: zero hits in `tests/`), so today's dead end is unproved as well as unwanted.

Attempt retention today: `refs/orca/runs/<runId>` (`attemptPin.ts:9,41`, create-only) is set at step C for every run whose
ccloop supports snapshot v2 (`driveRecord.ts:169`; the pinned ccloop `8f520378` does), per directory in a multi run
(`driveRecord.ts:146`). Nothing deletes it (`gc.ts` and `orphanGc.ts` touch no refs; it is "kept by design", change-sized
runs spec §9). `refs/orca/incoming/<runId>` is a scratch ref deleted at cleanup (`workspace.ts:234,245`,
`acceptAttemptDriver.ts:373`). A v1 run (no `runRef`) is reachable after cleanup only through the landing merge's second
parent.

ccloop (read-only, at the pin `8f520378`, `git grep` for `orca/`, `refs/heads/orca`, `landedCommit`, `second parent`,
`--no-ff`, `is-ancestor` over `src/`): the only hit is `controller/executionFormatFailure.ts:31`, an `is-ancestor` of a
checkpoint's accepted base against its restored HEAD, unrelated to Orca's landing. ccloop reads `refs/orca/runs/<runId>`
(`savedResultRecovery.ts:236`, `materialize.ts:127`), which this design keeps. **Nothing in ccloop assumes Orca merges the
attempt**; the attempt commit and its subject stay ccloop's. No repin.

## 3. Invariants

- **I1 (shape).** Every landing Orca makes on `orca/<g>` after this change — D, D-multi (each directory), R (reconciled), and
  operator acceptance — is a commit with exactly one parent, the tip it was produced on; its tree is the tree today's merge
  would have had (same merge machinery, same ledger files).
- **I2 (identity).** Its message's last paragraph holds `Orca-Run: <runId>` and `Orca-Attempt: <the attempt landed in this
  repository>` (plus the existing `Orca-Group`, `Orca-Task`). Within one run there is at most one Orca-made commit carrying
  that `Orca-Run` per repository (CAS from a tip that `findLanding` just proved has none).
- **I3 (retention).** Before the compare-and-swap that publishes a landing, `refs/orca/runs/<runId>` in that repository
  holds the attempt (`pinAttempt`, create-only; already true for v2 runs). The attempt therefore stays fetchable and
  `Orca-Attempt` never names an unreachable object. No second ref family is introduced.
- **I4 (recovery).** A run whose landing was published but not recorded is recognised, without a person, from the
  first-parent chain `base..tip`: a commit carrying `Orca-Run: <runId>`, or — only for landings made before this change
  without that trailer (before #277) — a two-parent commit whose second parent is the attempt. No other outcome blocks.
- **I5 (compatibility).** Landings already made as merges stay valid and readable; nothing rewrites them; code that needs
  "the run's own change" reads `drive.attemptSha` (true for both shapes), never `landed^2`. Mixed groups (early tasks merged,
  later ones squashed) need no record of which scheme each used.
- **I6 (undo).** Every `undo.how` Orca writes for a landing after this change is a plain `git revert --no-edit` of the
  landing commit, never `-m 1` and never the bare attempt sha.

## 4. Producing a landing

One helper replaces the four copies of "merge, write ledger, commit" (`stepD`, `produceMultiMerge`, `mergeOnTip`; R builds
its tree differently but ends the same way):

```
landingCommit(worktree, old, message): sha
  tree  = git write-tree                      # the index after `merge --no-ff --no-commit` and the ledger `add -f`
  sha   = git commit-tree <tree> -p <old> -m <subject> -m <trailers>   # ORCA_IDENTITY, QUIET_GIT
```

- **The merge itself is unchanged**: `git merge --no-ff --no-commit refs/orca/incoming/<runId>` in the detached landing
  worktree. Conflict detection (`--diff-filter=U`), `merge --abort`, the hand-off to reconciliation (`beginReconcile` →
  `materialiseConflict` re-runs the merge in a private copy from the incoming ref), and the post-merge check (R2, run on
  `next` before the swap) are all untouched: they never looked at the produced commit's parents. Only the final
  `git commit` (which made a merge because of MERGE_HEAD) becomes `write-tree` + `commit-tree`. The landing worktree is
  removed with `worktree remove --force` as today (`workspace.ts:120-124`), so the unfinished merge state is discarded.
- Why not `git merge --squash` + `git commit`: `--squash` leaves no MERGE_HEAD, so `merge --abort` no longer cleans a
  conflict (every conflict path would change), and `git commit` refuses a result equal to `old` unless `--allow-empty`.
  `commit-tree` has neither problem, and it is already how R (`rebuildMergeCommit`), the `squash` integration
  (`integrationPass.ts:384`) and dir placement (`dirPlacement.ts:467-469`) make commits — one way across the codebase.
- R: `rebuildMergeCommit` (`scheduler/reconcile.ts:459`) becomes `commit-tree <reconciled tree> -p old` (renamed
  `rebuildLandingCommit`; the incoming-ref parameter goes away). Its only caller is `driverLanding.ts:1065`.
- **Pin before publish (I3).** Each producer calls `pinAttempt(repo, repo, runId, attemptSha)` after the incoming ref has
  put the attempt's objects in the repository and before `compareAndSwap`. For a v2 run this is one `rev-parse` that finds
  the ref already there. A refusal (`run-ref-conflict:<sha>`) blocks the run at D/R with that reason, as C does.
- **Trailers.** `landingTrailers(run, attemptSha)` appends `Orca-Attempt: <attemptSha>`; in a multi run each directory's
  commit names that directory's attempt (as its merge's second parent did). R names the run's own attempt (the merge's second
  parent was the incoming ref = `drive.attemptSha`); the reconciler's attempt stays in the reconcile decision's evidence, not
  in a trailer, because it lives only in the private copy.
- **Author.** The commit is Orca's (`ORCA_IDENTITY`), as every landing merge is today. The agent's own commits remain
  readable with `git log <base>..refs/orca/runs/<runId>`.

Cost: the same merge; `write-tree` + `commit-tree` instead of `commit` (one more process, no hooks either way); one
`rev-parse` for the pin. No measurable change.

## 5. Crash recovery by trailer

`findLanding(repo, base, tip, runId, attemptSha)`:

```
git log --first-parent --format=%H%x00%P%x00%B%x1e <base>..<tip>      # one process
hit = the OLDEST entry whose message has a line exactly "Orca-Run: <runId>"
      or whose parents are exactly [p1, attemptSha]                    # pre-#277 merges only
→ hit's sha, or null
```

- **No reachable-but-unknown block.** The `is-ancestor` pre-check and the `landing-outcome-unknown` throw go. Under squash the
  attempt is never an ancestor of `orca/<g>`, so the check no longer says anything; when no commit names the run, nothing of
  Orca's landed and D produces it. Death between CAS and `markLanded` (the only case recovery exists for) always leaves the
  trailer on the chain. `landing-outcome-unknown` remains only in `schedulerBridge.ts`.
- **A person merged the attempt themselves** (the case that used to block): the produce step's merge says "Already up to
  date", the landing is a commit holding only the run's ledger (or, with no ledger rows, a commit equal in tree to `old` —
  `commit-tree` allows it), and the run is recorded as landed. The work is on the branch, so recording it is right, and no
  person is needed.
- **A person rewrote `orca/<g>`** between the death and the restart: a rebase (which drops merge commits but keeps ordinary
  ones with their messages), an amend of the message body that keeps the trailer, a squash of several task commits (git
  concatenates their messages) — the trailer survives and the rewritten commit is found. Today a rebase loses the attempt's
  ancestry and the run would land a second time. If the person deleted the trailer or dropped the commit, the run lands again;
  that is what their history says.
- **Uniqueness.** Orca makes at most one per run (I2). A duplicate exists only if a person copied the commit
  (`cherry-pick -x` keeps the body); the oldest hit is the one Orca published, so it is taken. `git revert` does not copy
  trailers, so a reverted landing is still found (the revert is a later commit; the landing is the hit).
- **Matching** is a whole line `Orca-Run: <runId>` in the message (as `dirPlacement.ts:459` `carriesTrailer` does). The
  helper moves to `landingMessage.ts` and `dirPlacement.ts` imports it, so the rule lives in one place. `%B` parsing avoids
  depending on a git version for `%(trailers:…)`.
- Cost: today one `is-ancestor` on every D visit plus a `rev-list` on a hit; now one `git log` of the group's first-parent
  chain since the run's base (tens to a few hundred short messages). Same order.
- `landedUnrecorded` (`driverHandoff.ts:519-541`) calls the new signature; its "cannot answer → treat as landed" catch stays
  for a missing repository or broken git, and no longer fires for an Orca crash.
- Operator acceptance keeps its exact-sha recovery (`is-ancestor staged.next tip`): the staged commit is recorded before the
  swap, so it needs no search.

## 6. Readers that change

### 6.1 `otherSideOfWeb` (`driverLanding.ts:751`)

`netChangeSet(targetRepo, other.drive.base, other.drive.attemptSha)` instead of `${landed}^2`. Equal for every merge landing
(D's and R's second parent is the incoming ref = `drive.attemptSha`), and correct for squash landings where `^2` does not
exist. The object is present: v2 runs keep `refs/orca/runs/<runId>`; old v1 landings keep it reachable as a merge parent;
new v1 landings are pinned by I3.

### 6.2 Operator acceptance undo text (`acceptAttemptDriver.ts:190,203`)

`git revert --no-edit <the commit on orca/<g> whose Orca-Run trailer is <runId>>`. The ledger is written inside the commit it
describes, so the commit cannot name its own sha; the trailer description is exact and findable (`git log --grep`), and the
panel shows `landedCommit` beside it. Already-written ledger rows keep their `-m 1` text, which is right for the merge they
describe.

### 6.3 Comments and user-facing text

`landingMessage.ts:12` ("found by its `Orca-Run` trailer"), `driverLanding.ts:57-60,443-444,727-730`,
`scheduler/reconcile.ts:452-458`, `scheduler/ledgerWiring.ts:101-102` ("the single commit this reconciliation puts on …"),
`web/src/locales/en.ts:1384` and `zh.ts:1202` ("each task lands on it as one commit, `<taskId>: <goal>`; the attempt is kept
under refs/orca/runs/<runId>"), `README.md:622`.

### 6.4 Debug closing's default undo (`debugClosing.ts:78`)

Today `git revert --no-edit <attemptSha>`: it reverts only the attempt's last commit (ccloop's `attempt.base` is `attempt^`,
which may be the agent's own commit, `attemptPin.ts:19-21`), so it under-reverts a multi-commit attempt. With squash the exact
undo is the landing commit, named as in §6.2 (`… whose Orca-Run trailer is <fixRunId>`), still suffixed `ORCA_GENERATED` as
`corrections/derive.ts:96` records. The ledger's lexical gate accepts this shape today (it is the same form as §6.2's
current text).

## 7. Integration into the target stays a merge (when the person chose `merge`)

`computeNew` (`integrationPass.ts:376-397`) is the person's choice per project: `--method merge` or `--method squash`.
Keep both as they are:

- With squash landings, `--method merge` puts N task commits + one `orca: integrate <g>` on `main` (6 tasks → 7, against 13
  today). The integrate merge keeps `orca/<g>` reachable from `main`, which is what makes the group branch safe to delete,
  lets `git log --first-parent main` show one line per group, and keeps every task revertible on `main` by a plain revert.
- `integratedCommit`'s readers (`checks/range.ts:24-66`: a merge ⇒ diff against its first parent; `migrate.ts`,
  `webService.ts:1797`, `requirementReview.ts:860`) and the integration's own idempotence (`lastIntegrated`, the pending
  record) are group-level and unchanged.
- A person who wants one commit per group already has `--method squash`. Collapsing the integrate merge too would remove the
  person's choice and make "which tasks are on main" answerable only from Orca's records; no gain over what the task-level
  change already gives.
- `historyExpectation` (named-source delivery) builds its merges from pinned source refs and only reads the group tip's tree
  (`historyIntegration.ts:52-90`); unaffected.

## 8. Compatibility, migration, rollout

- **No migration, no record field.** Old merge landings are left as they are. The only two readers that interpreted the
  shape are made shape-agnostic (§5, §6.1); everything else reads `landedCommit` as "a commit whose tree holds the task",
  true for both. A per-landing `scheme` field would have no reader (Rule 2).
- **In-flight runs at upgrade.** `collected` runs (a post-merge check in memory is lost on restart anyway) re-produce as
  squash. A run that died after an old-code CAS is found by its trailer (post-#277 merges carry `Orca-Run`) or, before #277,
  by its second parent. A `reconciling` run finishes through the new `rebuildLandingCommit`. A staged operator acceptance
  whose `next` is an old merge recovers by its exact sha.
- **Rollout**: ordinary release (`orca release build/use`, `orca panel restart`). No ccloop change, no repin, no schema
  change, no config flag: there is no reason to keep the merge shape selectable (it is strictly harder to read, undo and
  recover).
- **External writers (Rule 17).** None new: the commits and `refs/orca/runs/<runId>` are written into the registered target
  repository as today; I3 only extends the existing create-only pin to v1 runs (spec of change-sized runs §9 already registers
  the ref, its residue and that it is kept).

## 9. Test plan

Failing observations on current main (each becomes a criterion; mutation named per Rule 9):

| # | Criterion (file) | Today | After | Mutation that must turn it red |
|---|---|---|---|---|
| T1 | A 3-task group: `git log --format=%s base..orca/g` is exactly `c: …, b: …, a: …`; `rev-list --min-parents=2 base..orca/g` is empty (new, `driverLanding.test.ts`) | 6 lines incl. bare `ship`; 3 merges | passes | produce with `git commit` (merge) again |
| T2 | X1 rewritten: `rev-list --parents -n1 tip` = `[tip, old]`; body = `Orca-Group/Task/Run` + `Orca-Attempt: <attemptSha>`; `refs/orca/runs/<runId>` = attemptSha (`driverLanding.test.ts:27`) | `^2` = attempt | passes | drop the `Orca-Attempt` line |
| T3 | Undo: `git revert --no-edit <landedCommit>` on the tip exits 0 and yields `old`'s tree outside `.decisions/` (new) | fails: "is a merge but no -m option" | passes | — (observes the shape) |
| T4 | `git show --format= <landedCommit>` lists the task's file (new; guards `criteriaReview.ts:76`'s instruction) | empty for a clean merge | passes | — |
| T5 | Death at `D-after-cas`, restart: one landing, recorded once (existing `offPlanWriteRecord.test.ts:103`, `driverDecisions`, `debugClosing.test.ts:367` now run the trailer path) | passes via `^2` | passes via trailer | `findLanding` ignores the trailer → second landing, red |
| T6 | Death at `D-after-cas`, then the branch is rewritten (replay the landing with `commit-tree` onto the same parent with a new date, as a rebase would), restart: recorded as the rewritten sha, no second landing (new) | n/a (today: attempt still ancestor only if parents kept) | passes | match by sha/parents only |
| T7 | Legacy: a two-parent merge with no trailer whose `^2` is the attempt, built by hand at `D-after-cas`; restart records it (new) | passes | passes | delete the parent branch of the matcher |
| T8 | A person merged the attempt into `orca/g` before D: the run lands (ledger-only commit), not `recovery-blocked` (new) | `landing-outcome-unknown` | passes | restore the throw |
| T9 | Multi-dir rewrites (`multiDirLandingD.test.ts:162,163,192,209,215,270,367`): each directory's commit has one parent and `Orca-Attempt` = that directory's attempt; after the crash test exactly one commit per directory carries `Orca-Run` | `^2` | passes | write the primary's attempt into every directory's trailer |
| T10 | Reconcile rewrites (`driverReconcile.test.ts:67`, `driverReconcileDecisions.test.ts:74`, `tests/scheduler/reconcile.test.ts:171`): the reconciled landing has one parent `old`; `otherSideOfWeb` still names the other task (existing `driverReconcileN` tests) when its landing is a squash commit | `^2` | passes | `otherSideOfWeb` reads `landed^2` → throws on a squash landing |
| T11 | Acceptance (`acceptAttemptLanding.test.ts`): one-parent commit; ledger `undo.how` starts `git revert --no-edit ` and contains `Orca-Run trailer is <runId>`, no `-m` | `-m 1` text | passes | old text |
| T12 | Debug closing (`debugClosing.test.ts:127` + its undo assertion): undo names the landing by trailer | attempt sha | passes | old text |
| T13 | A v1 run (no `runRef`) landed and cleaned up: `refs/orca/runs/<runId>` holds the attempt, `cat-file -e <attempt>` succeeds (new) | ref absent | passes | skip the pin |
| T14 | `landedUnrecorded` (`driverHandoff.test.ts`): a squash landing not recorded answers true; none answers false | — | passes | `findLanding` returns null always |

`tests/scheduler/sandbox.ts:767,940-963` documents the old scheduler's second parent; it is the old scheduler's fixture and is
left alone unless a selected test fails on it. Gate: `npm test -- --base main` (Rule 18); report selection and deferrals.

## 10. Out of scope

- The `orca: integrate` merge on the target (§7), `historyExpectation` merges, integration-conflict merges
  (`integrationResolve.ts`), and `materialiseConflict`'s conflict commit in the private copy.
- `schedulerBridge.ts` `confirmLanding` (no writer of `landing` outbox rows remains); its `landing-outcome-unknown` stays.
- Deleting `refs/orca/runs/<runId>` with a group's gc: it is never deleted today; squash adds no objects (the attempt was
  already reachable from the branch), so retention cost is unchanged. A ref-reclaim pass belongs with the owned-storage
  retention work, not here.
- Rewriting existing groups' history into squash form.
- That reverting a task also removes its `.decisions/<runId>.jsonl` (true of `revert -m 1` today as well).

## 11. Judgement calls (for the reviewer)

1. `merge --no-ff --no-commit` + `commit-tree` rather than `merge --squash` (§4): keeps conflict handling byte-for-byte and
   never refuses an empty result.
2. Reuse `refs/orca/runs/<runId>` for retention instead of a new `refs/orca/attempts/*` family; extend the pin to v1 runs.
3. No per-landing scheme field; detect legacy only inside `findLanding`, by parents, at zero extra cost.
4. Drop the `landing-outcome-unknown` dead end in the driver; a person-merged attempt lands as a ledger-only commit.
5. Oldest trailer hit wins on duplicates.
6. Integration `--method merge` stays a merge.
7. Debug closing's default undo moves from the attempt sha to the landing commit (it under-reverted multi-commit attempts).
8. Commit author stays `ORCA_IDENTITY`; no `Co-authored-by` for the agent.

Verification status of this spec: the git behaviours it relies on (a clean merge's `git show` is empty under `--cc`;
`git revert` of a merge needs `-m`; `rebase` without `--rebase-merges` drops merge commits; `commit-tree` accepts an
unchanged tree) are git's documented behaviour and were **not** re-run in this session — T3, T4, T6 and T8 observe them.

---

## Rev 2 — corrections after the independent review (2026-12-19, same session; base `aa3484e27`)

The text above is kept verbatim. The coordinator adopted every review finding; each correction below supersedes the section it
names. Where rev 1 and rev 2 disagree, rev 2 holds.

### R2-B1 (supersedes §5 "the search" and "No reachable-but-unknown block")

- `findLanding` drops `--first-parent`: one `git log --format=%H%x00%P%x00%B%x1e <base>..<tip>` over **all** commits in the
  range. A commit Orca made that a person's merge moved onto a side branch is still Orca's landing and is adopted.
- Hit, in order of `git log --reverse --topo-order` (oldest first): a message with the exact line `Orca-Run: <runId>`, or a
  commit with exactly two parents whose second is the attempt (pre-#277 merges).
- **One narrow block stays.** No hit, but `.decisions/<runId>.jsonl` is in the tip's tree: the run's ledger landed but no
  commit names the run (a person rewrote the message, or folded the landing into another commit with an
  interactive-rebase `fixup`, which keeps only the other commit's message and so drops the trailer). Orca cannot name the landing and must not land twice, so it throws
  `recovery-blocked: landing-outcome-unknown`. Dir-flow groups write no `.decisions/` file and are unaffected (they re-land,
  as §5 says). No hit and no ledger file: nothing of the run landed; D produces it.
- New criterion T15: after a death at `D-after-cas`, the landing commit S is moved off the first-parent chain (the branch is
  reset to a commit that merges S as its second parent); a restart must adopt S or block, never make a second landing.
  Mutations: restore `--first-parent` (→ a second landing, red); remove the ledger guard with S's trailer stripped (→ a second
  landing, red).

### R2-S1 (completes §9's inventory)

Also rewritten (they assert `^2` or the merge shape of a driver landing): `acceptAttemptLanding.test.ts:115-118`,
`changeSizedReaders.test.ts:117`, `driverDecisions.test.ts:39,92,140`, `driverHandoff.test.ts:487,524`,
`driverPostMergeRecord.test.ts:44`, `tests/flow/reconcileFlowDecisions.test.ts:71`, `debugRepro.test.ts:521`.
`driverPostMergeRecord.test.ts:130-135`'s check script exits 0 when `HEAD^2` is missing (that is how it tells ccloop's attempt
run from the post-merge run); under squash it would never go red. It is rewritten to read the attempt from the landing's
`Orca-Attempt` trailer (absent in ccloop's own run → exit 0) and to diff explicitly: the sibling's side is `attempt..HEAD`,
the task's own side is `merge-base(HEAD^1, attempt)..attempt`.
Checked and left unchanged: `tests/control/fixtures/crashCase.ts:29` counts merges on `orca/w` made by the old scheduler's
landing-intent path (`recovery.ts` → `schedulerBridge.ts`), not by the driver; `multiDirLandingJournal.test.ts:48` counts the
group-level integration's merges (`multiLanding.ts`), which stay merges (§7).

### R2-S2 (supersedes §6.1)

`otherSideOfWeb` reads the other run's change as `netChangeSet(targetRepo, ${landed}^1, landed)`: the net change that landing
made on the branch. It holds for both shapes (a merge's first parent and a squash commit's only parent are the tip it landed
on), needs only the branch's own objects, and so a reconciliation never depends on attempt retention. The only extra paths it
can name are `.decisions/<that run>.jsonl`, which no conflict ever involves (one file per run).

### R2-S3 (supersedes §4 "Pin before publish")

`pinLanding(repo, runId, attemptSha)` = `pinAttempt(repo, repo, runId, attemptSha)`; a refusal throws
`ControlError("recovery-blocked", "run-ref-conflict:<held sha>")`, which the driver records as the step's block. It runs
immediately before each compare-and-swap that publishes a landing, after any post-merge check, so a pin is left behind
without a landing only when that swap finds the tip moved (and the next round lands the same attempt):

| Path | Where |
|---|---|
| D, fresh produce (`landOnTip` callback in `stepD`) | at the end of the produce callback, after the commit is made and only when it is returned for an immediate swap (not when the check is deferred) |
| D, deferred post-merge check (`stepD`, `checked.old === old`) | before its `compareAndSwap` |
| D-multi (`stepDMulti`) | once per produced directory, in that directory's repository with that directory's attempt, after the plan is journaled and before the swap loop |
| R (`finishReconcile`) | in `targetRepo` with `drive.attemptSha` (its objects are there: D fetched the incoming ref before the conflict), before `landOnTip` |
| Operator acceptance (`mergeOnTip`) | after the incoming ref is set, for the accepted sha |

v2 runs were pinned at C with `runRef.sha === attemptSha` (`executionDriver.ts:1245-1248,1265-1268`), so every D/R pin of a
v2 run is a `rev-parse` no-op; it pins only v1 runs. Acceptance: a v2 snapshot's attempt was pinned by
`ensureSnapshotV2Pinned` to the same ref, so the second pin is a no-op. A v1 snapshot is rebuilt as a new commit; a
`run-ref-conflict` would need a v1 run (none since ccloop reads v2) whose D pin was taken and whose swap then never happened
before the run was settled failed (a moved tip retries D; only a later post-merge or conflict block can follow). If it
happens it refuses the acceptance with `run-ref-conflict:<sha>` by name rather than moving the ref.
The comment at `driverLanding.ts:401` ("The attempt is an ancestor of the tip here") becomes: the recovered landing's run is
still `collected`, so its `refs/orca/incoming/<runId>` (cleanup has not run) and, for v2, `refs/orca/runs/<runId>` keep the
attempt's objects in `targetRepo`; `guardedOffPlan` diffs `base..attemptSha` there and, being information only, logs and
records nothing if it cannot.

### R2-S4 (supersedes T13)

T13 proves reachability, not presence: after the v1 run's cleanup, `git -c gc.reflogExpire=now reflog expire --all` and
`git gc --prune=now` in the target, then `cat-file -e <attempt>` succeeds. Mutation: skip the pin → the object is pruned, red.

### R2-S5 (amends T3, T4)

T3 and T4's mutation: produce with `git commit` (a merge) again → T3 fails ("is a merge but no -m option") and T4's
`git show` lists nothing.

### Nits

- N1: the single rule is `landingCommit(repo, tree, old, message)` with the message built by one function from
  `(store, run, kind, attemptSha, suffix)`; `write-tree` stays with the worktree callers (D, D-multi, acceptance). R passes the
  reconciled tree.
- N2: trailer matching is the exact, unindented line `Orca-Run: <runId>` (no trimming), in one leaf helper used by
  `findLanding` and `dirPlacement.ts`. `git commit --fixup`/autosquash keeps only the target's message, so a fixup of a landing
  drops nothing, but squashing a landing *into* another commit drops its trailer (→ the R2-B1 ledger guard).
- N3: honest cost: today the common case (nothing landed yet) is one `merge-base --is-ancestor`; now it is one `git log` that
  reads every commit message in `base..tip` (the group's landings plus any person commits since the run's base; a
  continuation keeps its predecessor's base, so the range can span the group's whole history). One process, O(commits in
  range) bytes; for a group of tens to hundreds of tasks this is milliseconds, but it is more than today.
- N4: the undo is runnable as written:
  `git revert --no-edit $(git log -1 --format=%H --grep='^Orca-Run: <runId>$' orca/<groupId>)`, made by one function and used
  by acceptance and debug closing. `src/ledger/undoExecutable.ts` accepts it (`revert` followed by `--no-edit` is the command
  shape, `hasCommandShape`).
- N5: `criteriaReview.ts:76` says `git diff <landed>^1 <landed>` (correct for both shapes).
- N6, N7: their text did not reach the spec author in this session; to be recorded by the coordinator.
- N6 (coordinator, 2026-12-19, from the independent review): with integration `trigger: task` plus `method: merge` (as in
  `scripts/live-multi-dir-acceptance.ts:391`) each task still puts two commits on main -- its landing and an integrate merge
  -- so the tester's commit count improves less in that mode than the 13 -> 7 figure in section 7 suggests.
- N7 (coordinator, 2026-12-19, from the independent review): in stepD's found path `markLanded` receives the staged pending
  entries, so an R-recovered landing found through stepD loses `reconcileFlag`, which is held only in memory
  (driverLanding.ts around 1007-1059). This predates the change and the change does not alter it.
