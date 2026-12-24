# Retire the pre-existing-failure report and its question (tester #802; supersedes L2 of the 2026-11-18 design)

Orca session `59935efd`, 2026-12-24. Direction approved by the person on 2026-12-24 (「都按你的建议走」). It replaces L2 of
`2026-11-18-preexisting-failures-design.md` and that document's corrections about L2; L1, L3 and L4 stay.

## 1. Why

A contract asks the agent to report a check that is red before its change, with a fixed marker and the command as prose. The
report becomes a row on the group with three answers for a person. In this machine's control store (15 groups, 82 runs) it
was made 7 times: 6 for an intermittent test planted by paid acceptances, 1 for a check that was red because the feature did
not exist yet. No row was ever answered, and no report ever led to a base run. #802 is the next repair of the same path
(after #402, #466, #504, #537, #616 and #719): the command is prose, so matching it to a check keeps failing.

Orca learns the same fact without asking anyone: a failed required check is run once at the group's base (L3), a red group
acceptance is compared with the base, and a check red once and green on a whole re-run is judged intermittent.

## 2. What goes

- **G1.** The contract line. It belongs to loop plan versions 4 and 5 alone, by a gate of its own; the off-plan line stays from
  version 4 on. Version 6 is defined once, with this change and the setup wording of `2026-12-24-checks-decide-design.md`
  (S8), before any panel is built from it: a stored recipe must re-expand byte for byte, so a second edit of version 6
  would block every group that uses it. The web names and pins of a plan version (labels, disciplines) gain version 6.
- **G2.** Reading the marker: the module `preexistingFailure.ts`, its recording when a run is collected, the base run a
  report asks for, and the requirement review's wait for that run.
- **G3.** The answers: the command `orca group preexisting-failure`, its verb, route, payload, result, four error codes, the
  brief's waiting lines and the group's web card and count.
- **G4.** The review's `allow-fix` exception in `relativePasses` (its cost is in §4).

## 3. What stays

- **K1.** L3: the base run of a failed required check, its line in the next attempt's evidence and its live note. L4: the
  checks known to be red at a group's base.
- **K2.** The requirement review is still told each check a task of the group failed that Orca then found red at the
  group's base: one line per command, from the base runs alone. The check is the one the failed run is remembered by
  (`rejectionOf`: its final attempt's stored rejection, else `lastFailure`), the same one the base run was asked for.
  Reading only `lastFailure`, as today, misses every run that failed on its only attempt.
- **K3.** Old records. Activity rows of kind `preexisting-failure` stay in the store and in the activity list with their
  label. A stored answer in a group body is ignored; the body still decodes. A stored success of the removed verb stays
  readable through `checks/retired.ts`, as for the verbs retired before it. No migration.
- **K4.** An agent may still say in its decisions that a check was already red; it is an ordinary decision, shown with the
  others.

## 4. What it costs

- A person can no longer answer "allow the fix" while a group runs, and nothing replaces what that answer did in code: a
  full suite red on the tip and red the same way at the base passes relative to the base, also when the requirement asked
  for the suite to be repaired and the work did not repair it. The report already shows the relative pass and both exits;
  a person who wants the repair sees there that it did not happen.
- An agent that finds a check red, repairs it and lands on its first run leaves no failed check, so the review is told
  nothing about it and judges the change from the diff and the requirement.
- The review no longer waits for a base run that is still pending; a fact that arrives later is not in that round.
- A bundled web page older than the server cannot answer a row that no longer exists; it is served by the same
release, so a reload is enough.

## 5. Acceptance

1. Version 6 contracts have no marker line; versions 1-5 re-expand to the same bytes.
2. A run that reports the marker records its decision like any other, and no activity row, base run or review wait follows.
3. A task's failed check that is red at the base is a fact in the review's prompt, also when the run had one attempt; one that is green there, or that no
   task of the group failed, is not.
4. A group with old activity rows and a stored answer still renders its view, brief, activity list and review, and the
   stored command result of that answer still reads.
5. The command and the route are gone: the CLI answers that the command is unknown, and the generated CLI document and skill
   references name neither.
6. `rg -i "pre-?existing[-_ ]?failure" src web/src` finds only: the constraint of versions 4-5 (`loopPlans.ts`), the activity
   kind and its labels (`activity.ts`, `valueLists.ts`, `webProtocol.ts`, both locales), the retired verb, L1's and the
   reviewer's prose, and comments about L3 and L4. The frozen lists under `docs/research/evidence/644-*.json` lose the verb.
