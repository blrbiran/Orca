# Orca writes the undo of landed work; shared criteria say who owes what

Orca session `df795fb6` (interactive), 2026-12-23. Base: Orca `f3351d758`. Tester issue #785.
Supersedes `2026-10-18-control-run-decisions-design.md` §2 (3) and §5 for every landing made after this change. The human
approved overturning that ruling on 2026-12-23 (「都按你的建议走」, answering a recommendation that named it).

## 1. Problem

A decision an agent reports is refused, and waits for a person, when its `undo.how` does not look like a command or name a
file. Since squash landing (#720) one task is one commit carrying `Orca-Run: <runId>`, and `revertLandingCommand`
(`src/control/landingMessage.ts`) already prints the exact command that undoes it. So the gate asks a model for something
Orca knows, checks the answer by its spelling, and hands the failures to a person who can do nothing useful with them:

- The check does not measure truth. Measured with `undoHowIsExecutable` at the base: "email already sent, see src/mail.ts",
  "production rows deleted, ask ops/dba" and "and/or" pass; "None needed." and #785's sentence fail.
- The group is done, landed and reviewed, and `orca status` still says one group needs a person (#785).

The second half of #785 is what made the agent write such an entry. A criterion traced by several tasks is copied whole into
each task's success condition. `cli-wiring` was told in its goal not to touch README and in its criteria that README must
document the commands. Of 77 criteria in ten recorded multi-task drafts, 25 were shared and 16 of those by tasks with
different write sets, so this is ordinary, not a drafting mistake to refuse.

## 2. Invariants

- I1. No decision an agent reports makes a person act. It is a record of a choice in work that already landed.
- I2. Every agent decision line in the ledger has an `undo.how` that Orca wrote from facts it holds, and it is true for the
  way that run landed.
- I3. Nothing an agent reported is dropped silently: its own undo text and every malformed entry stay readable.
- I4. A landing never fails or waits because of a decision entry (unchanged).
- I5. The ledger's own validation (`validateLine`) is unchanged for every other writer.

## 3. The undo

`normalizeAgentEntry` takes a required `undo: LandedUndo` in place of the agent's:

| how the run landed | `undo` Orca writes |
|---|---|
| one landing commit (D, R, operator acceptance) | `how` = `revertLandingCommand(groupId, runId)` |
| several directories written | `how` = "in each directory the task wrote (`a`, `b`): " + the same command |
| nothing changed, with the controller's measured proof | `kind: "no-change"`, `proof`, `how` = "nothing to undo: the task changed no file" |
| nothing changed, no proof | `how` = "nothing to undo: the task changed no file (`git diff --stat <base> <attempt>` prints nothing)" |
| a `dir` flow group (folder, no git target) | whatever is true for a copied-back folder: see §3.1 |

The reconciler's own entries are undone with the landing they are part of, so they carry the landed run's command.
`cost` and `blast_radius` keep the agent's strings when it gave non-empty ones; otherwise "one revert of this task's landing"
and "this task's landed changes". An entry with no `undo` at all is therefore complete.

The agent's own `undo.how` is kept as one `evidence` string, `agent's undo note: <text>`. The schema does not change, so older
readers still read the line. It is useful where a revert is not the whole story (a migration already run, a mail sent).
`debugPlan` prints it on its own line, and says that the undo command reverts the whole task, not one choice in it.

### 3.1 `dir` flow groups

Their decisions go to `flow_decisions`. The work branch lives in Orca's own copy and the files are copied back to the folder.
The undo must say what a person can do there. If the copy-back keeps a restore point, name the command that uses it;
otherwise name the work branch commit and say the folder itself is restored by hand.

## 4. Malformed entries

An entry that is not an object, has an unknown `kind` or `scope`, lacks a required field, or fails with its batch is still
stored in `pending_decisions` in the landing's transaction, but settled at once: `allowed`, by `orca`, with the reason
kept. It stays in the decision list with its text and reason and is never counted as waiting. No new state is added.
Work already landed; what is wrong is the form of a note about it, and no person can repair that better than the note's text.

## 5. Rows already waiting

Rows written before this change stay `pending` (no migration). `approve-pending-decision` accepts `undoHow` as optional; when
absent Orca writes the undo of §3 for the row's run. The CLI's `--undo-how` becomes optional, and the panel's row loses its
input box: one click approves. An explicit `undoHow` still passes the gate as before. The approve/reject verbs, the
`tier0Pending` counts and the attention row stay for these rows and can be removed once no store holds one; that removal
is recorded in the handoff, not done here.

## 6. Shared criteria

`withTracedCriteria` learns which other tasks of the draft trace each criterion:

```text
Acceptance criteria this task traces:
- AC3: <text>
- AC10 (shared with docs, cli-e2e-tests): <text>

A criterion marked shared is met by those tasks together, and is judged as a whole after all of them land. This task owes the
part its own goal and the success condition above describe. The rest belongs to the tasks named, which write:
- docs: README.md, test/audit-readme.test.js
Do not write those paths, and do not treat a missing part of theirs as a failure of this task or as a decision to report.
```

- The path list holds at most 10 paths per task and 10 tasks; what is cut is counted ("and 4 more").
- Paths this task may itself write are left out of the list, so the text never contradicts `targetPaths`.
- A criterion traced by one task keeps today's text byte for byte, as does a task with no shared criterion.
- Both expansions use it (`loopOf`, `loopOfMulti`; the multi form names `dir/path`).
- The final requirement review still judges every criterion in full. That is where a part nobody delivered is caught.

Refusing such drafts (the tester's option A) is rejected: 16 of 25 shared criteria would be handed back for a redraft that
costs a model call and gives the reviewer nothing it does not already check. Teaching the agent the `no-change` shape (option C)
is unnecessary: the agent no longer writes the undo.

## 7. Failing observations first

1. An entry with #785's undo text lands: a ledger line exists whose `undo.how` is the revert command, its evidence holds
   the agent's text, no pending row, group card `pendingDecisions` 0 and `needsYou` false. Red at the base.
2. The command in the landed line, run in a clone on the group branch, restores the tree before the landing (except
   `.decisions/`). Checked for D, R and operator acceptance.
3. An entry with no `undo`; an entry claiming `no-change` without proof: both written, neither pending.
4. An entry with an unknown `kind`: listed as allowed with its reason; nothing waits.
5. A row stored `pending` by the old code: approve with no `undoHow` writes the line.
6. The #785 draft expands to the text of §6 for `cli-wiring`; a draft without shared criteria is byte-identical to the base.

## 8. Not done here

- ccloop's instruction still asks for `undo`. Removing it means a ccloop release and a repin; Orca ignores the field's shape
  meanwhile. Do it with the next repin.
- `undoHowIsExecutable` keeps its rule for corrections, `orca dev correct` and the development ledger.

# Revision 1 (independent review, 2026-12-23)

Where this section and an earlier one disagree, this section wins.

- **R1 the target kind decides, per directory (§3, §3.1).** A repository is undone by the revert command. A folder (a dir group, a
  `dir` member of a multi group, a `dir` flow group) has no worktree a revert could run in, and no restore point: its earlier
  content exists only in the vault. Its undo takes this task's change out of the vault and applies it in reverse in the folder:
  `v="${ORCA_VAULT_DIR:-$HOME/.orca/vault}/<vaultId>.git"; c=$(git --git-dir="$v" log -1 --format=%H --grep='^Orca-Run: <run>$' orca/<group>);
  git --git-dir="$v" diff --binary "$c" "$c^" -- . ':(exclude).decisions' | GIT_CEILING_DIRECTORIES="$(dirname "$(pwd -P)")" git apply`.
  It refuses, changing nothing, when a file it must change was changed since.
- **R2 the text says where.** Repository: "on the branch that holds this work (`orca/<g>`, or the branch it was delivered to): " + the
  command. Several directories: each written one is named (work commits only, never a ledger-only commit), even when just one was
  written and it is not the primary, because the ledger line then sits in another repository.
- **R3 the ledger line goes with the revert.** The landing commit holds the run's `.decisions/` file, so reverting it on the group
  branch removes the line. That is right: the decision is no longer in force. History keeps it.
- **R4 the whole `undo` object is built by Orca**, so a missing one is complete. I3 covers the agent's undo note and entries that cannot
  be written; the agent's `ev`, `id`, `at`, `run` and `evidence` are still replaced, as before.
- **R5 nothing new waits, at all (replaces §4's list of cases).** The only downgrade in `validateLine` is an undo that is not
  executable, and Orca's is. What remains refused is malformed, so every entry a landing inserts is settled as it is inserted:
  stored `approved` with `allowed: { by: "orca", via: "landing", at, commandId: null, allowanceId: null }`. An entry staged by the
  build before this one and landed by this one is settled the same way. Consequence: approve and reject are refused on such a
  row as already settled.
- **R6 §5 is cut.** Old waiting rows keep today's approve form. "Allow this one" on the same row already clears it with one
  click and no undo text, so a second way is not worth code. Approve, reject and their counts can be deleted once no store holds a
  waiting row.
- **R7 the text of §6** no longer forbids writing (v4 plans allow off-plan writes) and no longer lets a verifier excuse a gap:

  ```text
  Acceptance criteria this task traces:
  - AC3: <text>
  - AC10 (shared with docs, cli-e2e-tests): <text>

  A criterion marked "shared with" is met by those tasks together, once all of them have landed. This task's own part is judged in
  full: whatever its goal, the success condition above or its target paths call for is this task's, and its absence is a failure.
  The rest is theirs, and a part missing there is not this task's failure:
  - docs writes README.md, test/audit-readme.test.js
  ```

  A path of theirs that this task's own targets cover is left out of the list; a wider one of theirs stays.
- **R8 a stored multi draft keeps the text its reviewer read.** Accept re-expanded a draft and compared the texts, falling back to
  no criteria at all. It now takes each task's success condition from the stored plan, so the contract equals the plan for a draft
  of any age and the comparison is gone. Failing observation: a stored draft with the old text of a shared criterion, accepted
  by this build, gives contracts equal to its plan.
- **R9 observations added**: every form of the undo passes `validateLine`; the repository command works on the group branch and
  on a branch the group was merged or squashed into; the folder command restores the folder, and refuses after a later edit.

# Correction 1 (2026-12-24, session `0bf4bcd6`): approve and reject are retired

Ruling: the person, 2026-12-24, chose "settle the old rows automatically and delete the whole flow". This replaces the last two
sentences of R6 (old rows keep the approve form) and carries out the ccloop half named in §8.

**Why now.** Since R5 nothing enters `pending_decisions` waiting. The verbs, routes, forms, counts and refusal codes that answer a
waiting row serve only rows older than that; the development store holds one, in an archived group whose commands are refused.

**Invariants**

- **C1 no store this build opens holds a waiting row.** Migration 30 → 31 settles each one the way R5 settles a new one: `approved`
  with `allowed: { by: "orca", via: "migration", at, commandId: null, allowanceId: null }`. The entry and its reason are unchanged.
  It is the last step for every older version too. Rows already approved, rejected or allowed are not touched.
- **C2 what a person did earlier stays readable.** The group's decisions still list approved, rejected and allowed rows. A
  correction that a reject recorded still names its `pendingId`; its debug group, close and withdraw read the row as before. A
  replayed or looked-up command written by a retired verb still returns its stored answer.
- **C3 one word for "waits for a person".** `card.pendingDecisions` counts flagged decisions only. The decisions view loses
  `pendingCount`, and a pending row's `state` loses the value `pending`.
- **C4 allowances keep path and flagged requests.** `allow-request` no longer takes a pending decision. A stored allowance of that
  kind stays listed and can be revoked; it matches nothing.

**Deleted**: verbs `approve-pending-decision` and `reject-pending-decision` with their routes, CLI commands, Web forms, service methods,
per-group serialisation and test seams; the debug group a reject opened by itself (a correction opens one as before); the
refusal codes only they used. The table and its CHECK stay: dropping a CHECK value means rebuilding the table for no reader.

**The agent's undo.** ccloop's prompt and Codex's output schema no longer ask for `undo`; an effect that a revert leaves in place goes
in `because`. Orca therefore stops reading it: `cost` and `blast_radius` are always Orca's sentences and no `agent's undo note` is
added. An answer that still carries `undo` is accepted and the field is replaced whole. This narrows R4 and I3.

**Rollback.** A release that knows only schema 30 cannot open the store after this. Restore the snapshot that `orca release use`
takes before it switches, then select the older release.

**Failing observations first**

1. A schema-30 store with one waiting, one approved, one rejected and one allowed row: after opening, none waits, the waiting one
   reads `allowed` by `orca` via `migration` with its entry unchanged, and the other three rows are byte-equal.
2. The same waiting row in a store from schema 14 is settled by the same open.
3. A group whose only open item was that row no longer needs the person: card, board, CLI list and history acceptance.
4. The two routes answer 404 and the two CLI commands are unknown.
5. A correction naming the `pendingId` of a rejected row still opens its debug group and still closes.

## Correction 1, revision 1 (independent review, 2026-12-24)

Every finding of the review was taken. These replace the text above where they differ.

- **C1** is one guarded UPDATE outside the `< 29` branch. A row whose body is not JSON is settled in state only; the open never
  fails on it. Group revisions do not move and no projection is bumped: each panel start has a new epoch.
- **C2** a command looked up by its id still returns its stored answer (`checks/retired.ts` keeps the two result shapes). A retired
  verb cannot be sent again, so nothing is replayed. The activity kind `debug-open-failed` stays readable; nothing writes it.
- **C3** nothing in `pending_decisions` waits for a person; `card.pendingDecisions` is the flagged count, and a flag still does not
  make a group need the person. `card.tier0Pending` and its reason `decision-tier0-pending`, and the history gate
  `history-decision-pending`, are deleted. The Results page loses its "decisions wait for you" item.
- The kept label no longer says "malformed": a settled old row may be well formed. The reason is printed beside it.
- A pending item's `undoHow` only filled the approve form, so the view loses it.
- **Rollback** the open takes its own snapshot (`reason: "migration"`) just before it migrates. Restore that one first, then select
  the older release, which is refused `release-store-schema-incompatible` until then. Work done after the snapshot is lost.
- **Accepted** an approve that crashed between its commit and its transaction left a ledger line and a waiting row. Both are now
  listed, the row as not in the ledger. A local-history group that is not archived and was held only by such a row can pass
  acceptance on the next pass.
- The ccloop repin ships in the same release. A run started by the older ccloop may still report `undo`; that note is dropped.
- **Observations added** a waiting row with body `{` settles and the store opens; a looked-up approve and reject command answer
  their stored result.
