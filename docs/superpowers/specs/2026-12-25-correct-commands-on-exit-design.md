# Correct a stopped task's commands on its way out (tester #805, #807)

Orca session `1ada9bbd`, 2026-12-25, base `a0190002d`. Direction approved by the person on 2026-12-25 (「都按你的建议走」), including
the reversal of "not built: editing a stopped task's setup or checks" in `2026-12-24-checks-decide-design.md` §3.

## 1. What is wrong

A check or setup command is a guess written when the task is split, and it is frozen before anyone has run it. When it is
wrong, only a run shows it. In #807 the agent had finished (19 cases passed) and the check named a program the project does
not have. The person could not correct the command: `task set-loop` refuses a task that has run (`task-already-started`).
The ways left were another paid run against the same wrong command, or a new group. The ladder also paid again, because
`python -m pytest` without pytest exits 1 and is not recognised as a command that could not run.

## 2. Design

The work and the way it is judged are two things. Correcting the second must not throw the first away.

A stopped task already has two exits: `task accept-attempt` judges the saved attempt again without a model, and `task retry`
starts a new run. **The correction travels with the exit.** There is no third state in which a stopped task carries
commands its last run was not claimed under, so every identity check between a run's claim and its task's contract stays as
it is.

- **C1. Payload.** `accept-attempt` and `retry-task` take two optional lists, `checks` and `setup`: the task's whole new
  list, as `set-loop` takes it. `checks` has at least one entry. `setup: []` removes the setup. An absent list is unchanged.
  The CLI flags are `--check` and `--setup`, repeatable, and `--no-setup`. A payload that changes nothing is refused
  (`task-commands-unchanged`).
- **C2. What a correction changes.** One function, `replaceTaskCommands`, maps a task and the lists to its new contract. A
  loop task's recipe takes the lists in its inputs and is expanded again at its own plan version, so the constraint a setup
  brings and a document plan's own checks follow the plan; paths that earlier retries added are carried over. A
  hand-written contract takes them in `requiredChecks`, `buildTestCommands` and `setupCommands`. Nothing else changes:
  goal, paths, budget, agent, skills and dependencies stay.
- **C3. Record.** The correction is one more record in the chain that observed-path retries write
  (`observedPathAmendment.ts`), of schema `orca-task-commands-amendment-v1`: source run, both lists or null, previous and
  next hashes of the original and derived contracts, command and actor. The chain's rule holds for both kinds: a reader
  replays every record and blocks on any mismatch. The work item's two field names stay, for the stored data. The
  writer's shared tail (derive, new snapshot, records, work item, re-read) is one function for both kinds.
- **C4. Retry.** The record is written inside the retry's transaction where an observed-path record is, after the failed
  run's identity was checked against the old contract. The next claim reads the new one. It is refused together with
  `allowObservedPaths` or `after` (`task-commands-not-combined`): one correction per source run.
- **C5. Accept.** The command stores the lists in its intent. The driver judges the merged tree with the corrected lists.
  The record is written in the same transaction that records the landing, so a refused acceptance leaves the task as it
  was. The landing's ledger decision, the acceptance proof and the activity row name the old and new lists. A restart
  merges and judges again, as today. After the landing, group acceptance reads the corrected contract like any other.
- **C6. One command.** `accept-attempt` on a run that is still `blocked` on a terminal failure closes its accounting first, in
  the same transaction and by `close-run`'s own rule and refusals. The closure names the accept command as its receipt.
  Today a person has to send `close-run` first.
- **C7. Who.** Checks are the acceptance criteria: `checks` on a retry is human-only (a person token on the socket), and
  `accept-attempt` already is. `setup` on a retry is any attended agent's. A run Orca dispatched sends neither.
- **C8. Where it does not apply.** A folder or multi-directory group is refused (`task-commands-unsupported`); its checks are
  mirrored per directory and setup is not supported there.
- **C9. Being told.** A task whose required check failed also names the accept command with its check list filled in and
  the failed one marked for correction; `accept-attempt` is offered while the run is still `blocked`. A `setup-failed` task,
  which names nothing today, names the retry with `--setup`. `set-loop`'s `task-already-started` names both commands.
- **C10. The ladder.** `couldNotRun` also answers true when the failing command runs `python… -m <tool>` for a known check
  program (pytest, mypy, ruff and the like, one list) and stderr holds the interpreter's own line `python…: No module named
  <tool>`. Any other missing module may be the task's own work, so it stays an ordinary failure.

## 3. Not built

- An agent reporting "this check is wrong, use that one" in a structured field. It needs a ccloop contract change and paid
  verification. With one PATH for every command (2026-12-24) these mistakes should be rare; build it when one recurs.
- Inferring a broken environment from equal output at the base and the attempt: a check with no output on failure
  (`grep -q`) looks the same there.
- Correcting sibling tasks at once. A sibling that has not run takes `set-loop`; one that has takes the same command.
- A form on the Web panel. The commands are shown there to copy.

## 4. Cost and limits

- A panel rolled back to a build before this one answers `recovery-blocked` for a group that holds such a record.
- An accepted correction lands on the person's word that the new checks judge the work. No verifier model runs, as with
  every `accept-attempt`.

## 5. Acceptance

1. Accept with a corrected check: the wrong check would refuse; the corrected one lands without a new run; the contract,
   the proof, the ledger and the next group acceptance name the corrected check.
2. A corrected check that is red refuses; the contract is byte-identical to before, and a plain retry is then taken.
3. Accept on a `blocked` run closes and lands in one command; one whose usage is unknown is refused as `close-run` refuses it.
4. Retry with `setup`, `setup: []` and `checks`: the next run's envelope carries the new contract. An earlier observed-path
   addition survives a correction, and a correction survives a later addition.
5. A loop task's setup constraint appears and disappears with its setup; a document plan's own checks remain; a
   hand-written task is corrected too.
6. An agent without a person token is refused `checks` on a retry and allowed `setup`; a dispatched run is refused both.
7. A chain record whose lists, hashes or source run were altered blocks the task by name.
8. The tester's exact pytest evidence is could-not-run; `No module named` for another module is not.
