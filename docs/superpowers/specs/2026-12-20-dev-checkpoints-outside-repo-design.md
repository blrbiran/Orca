# Dev-session checkpoints leave the commit history; the level config belongs to the person (#709)

Status: rev2, 2026-12-20, Orca session `26f94fae` (base: `docs(handoff): record the 2026-12-20 fourth round ...`).
rev1 was reviewed by an independent subagent (3 Blocking, 8 Should-fix, 5 Nits); §5 records each and what rev2 did.
rev2's second pass (0 Blocking, 2 Should-fix, 6 Nits) is taken in place and recorded in §5.1.
Supersedes, for where things live, `2026-09-17-checkpoint-handoff-design.md` §1 ("in the repository, tracked by git")
and the `.orca/level.json` location. The checkpoint's content (apart from §D2), the draft, the trigger bands and texts,
and the chain's decisions are unchanged unless named below.

## 1. Problem (measured on the dev machine, 2026-12-20)

- **Session state is committed into code history.** Since 2026-12-01, 112 of 998 commits on Orca `main` are
  `chore(checkpoint): ...` (`git log --since=2026-12-01 --grep='chore(checkpoint)'`). Each lands on the branch the
  session's main checkout is on -- in practice `main` while the work is in a worktree branch -- so that branch has to be
  rebased before its fast-forward merge (an incident line in most handoff rounds since November).
- **Writing is refused when it is needed.** `writeCheckpoint` refuses a dirty worktree. The hook asks for a checkpoint
  at T1/T2, mid-work, when the tree usually is dirty.
- **The thresholds are per repository, the window is per session.** `.orca/level.json` exists only in Orca and only
  Orca's settings run the hook: a session in ccmem or ccloop gets no reading, and the person's T2 of 0.7 does not reach
  it. ccmem and ccloop `AGENTS.md` Rule 6 still say "Context budgets are not advisory", the opposite of Orca's
  2026-12-19 ruling (checkpoint triggers; keep working).
- **Every tool call parses the whole transcript.** Measured (3 runs each, load ~7.4): the hook takes 0.30 s on a 2 MB
  transcript and 0.44 s on a 31 MB one. In-process on the 31 MB file: `readFileSync` 37 ms + split and `JSON.parse` of
  21,586 lines 79–86 ms, against 11 ms for a Buffer read plus `lastIndexOf` of the model-attachment marker. The parse is
  linear in the transcript, so a session pays it quadratically. `findCovering` additionally parses every checkpoint file
  (142 today) on every call.

## 2. Design

### D1 Where things live

- **Checkpoints: `<git common dir>/orca/checkpoints/<runId>.json`** (common dir from
  `git rev-parse --path-format=absolute --git-common-dir`). Every worktree of one repository shares it by construction,
  a clone (including `clone --local`) has its own, nothing is committed or pushed, and it goes away with the repository.
  (The chain's own state, `chainStateDir`, uses the per-worktree git dir; the store deliberately uses the common one so
  worktrees share checkpoints.) The hook gets both paths from one `git rev-parse --show-toplevel --path-format=absolute
  --git-common-dir` call, so the change adds no spawn per tool call. Being inside the repository's `.git`, it is not an outside write (Rule 17 does not apply).
  Directories are created 0700, files written 0600 through a `*.tmp-<pid>` file and `rename` in the same directory.
