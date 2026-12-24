# The checks decide: one PATH for every command, and a setup that only prepares (tester #807, #805)

Orca session `59935efd`, 2026-12-24. Direction approved by the person on 2026-12-24 (「都按你的建议走」), including the change to
the ruling of 2026-11-04 named in §3. Two repositories change: ccloop first, then Orca after the repin.

## 1. What is wrong

1. **A check does not run in the environment its person uses.** The panel's PATH is a fixed short list
   (`src/service/config.ts`: node's directory, the agents' directories, six system directories), and every check then runs
   through `sh -lc`, whose `/etc/profile` reorders it (`path_helper` on macOS puts `/usr/bin` first). Measured on this
   machine: `python3` is the system 3.9 in a check, Homebrew's in the panel and anaconda's in the person's terminal; `cargo`
   and `uv` are not found by a check at all. A check that passes in the terminal then fails in Orca for a reason no agent
   can repair (#807).
2. **A setup command decides the task.** One that exits non-zero ends the run before the agent starts, the ladder does not
   retry it, and the group stops. In #805 the setup was not needed: the project has no dependencies, and its checks pass
   without it. Three parallel tasks failed the same way, and a task that has run cannot be given other commands.

## 2. One PATH, read once from the person's login shell

- **P1.** `orca panel install`, `restart` and `release use` (it restarts) read the person's PATH by running their login
  shell once: `$SHELL -l -i -c` printing PATH between two markers, with only HOME, USER, LOGNAME, SHELL, TERM=dumb and the
  system PATH in its environment, stdin closed, its own process group, killed after 10 s. Nothing but PATH is read or
  stored: a person's shell may export API keys, and an exported key would change who pays for an agent's calls.
- **P2.** The stored service PATH is: the login shell's directories in their order (absolute, existing), then whichever of
  node's directory, the agents' directories and the system directories it lacks. The environment is built from a clean
  one, so the answer does not depend on the terminal that ran the command (the rule of issue #72 keeps holding).
- **P3.** A shell that cannot be read (no SHELL, an unsupported one, a timeout, no markers) is a warning. Install then
  uses today's list; restart keeps the stored PATH.
- **P4.** Checks and setup run through `sh -c` with the inherited environment: ccloop's required checks (both sites), its
  setup, its saved-result checks, and Orca's `executeCheck`. No profile runs per command, so nothing reorders PATH.
- **P5.** An agent's own shell must resolve the same programs. Codex runs its tool commands in a login shell unless told
  otherwise; ccloop's isolation passes the setting that stops it, if a real call shows the reordering (acceptance 6).
- **Limits.** Variables a person sets only in `~/.profile` (JAVA_HOME and the like) no longer reach a check of a panel that
  runs as a service. They never reached the panel or the agents. A foreground panel inherits its terminal.

## 3. Setup prepares; the checks decide

The ruling of 2026-11-04 (「对，就是第一类，这样分没问题」) made a failed setup stop the task for a person. It is replaced: the
person still gets a task whose setup failed, but only when its checks do not pass.

In ccloop:

- **S1.** A setup command that exits non-zero, is killed or passes its 15-minute cap stops the remaining setup commands and
  nothing else. The attempt goes on to the agent.
- **S2.** Setup still may not leave a change Git can see. Before the first command ccloop records HEAD, the index bytes and
  a tree of the worktree (through an index of its own). When HEAD, the tree or the index differs afterwards, by a command
  that failed or one that passed, ccloop puts all three back and says which paths it put back. If the worktree still differs, the run
  ends `setup-failed` as today, because the attempt's base cannot be trusted. Ignored files stay.
- **S3.** The planner and the executor are told, as data: which command failed or whose changes were put back, how, and the
  last 4 KB of its output; that the checks alone decide; and that whatever they need may be prepared inside the worktree in
  ignored paths, never installed outside it.
- **S4.** When the run then ends because a required check failed and this attempt's setup had failed, the stated failure
  cause is `setup-failed` with the setup's detail, and the check's evidence carries one line naming it. So Orca's ladder
  skip, its wording and its exits stay as they are, and the person sees both facts. The attempts inside the run keep their
  rule (the agent may do better with the evidence).
- **S5.** Unchanged: a setup that runs out of the attempt's own time ends the run out of time; a handoff or an abort during
  setup; the usage observation of a setup; the refusal of saved-result recovery.

In Orca, wherever it runs a task's checks itself (post-merge, group acceptance, its base runs, the landing watch, the
integration check, the criteria base run, the reproduce-first check):

- **S6.** A failed setup no longer keeps the checks from running. If every check passes, the outcome is a pass and the setup
  command stays in the record with its exit. If a check is red after a failed setup, the outcome is what it is today for a
  failed setup (could not run, unknown, or `setup: <cmd>`), never a red check: a red check in an unprepared directory proves
  nothing. A setup's Git-visible changes are not put back there: these are scratch trees or restored ones.
- **S7.** Loop plan version 6 words the setup constraint for S3 (versions 1-5 keep their bytes).
- **S8.** The split instruction says: give setup only when a manifest names something to install; it must write only inside
  the repository, in ignored paths (never a global, `--user` or `--break-system-packages` install); and when it creates an
  environment there, the checks name that environment's program.

**What it costs.** A task whose dependencies really cannot be installed now spends one agent attempt before it stops; today
it spends none. Not built, because the rule removes the need: editing a stopped task's setup or checks, repairing setup
automatically, running setup once before the parallel tasks.

## 4. Acceptance

1. Orca: install and restart store the login shell's PATH first and append what it lacks; a shell that hangs, prints
   nothing or is missing gives the warning and the old list (or the stored PATH) within the bound; no other variable of the
   shell reaches the files. Fakes only: no criterion runs the person's shell.
2. ccloop and Orca: a check whose program exists only in a directory placed first on PATH finds it, with an `/etc/profile`
   that reorders PATH present on the machine (macOS).
3. ccloop: a failing setup, a setup that leaves a tracked change, an untracked file, a staged file, a deletion or a commit:
   the agent runs, the worktree it sees equals the one before setup, a passing check ends the run `succeeded`, a failing one
   ends it `setup-failed` with the detail; a continuation's uncommitted work survives the restore byte for byte.
4. Orca: per site of S6, failed setup with green checks passes, and with a red check gives today's answer.
5. Contracts of plan versions 1-5 re-expand to the same bytes.
6. Paid, once: a real group whose setup fails and whose check needs none lands; Codex and Claude each report the
   `python3` the check resolves.
