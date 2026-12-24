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
starts a new run. **The correction travels with the exit**, so it takes one command, and it is written when that command is
accepted, in the command's own transaction. It is a statement about the task ("these are its checks"), not about one
judgement, so it stays when the corrected check turns out red: a later retry is judged by it too.

- **C1. Payload.** `accept-attempt` and `retry-task` take two optional lists, `checks` and `setup`: the task's whole new
  list, as `set-loop` takes it. `checks` has at least one entry. `setup: []` removes the setup. An absent list is unchanged.
  The CLI flags are `--check` and `--setup`, repeatable, and `--no-setup`. A payload that changes nothing is refused
  (`task-commands-unchanged`).
- **C2. What a correction changes.** One function, `replaceTaskCommands`, maps a task and the lists to its new contract. A
  loop task's recipe takes the lists in its inputs and is expanded again at its own plan version, so the constraint a setup
  brings and a document plan's own checks follow the plan; paths that earlier retries added are carried over. A
  hand-written contract takes them in `requiredChecks`, `buildTestCommands` (a build command that was never a check stays)
  and `setupCommands`. Nothing else changes: goal, paths, budget, agent, skills and dependencies stay.
- **C3. Record.** The correction is one more record in the chain that observed-path retries write
  (`observedPathAmendment.ts`), of schema `orca-task-commands-amendment-v1`: source run, both lists or null, previous and
  next hashes of the original and derived contracts, command and actor. A reader replays every record in order over the
  contract **and the recipe**, so two corrections and any earlier path addition all survive, and it blocks on any mismatch.
  Path records keep their own source rule (one per run, equal misses). A commands record names a run of the task; several
  may name the same run. The work item's two field names stay, for the stored data. The writer's tail (derive, new
  snapshot, records, work item, re-read) is one function for both kinds.
- **C4. Which contract a run was claimed under.** A blocked task may now carry a contract its last run did not. The chain
  answers: the run's contract is the one before the first record that names it. Retry compares the claim with that;
  `retryGrant.ts` already replays the chain so and takes several records per run. Every other exit that wants the claimed
  contract (a saved-result check) already refuses a stale one by name.
- **C5. The exits.** Retry writes the record where it writes an observed-path one; it is refused together with
  `allowObservedPaths` or `after` (`task-commands-not-combined`), and by name (`task-commands-unsupported`) where the retry
  continues the old attempt or starts none (a usage-stopped task, a saved-result run, a ceiling continuation). Accept
  writes it before recording its intent; the driver reads the task's contract as it always did, so nothing new is written
  after the branch moved. `acceptRed` is compared with the corrected list. A ceiling stop and an E-block, which a refusal
  puts back as they were, take no correction (`task-commands-unsupported`). An activity row names old and new lists.
- **C6. One command, and no race.** `accept-attempt` on a run still `blocked` on a terminal failure closes its accounting
  first, in the same transaction and by `close-run`'s own rule and refusals; the closure names the accept command as its
  receipt, which the two closure validators accept. While an acceptance is pending the task has one owner: `retry-task` is
  refused (`accept-attempt-pending`), and the automatic passes, which all read `terminallyFailedRun`, see no candidate.
  This race exists today between `close-run` and `accept-attempt`.
- **C7. Who.** Checks are the acceptance criteria: `checks` on a retry is human-only (a person token on the socket), and
  `accept-attempt` already is. `setup` on a retry is any attended agent's. A run Orca dispatched sends neither.
- **C8. Where it does not apply.** A folder or multi-directory group is refused (`task-commands-unsupported`); its checks are
  mirrored per directory and setup is not supported there.
- **C9. Being told.** A task whose required check failed also names the accept command with its check list filled in, the
  person edits the wrong one; for a loop task that is the recipe's list, without the checks its plan generates.
  `accept-attempt` is offered while the run is still `blocked`. A `setup-failed` task, which names nothing today, names the
  retry with `--setup`. `set-loop`'s `task-already-started` names both commands.
- **C11. Readers.** Four readers took a task's contract from the archived plan and so missed every amendment, `set-loop`'s
  included: the ladder's level 2, a debug group's source contract and input, and the integration check. They read the
  effective plan.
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
- After such a rollback a run that `accept-attempt` closed reads as `run-closure-invalid`.
- `accept-attempt` still refuses an attempt that modified a file its checks run. A corrected check that names a test file
  the attempt modified is refused so; one that names a file the attempt added is not.
- A `verify-saved-result` of a corrected task is refused as stale; `accept-attempt` is the way that judges by the new checks.

## 5. Acceptance

1. Accept with a corrected check on a `blocked` run: the wrong check would refuse; one command closes the run and lands the
   attempt without a new run; the contract and the next group acceptance name the corrected check. A run whose usage is
   unknown is refused as `close-run` refuses it, and nothing is written.
2. A corrected check that is red refuses; the correction stays, the view reads, and a plain retry is claimed under it. So is
   a second accept with other checks for the same run.
3. A retry while an acceptance is pending is refused, and no automatic pass takes the task.
4. Retry with `setup`, `setup: []` and `checks`: the next run's envelope carries the new contract. Two corrections of
   different lists both survive, an earlier path addition survives a correction and the reverse; the view shows the lists.
5. A loop task's setup constraint appears and disappears with its setup; a document plan's own checks remain; a
   hand-written task is corrected too.
6. An agent without a person token is refused `checks` on a retry and allowed `setup`; a dispatched run is refused both.
7. A chain record whose lists or hashes were altered blocks the task by name.
8. The combinations and states of C5 and the groups of C8 are refused by name; an unchanged list is too.
9. The ladder's debug group and the integration check carry the corrected checks.
10. The tester's exact pytest evidence is could-not-run; `No module named` for another module is not.

## 6. Plan

`taskCommands.ts` (the pure replacement) → the chain and its shared writer → closure → accept → retry and the pending guard →
the four readers → payload, permissions, CLI, hints, card → error codes, skill docs, generated docs. Each step has its
criterion first, and each branch an observed mutation.

## 7. Review

An independent review of the first version (2026-12-25) found that writing the record after the branch moved could leave a
landed attempt recorded as refused, that a pending acceptance and a retry could both act, that the chain lost an earlier
setup correction, and the four readers of C11. The first is why the record is written with the command.

An independent review of the code (2026-12-25, session 1ada9bbd) read the whole change; these are its corrections, all built:

- **C6 also binds a saved-result verification and a draft ladder.** `verify-saved-result` is refused as stale while an
  acceptance is pending, and the system-debug pass does not settle a draft ladder of that run until the acceptance ends.
- **C11 has a fifth reader:** a schedule made from a group saved the archived plan. It now saves the effective one, as the
  plan library does.
- **A second acceptance of a run.** A refused acceptance leaves its rebuilt commit pinned, so the next one, rebuilt at
  another time, was refused `run-ref-conflict`. A rebuild with the same parent and tree now uses the pinned commit.
- **C9 names the check that judged last:** after a refused acceptance the card shows that check, not the run's own.
- **`retry --after` under the old finite policy** changes the contract without a chain record, and a task whose run was
  re-granted or corrected then could not be read. It is refused by name (`after-changed-contract`). The defect is older than
  this change for a closed run.
- A person's correction sent through an agent is recorded as the person's.
