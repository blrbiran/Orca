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
  system PATH in its environment, stdin closed, its own session, its group killed after 10 s. Nothing but PATH is read or
  stored: a person's shell may export API keys, and an exported key would change who pays for an agent's calls.
- **P2.** The stored service PATH is: the login shell's directories in their order (absolute, existing), then whichever of
  node's directory, the agents' directories and the system directories it lacks. An agent's `#!/usr/bin/env` interpreter is
  looked up on that PATH too, so nothing depends on the terminal that ran the command (issue #72's rule), and an agent
  starts with the interpreter it has in the person's own terminal.
- **P3.** A shell that cannot be read (no SHELL, an unsupported one, a timeout, no markers) is a warning. Install then
  uses today's list; restart keeps the stored PATH.
- **P4.** Checks and setup run through `sh -c` with the inherited environment. In ccloop: both required-check sites of
  `runLoop.ts`, the script string inside `SETUP_GATE_SCRIPT`, and the wrapper string of `verifySavedResult.ts`. In Orca:
  `executeCheck`. No profile runs per command, so nothing reorders PATH.
- **P5.** An agent's own shell must resolve the same programs. Measured 2026-12-24 with a marker `python3` first on PATH:
  Claude's shell runs it; Codex's (0.176.1) runs a login shell and gets `/usr/bin/python3`, and with
  `allow_login_shell=false` runs the marker. ccloop's Codex isolation passes that setting. A saved result written before it
  stays recoverable: the reader accepts the argument list with and without it.
- **Limits.** Variables a person sets only in `~/.profile` (JAVA_HOME and the like) no longer reach a check of a panel that
  runs as a service. They never reached the panel or the agents. A foreground panel inherits its terminal.

## 3. Setup prepares; the checks decide

The ruling of 2026-11-04 (「对，就是第一类，这样分没问题」) made a failed setup stop the task for a person. It is replaced: a
person gets such a task only when its checks do not pass.

One rule for both repositories:

- **S1.** Every setup command runs, also after one that failed, was killed or passed its own time cap: a group's setup is the
  union of its tasks', so one task's unneeded install must not keep another's needed one from running.
- **S2.** Setup may leave nothing Git can see. HEAD, the index and a tree of the worktree (built through an index of its own)
  are recorded before the first command. If they differ after the last one, or when setup is cut short (a handoff, an
  abort, the attempt's time), they are put back in this order: tracked files and `.gitignore` files first, then, under the
  restored ignore rules, the files that were not there before are removed, then the index entries. Ignored files stay. A
  leftover `index.lock` is removed. Index entries are compared, never index bytes: Git rewrites its stat cache on a read.
  When HEAD moved, or the tree still differs, the restore fails by name. The function lives in ccloop and Orca imports it
  (`ccloop/setup-tree`), as it does the test-outcome parser.
- **S3.** A red check after a failed setup command is a could-not-run named after that command, never a red check: a red in
  an unprepared directory proves nothing. A green check is green. A setup command that passed but whose visible changes
  were put back has not failed.

In ccloop:

- **S4.** The attempt goes on to the agent. The planner and the executor are told, as data: each command that failed and how,
  with the end of its output, and the paths that were put back; that the checks alone decide; and that whatever they need may
  be prepared inside the worktree in ignored paths, never installed outside it. The rejection a red check then causes
  carries one evidence entry, `setup command failed: <command> <how>`. The run's cause stays `required-check-failed`.
- **S5.** A failed restore (S2) ends the run `setup-failed`, as a failed setup does today: the attempt's base cannot be
  trusted. Unchanged: a setup that runs out of the attempt's own time ends the run out of time; a setup's usage
  observation; the refusal of saved-result recovery. Limit: after a controller crash during setup the tree is not put back.

In Orca:

- **S6.** The rule holds wherever Orca runs a task's checks itself. Post-merge check, base run, landing watch, integration
  check and criteria base run: S3's could-not-run is what each already answers for a failed setup. Group acceptance: after a
  failed setup a red check makes no comparison with the base and the acceptance is `failed` naming the setup; a base run
  whose setup failed records a green, never a red's identities or counts. Reproduce-first: red at the attempt after a failed
  setup is `setup-failed`; green there shows the environment works, and the base run is judged as always.
- **S7.** The ladder leaves out a run whose stored rejection carries S4's evidence entry (`setup-failed`, the wording and the
  exits it has today): another try would meet the same setup.
- **S8.** Loop plan version 6 words the setup constraint for S4 (versions 1-5 keep their bytes).
- **S9.** The split instruction says: give setup only when a manifest names something to install; it must write only inside
  the repository, in ignored paths (never a global, `--user` or `--break-system-packages` install); and when it creates an
  environment there, the checks name that environment's program.

**What it costs.** A task whose dependencies really cannot be installed now spends one run of the agent before it stops;
today it spends none. Not built, because the rule removes the need: editing a stopped task's setup or checks, repairing
setup automatically, running setup once before the parallel tasks.

**Correction (2026-12-25, session 1ada9bbd, base `a0190002d`).** "Editing a stopped task's setup or checks" is built after all:
the rule removes the need for a wrong *setup*, not for a wrong *check*, and only a run shows that a check is wrong. See
`2026-12-25-correct-commands-on-exit-design.md`. The other two stay not built.

## 4. Acceptance

1. Orca: install and restart store the login shell's PATH first and append what it lacks; a shell that hangs, prints
   nothing or is missing gives the warning and the old list (or the stored PATH) within the bound; no other variable of the
   shell reaches the files. Fakes only: no criterion runs the person's shell.
2. ccloop and Orca: a check whose program exists only in a directory placed first on PATH finds it, although macOS's
   `/etc/profile` would put `/usr/bin` first.
3. ccloop: a failing setup, and a setup that leaves a tracked change, an untracked file, a staged file, a deletion or a changed
   `.gitignore`: the later setup commands and the agent run, the worktree the agent sees equals the one before setup, a
   passing check ends the run `succeeded`, a failing one carries the evidence entry; a continuation's uncommitted work and
   previously ignored files survive byte for byte; a handoff during setup leaves no trace of it; a commit ends `setup-failed`.
4. Orca: per site of S6, failed setup with green checks passes, and with a red check gives today's answer; in group acceptance
   the same red at tip and base after a failed setup is not a relative pass; a check that is green only because setup
   rewrote a tracked file is red.
5. Contracts of plan versions 1-5 re-expand to the same bytes.
6. Paid, once: a real group whose setup fails and whose check needs none lands.
