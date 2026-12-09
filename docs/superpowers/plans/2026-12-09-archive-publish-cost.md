# Plan: archive publication cost (#644 R9-4)

Spec: `docs/superpowers/specs/2026-12-09-archive-publish-cost-design.md` (§6 rules over §2–§3). Branch
`perf/644-r9-archive` from `main` `fe2a8ba6`. Written by the R9-4 implementation subagent, 2026-12-09.

Every criterion lives in `tests/control/archivePublishCost.test.ts` unless named otherwise, and is seen red under its
named mutation in a `git clone --local` copy (the worktree is never mutated). Check per task:
`npx vitest run tests/control/archivePublishCost.test.ts` exits 0 on the branch, non-0 under the mutation.

1. **C3 leaf identity.** `storeDirectory(store, "staging"|"artifacts")`: a `WeakMap<ControlStore, …>` of the real path and
   `(dev, ino)`; first use and any mismatch run the full `privateDirectory` walk (the walk alone throws). Staged
   directories are `mkdir(staging/<uuid>, 0o700)`. Criterion: a symlinked `staging` and a symlinked `artifacts` swapped
   in after a first publication are refused `control-path-symlink`; a replaced real directory is accepted.
   Mutation M3: return the cached path without the `lstat` comparison -> red.
2. **C2 + async directory fsync.** New publication fsyncs exactly: temp file, `staging/<uuid>`, `artifacts`; then
   registers. Directory fsyncs are `open(dir,"r")`+`handle.sync()` behind a `syncDirectory` seam. Restore path keeps its
   fsync of `artifacts/<id>`. Criterion: the recorded sequence for a new `archiveFile` is
   `[file, dir(staging/<uuid>), dir(artifacts), register]`. Mutation M2: fsync `dir` instead of `dirname(dir)` -> red.
3. **C1 duplicate fast path** (archiveFile only) inside `publishOnce`, before `syncFile`, after `publishedIds.add`, in the
   per-id queue; row hash equal + `observeDuplicate` confirms -> `beforePublish`, return the ref. Directory gone or `data`
   missing -> today's path. Criteria: (a) a duplicate performs 0 file fsyncs, 0 directory fsyncs, 0 transactions and
   creates no staged directory; mutation M1a: skip the fast path -> red. (b) `artifactDataMissing.test.ts`: row present
   with `data` gone / id directory gone -> restored through today's path; `data` with other bytes -> `:hash-file`;
   mutation M1b: return the ref on the row alone (no `observeDuplicate`) -> red.
4. **C4 no read-back.** Drop `readArtifact` after a new publication (restore keeps it); LFS check from the copy stream's
   first 1 KiB. Criteria: 0 opens of `artifacts/<id>/data` during a new publication (mutation M4a: re-add the read-back
   -> red); a < 1 KiB LFS pointer in a captured tree yields `lfs-pointer:<path>` (mutation M4b: drop the check -> red).
5. **C5 one registration per captureTree.** New publications from `captureTree` are renamed but registered in one
   transaction after the walk, after one `artifacts` fsync. Criterion: capturing N new files yields exactly one
   `register` and one `dir(artifacts)`. Mutation M5: no pending list (per-file registration) -> red.
6. **C6 change pass by identity.** The `(dev, ino, size, mtimeNs, ctimeNs)` of the opened source replaces the re-digest;
   `digestFile` deleted. Criteria: a file rewritten after its copy with its mtime restored is `changed:` (mutation M6a:
   drop the identity comparison -> red); the change pass opens no source file (mutation M6b: re-add the digest -> red).
7. **Existing criteria** (`archive*`, `artifactReclaim*`, `artifactDataMissing`, `snapshot*`, `stagingSweep`, crash
   files) stay green; any count they pin that must change is recorded in the commit message and spec §6.
8. **Bench**: `archbench.mts` before (main checkout) / after (worktree copy), interleaved 3+3, with `uptime`.
9. **Gate**: `ORCA_CCLOOP_BIN=… TMPDIR=$(mktemp -d /tmp/oXXXX) npm test` (background, to a file, read whole), plus the
   deferred archive-related files it lists, run targeted.