- **Level config: `<devDir>/level.json`**, `devDir(env) = env.ORCA_DEV_DIR || join(env.HOME || homedir(), ".orca", "dev")`.
  Same schema as today's `.orca/level.json`; no code writes it; the repository file is no longer read. Every reader
  takes `env` (hook, `checkpoint write`, the chain's `modelWindowKnown`); `tests/setup/relocateUserData.ts` sets
  `ORCA_DEV_DIR` to the relocated root so a test that forgets cannot read the person's file.

### D2 Writing never touches git history and does not need a clean tree

`writeCheckpoint` keeps what makes a checkpoint trustworthy (judgment-only draft; level, HEAD and every exit code
produced by code; `head-moved`; chain session pinning) and drops `git add`/`git commit` and the `dirty-worktree`
refusal. Because a measurement on a dirty tree does not describe `head` alone:

- Schema `v: 2` = v1 plus `worktreeChanges: number` (paths in `git status --porcelain --untracked-files=all`). A `v: 1`
  file (written on a clean tree by construction) is mapped by a preprocess to `{...v1, v: 2, worktreeChanges: 0}` before
  the strict object and `chainRules`; writers emit only v2.
- `measurement-dirtied-worktree` compares a content digest of the worktree before and after the measurements, not the
  porcelain listing: sha256 over `git diff --binary HEAD` plus, for each untracked non-ignored path
  (`git ls-files -o --exclude-standard -z`), its name and `git hash-object` (no `-w`: nothing is written). A measurement
  that edits an already-modified file changes the digest. Ignored paths (`dist/`, `node_modules/`) are not covered, as
  today. Only computed when the draft has measurements; cost is the size of the uncommitted change, not of the tree.
- The CLI prints `wrote <path>`; the `committed` line and exit 5 (`checkpoint-commit-refused`) are gone.

### D3 Which checkpoint resume reads

- `orca dev resume` (no `--checkpoint`): among the files in the store, newest `writtenAt` first (file name breaks a
  tie), skipping any dated more than `FUTURE_TOLERANCE_MS` (5 minutes, beside the rule) in the future, the first whose `head` is HEAD or an ancestor of it
  (`git merge-base --is-ancestor`, tried in that order, so usually one call). "The newest checkpoint written on this
  line of history" -- what `git log -1 -- .orca/checkpoints` meant. Unreadable files are named in the output and do not
  hide a readable one. None → `no-checkpoint` as today.
- **The chain names the file.** From session 2 on, the supervisor passes the previous session's exit checkpoint path
  (from its record) as `checkpointPath`; it never asks for "the newest".
- Freshness is also `stale` when `worktreeChanges > 0` ("written with N uncommitted paths"). The `git diff` exclusion
  of `.orca/checkpoints` goes; `.orca/chains` stays.

### D4 The hook reads one checkpoint

`findCovering` reads only `<store>/<runIdFor(session)>.json`, the one file that can belong to the session. An
unreadable own file is still reported on every call; other sessions' files are never parsed by the hook.

### D5 The chain

- `exitCheckpoint(repo, session)` (was `exitCheckpointAtHead`): the session's file in the store, naming this session,
  carrying `chain`, with `head` equal to HEAD or an ancestor of it.
- The chain record's `exitCheckpoint` stores the file name (`<runId>.json`), not a repository path.
- `GUARDED_PATHS` loses `.orca/checkpoints` and `.orca/level.json`, and `guardedChanges` loses its own-checkpoint
  exclusion. The supervisor instead takes a sha256 of `<devDir>/level.json` (or "absent") before each session and
  compares it after, with `devDir` computed from the env the session is launched with (the supervisor's `deps.env`,
  which the session's hooks inherit), not `process.env`; a change is a guarded change named `level.json`, stopping the
  chain like any other -- including a person editing the file mid-chain (stated, accepted). The chain prompt's rule 3
  names `<devDir>/level.json` among what must not change and drops "(your own checkpoint file excepted)". A session that edits another session's checkpoint in the store is
  not detected; the supervisor reads only files it names itself (D3) and the current session's own exit checkpoint, so
  such an edit changes nothing it decides. Accepted.
- `progressCommits` counts non-empty commits (no checkpoint-path filter).
- The chain prompt, preflight's `tsx-missing` check and the checkpoint command keep the repository's tsx convention
  (D7); preflight's `model-window-unknown` names `<devDir>/level.json`.

### D6 The transcript is read from the end

`readClaudeCodeTranscript` takes a Buffer:
- the last main-chain usage row: lines parsed from the end backwards until the first qualifying row (assistant, not
  sidechain, not `<synthetic>`, with usage); a torn final line is skipped;
- the model: `lastIndexOf` of `"type":"model"` backwards; each hit's line is parsed and accepted only if it is a model
  attachment row with `identity.modelId`; otherwise the search continues before it.
Every parsed line keeps today's checks (an object, `sessionId` matches, usage counts integers). Dropped, stated: a
foreign `sessionId`, a non-JSON line or a malformed usage row on a line that is not parsed is no longer seen. A model
attachment after the last usage row still applies (fixture kept).

### D7 Hook commands

- Orca keeps its command convention for every hook and for the commands it prints (gate, prompt hook, level hook,
  chain prompt, preflight): `"$CLAUDE_PROJECT_DIR"/node_modules/.bin/tsx "$CLAUDE_PROJECT_DIR"/src/cli.ts ...`. One
  convention, pinned by `src/gate/settings.ts` and its sha256 test; moving the gate to `dist/` would make it run stale
  code between builds. The ~0.28 s tsx floor per call is therefore kept and named (§4).
- ccmem and ccloop `.claude/settings.json` gain the PostToolUse hook
  `command -v orca >/dev/null 2>&1 || exit 0; orca dev level --hook claude-code || { rc=$?; echo "orca level: no reading — hook command failed (exit $rc)" >&2; exit 2; }`.
  A machine without Orca gets nothing (both are used without Orca; neither is a chain target, whose preflight requires
  the repository's own tsx). The `orca` found runs the main Orca checkout's `dist/`, which can lag `src/` until the
  next build: accepted for a reminder.
- A repository opts in through its own settings; no user-level hook, because dispatched runs read user settings and
  would get Orca's development prompts in target repositories (Rule 16).

### D8 Migration on the dev machine, docs

- The 143 files under Orca's `.orca/checkpoints/` are copied unchanged (v1) into `.git/orca/checkpoints/` and chmod 0600;
  `.orca/level.json`'s content goes to `~/.orca/dev/level.json` (0600); one commit removes both from the repository.
  A clone that pulls loses only files nothing reads any more.
- Orca `AGENTS.md` Rule 6 names `~/.orca/dev/level.json` (`ORCA_DEV_DIR`) and the defaults in `src/level/config.ts`;
  ccmem and ccloop Rule 6 get the same rule (title and body).
- `docs/cli.md` "Checkpoint handoff" rewritten for D1–D7.

### Rule 17 registration

| Path | Writer / trigger | Residue on failure |
|---|---|---|
| `$ORCA_DEV_DIR/level.json` (default `~/.orca/dev/level.json`) | the person only; read by the hook, `checkpoint write`, chain preflight and the chain's guard | — |

## 3. Criteria (each red on the base first; mutation named)

- C1 `checkpoint write` on a dirty worktree writes `<common dir>/orca/checkpoints/<runId>.json` (0600, dir 0700),
  `worktreeChanges` equals the porcelain count, HEAD and `git status` unchanged. Mutation: restore the commit → red.
- C2 A checkpoint written in a linked worktree is the one resume reads in the main worktree when its head is an
  ancestor of the main worktree's HEAD; a checkpoint written on another branch (head not an ancestor) is not.
  Mutation: drop the ancestor test → red.
- C3 resume skips a future-dated file and names an unreadable one; `stale` for `worktreeChanges > 0`.
- C4 A v1 file parses with `worktreeChanges: 0`; a v2 file without the field is refused; a migrated v1 file with `chain`
  is accepted by `exitCheckpoint`.
- C5 A measurement that edits an already-modified file → `measurement-dirtied-worktree`. Mutation: compare the
  porcelain listing → red.
- C6 Level config is read from `ORCA_DEV_DIR`; a repository `.orca/level.json` is ignored. Mutation → red.
- C7 `findCovering` reads only the session's file: an unparsable other file produces no problem line.
- C8 Transcript from the end: the existing adapter cases still hold; a later model switch wins; a `"type":"model"`
  string inside a non-attachment row after the real attachment is skipped. Mutation: first hit only → red.
- C9 Chain: sessions ≥2 resume from the path the record names even when a newer checkpoint exists in the store;
  exit checkpoint found only with an ancestor head; a session that edits `level.json` stops the chain as a guarded
  change; `GUARDED_PATHS` has neither `.orca/checkpoints` nor `.orca/level.json`.
- C10 ccmem/ccloop hook command: exit 0 with empty output when `orca` is not on PATH; exit 2 with the message when it
  fails.
- C11 Measured after the change, same machine, 3 runs, with load: hook wall time on the 31 MB transcript (0.44 s
  before) and on a 2 MB one (0.30 s before). Reported, not gated.

## 4. Cost, accepted losses, not done

- Accepted losses (review S1): checkpoints are no longer pushed or cloned (`docs/handoff/handoff.md` remains the
  cross-machine record); a run's T1 and T2 checkpoints overwrite one file (git kept both); the store is not pruned
  (~4 KB a run; 580 KB after three months).
- Kept cost: the tsx floor (~0.28 s a call in Orca). Not done: a lean `dev level` entry or a dist-based hook for Orca
  (D7). Not done: moving `.orca/chains`.
- Touches subsystem D's location rules, `orca dev resume`, the chain's exit lookup and record, the level adapter and
  about 15 test files (including the fake-claude fixture that commits checkpoints).

## 5. Review record (rev1 → rev2)

| Finding | Taken | Where |
|---|---|---|
| B1 resume picks another branch's / another worktree's newest | yes: ancestor filter; chain passes the path | D3, C2, C9 |
| B2 PATH `orca` in chain sessions, stale dist | yes: Orca keeps its tsx convention; PATH form only in ccmem/ccloop | D7 |
| B3 one command across hook, prompt, preflight, permissions, gate settings | yes: unchanged convention in Orca | D7 |
| S1 lost guarantees | stated as accepted | §4 |
| S2 chain sessions can edit level.json | yes: digest guard | D5, C9 |
| S3 forged/future-dated checkpoints | yes: future skip + ancestor filter + chain names files | D3 |
| S4 porcelain listing misses edits of modified files | yes: write-tree digest | D2, C5 |
| S5 repoKey under-specified; simpler: common git dir | yes: common git dir, no key | D1 |
| S6 D6 ambiguity, dropped checks | yes | D6, C8 |
| S7 env threading, test isolation | yes | D1 |
| S8 record stores an absolute path | yes: file name | D5 |
| N1 copied files 0644 | yes | D8 |
| N2 lean entry | not done (D7 keeps tsx) | §4 |
| N3 hook error path | yes | C10 |
| N4 name fixtures in cost | yes | §4 |
| N5 progressCommits simplification | yes | D5 |

### 5.1 Second pass on rev2 (taken in place)

| Finding | Taken | Where |
|---|---|---|
| S1 temp-index digest hashes the whole tree and writes loose blobs | yes: diff + `hash-object` without `-w` | D2 |
| S2 guard env, mid-chain person edit, stale prompt text, own exclusion | yes | D5 |
| N1 chain state uses the per-worktree git dir | reworded | D1 |
| N2 section reference | fixed | header |
| N3 tie-break | file name | D3 |
| N4 one rev-parse call | yes | D1 |
| N5 v1 preprocess, C4 chain case | yes | D2, C4 |
| N6 named constant | `FUTURE_TOLERANCE_MS` | D3 |

## Correction 2026-12-23 (session e9fcad69): a missing model takes its siblings' window

The D spec's rule was "a model with no known window is no reading, never an assumed million". Every minor model release
then silenced the hook until the person edited `level.json` (seen with `claude-opus-5-6` beside a configured
`claude-opus-5-5`). A missing model now takes the window of the configured models of the same line and major version, if
they all agree. The hook's message and the checkpoint name the model it was taken from. Nothing outside the person's own
entries is assumed: no sibling, or siblings that differ, is still no reading. A wrong assumption moves when a checkpoint
is asked for; it stops nothing.
