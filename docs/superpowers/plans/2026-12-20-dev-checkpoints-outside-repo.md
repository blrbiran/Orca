# Plan: dev-session checkpoints outside the commit history (spec 2026-12-20-dev-checkpoints-outside-repo-design rev2)

Session `26f94fae`, 2026-12-20. Worktree `Orca-wt/1220-dev-checkpoints`, branch `feat/dev-checkpoints-outside-repo`.
Executed inline by the session (one implementer; the changes share three modules).

1. `src/checkpoint/store.ts` (new): `repoPaths(repo)` (one `rev-parse --show-toplevel --path-format=absolute
   --git-common-dir`), `checkpointStoreDir`, `checkpointFile`, `writeCheckpointFile` (0700 dir, 0600 tmp + rename),
   `FUTURE_TOLERANCE_MS`. Schema: v2 + `worktreeChanges`, v1 preprocess (D2). Criteria C4.
2. `src/level/config.ts`: `devDir(env)`, `levelConfigPath(env)`, `loadLevelConfig(env)`; `readLevel` takes env; chain
   `modelWindowKnown(env)`; preflight message. `tests/setup/relocateUserData.ts` sets `ORCA_DEV_DIR`. C6.
3. `src/checkpoint/write.ts`: no commit, no dirty refusal, `worktreeChanges`, digest guard (diff + hash-object). C1, C5.
4. `src/checkpoint/resume.ts`: store listing, future skip, newest-first ancestor test, tie by name, unreadable named,
   stale on `worktreeChanges`; drop the checkpoint-dir diff exclusion. C2, C3.
5. `src/checkpoint/covering.ts`: `findCovering` reads the session's own file; `exitCheckpoint` (ancestor head). C7, C9.
6. `src/level/hook.ts`: one rev-parse; `src/level/claudeCode.ts`: backward reading over a Buffer. C8.
7. Chain: `facts.ts` (GUARDED_PATHS, no own exclusion, progressCommits non-empty), `run.ts` (explicit checkpoint path
   from the record for n ≥ 2; record stores the file name; level.json digest guard from `deps.env`), `prompt.ts` rule 3,
   `devTools.ts` output. C9.
8. ccmem/ccloop `.claude/settings.json` PostToolUse hook + Rule 6 text; Orca AGENTS.md Rule 6, docs/cli.md. C10.
9. Migration: copy `.orca/checkpoints/*.json` into `.git/orca/checkpoints/` (0600), `.orca/level.json` → `~/.orca/dev/level.json`
   (0600), `git rm` both in one commit.
10. Gate (`npm test -- --base main`), deferred files directly, mutations in a `git clone --local` copy, C11 measurement.
