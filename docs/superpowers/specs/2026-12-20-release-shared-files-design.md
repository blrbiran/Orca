# A release shares the files it has in common with the release before it (#725 follow-up) — rev2

Session `orca-dev 2026-12-20 third round` (2026-12-20), base: Orca main after
`docs(handoff): record the 2026-12-20 second round …`. Human ruling (same session): "都按你的建议走".
Rev2 folds in the independent review of rev1 (same session; B1, S1–S5, N1–N6 at the end).

## 1. Problem (measured)

`orca status --disk` on the development machine: `releases 10 1.6G`. Read from the ten manifests
(`~/.orca/panel/releases/*/manifest.json`, every file hash and its size):

- 66,347 files, 1,663 MiB in all; **126 MiB of distinct content** (6,158 distinct hashes).
- All ten carry the same production `node_modules` set (one distinct `path\0hash` set): 177 MiB each.

Ten are kept because the retention rule (owned-storage spec 2026-12-18 rev3) keeps the newest three plus every release
that was `current` in the last three days (a detached ccloop child can outlive a panel restart and still load modules
from its release). That rule is right; what is wrong is that each kept release is a full private copy of bytes the
releases beside it already hold. On the tester's machine: 4 releases, 668 MiB.

## 2. Design

R0. **Packaged files are read-only.** Before hashing, every staged regular file loses its write bits
(`mode & ~0o222`; executables keep their execute bits). A release was never meant to be written after packaging; with
sharing, an in-place write would change every release holding the inode — `previous` included, so rollback would refuse
exactly when it is needed. Read-only files make that write an explicit override instead of an accident (an editor keeping
hard links writes in place). Removing a release is unaffected (unlinking needs the directory's permission, not the file's).
R1. **Sharing pass.** `buildReleaseArtifact` packages exactly as today (copy into staging, R0, hash every staged file
into `files`). Then, before the final rename, one function `shareUnchangedFiles(staging, files, base)` tries, for each
staged file, the same relative path in the base release:
  - `lstat(base file)` is a regular file owned by this process's uid, with the staged file's size and permission bits;
  - `link(base file, <staged>.share-tmp)`; then `sha256(<staged>.share-tmp) === files[rel]` — the inode actually held is
    hashed, never the base's manifest and never a path that could be replaced between a check and the link;
  - `rename(<staged>.share-tmp, <staged>)`; on a hash mismatch the temp link is removed and the copy stays.
R2. **Base release.** The newest release by the retention rule's own order (`RELEASE_NAME` directories with a manifest,
ordered by `packagedAt`; one exported function in `releaseRetention.ts` that prune also uses), regardless of which is
current. A directory a person put in the root is never a base. One base only: consecutive releases share almost
everything; comparing against every release would multiply the hashing for no measured gain. No release yet: the pass
does nothing. The pass takes no lock: a prune racing it shows up as ENOENT (the base vanished: keep the copy), the staging
directory is only reclaimed after 24 h, and the finished release is protected as just written.
R3. **The manifest is unchanged in meaning.** `files` is computed from the staged copy before the pass and the pass only
links bytes proven equal to it, so `verifyReleaseArtifact`, `artifactTreeSha256`, the "no symlink, nothing unlisted"
rules, prune and switch are untouched. Every release directory stays self-contained: removing one leaves the others'
links (and bytes) in place.
R4. **Failure is not an error.** Any error from link/hash/rename for a file (EPERM from protected hard links or an
immutable flag, EMLINK, ENOENT because a concurrent prune removed the base) keeps that file's copy; only EXDEV (another
filesystem: no file will link) stops the pass. The pass never fails a build.
R5. **Reported.** `release build` prints `shares <n> files (<bytes>) with <base name>` (and the JSON result carries
`shared: { base, files, bytes } | null`, an additive field of `orca-release-build-v1`), so a person sees the release costs only its changed bytes.
R6. **Counted once.** `directorySize` takes an optional `seen` inode set; `status --disk` passes one set to its
per-release calls, so a shared inode counts once across the releases it lists and the number still covers exactly those
releases (no staging residue, no person's directory, the entry limit still per release).
R7. **What gets weaker (accepted).** Releases are no longer independent copies: damage written into a shared inode (only
possible by overriding R0) fails verification of every release holding it, `previous` included. The protection is R0 plus
verification, which already refuses a damaged release by name.

## 3. Invariants and failing observations

- I1 Two builds of an unchanged checkout: every file of the second release links the first's (same `dev:ino`); both
  verify. Fails if the pass is removed.
- I2 A file changed in the checkout between builds is a separate inode in the second release; the others are linked.
- I3 A base file altered after packaging (bytes differ from its manifest) is not linked; the new release verifies.
  Fails if the pass trusts the base's manifest hash instead of hashing the base.
- I4 A base file with different permission bits is not linked.
- I5 Removing the first release (as prune does) leaves the second verifiable.
- I6 `status --disk` reports the two shared releases at about one release's bytes, not two. Fails if the per-release sum
  returns.
- I7 With no earlier release nothing is linked: `shared: null`, every file has `nlink === 1`, and `artifactTreeSha256`
  equals the value the build computes without the pass.
- I8 Every regular file of a built release is not writable by its owner. Fails if R0 is dropped.
- I9 An injected `link` failing EXDEV stops the pass and the build succeeds with copies; one failing EPERM for a single
  file keeps that file a copy and still links the others.
- I10 A directory a person put in the root (not `RELEASE_NAME`) is never chosen as base, even when newest by mtime.
- I11 A base file whose uid differs from the process's is not linked (injected lstat).
- (I5 guards against a regression to symlinks; it passes with or without the pass, which is its purpose.)

## 4. Not done (and why)

- Linking from the checkout's `node_modules` instead of copying: the checkout is mutable (`npm ci` rewrites it), and a
  release must not change when the checkout does.
- A content-addressed object store shared by all releases: one more structure with its own collection; the sharing pass
  gets the same bytes with none.
- Skipping the copy for files that will be linked (hash the source, link directly): saves ~180 MB of transient writes
  per build but ties the copy step to release knowledge. Measured: copying the closure takes 1.4 s and linking 5,937
  files 1.8 s, so build time is not the bottleneck; disk at rest is.
- Copy-on-write clones (`COPYFILE_FICLONE`, APFS/btrfs/XFS) instead of hard links: a clone cannot carry R7's shared
  damage, but it saves nothing on ext4 and the sharing is invisible to any size the tool can read, so `status --disk`
  would keep reporting 1.6G for ~0.2G on disk. Hard links are portable and measurable; R0 removes the accident they add.
- Changing `RELEASES_KEPT` or the three-day window: with sharing, a kept release costs its changed bytes (~10 MiB of
  `dist` and `web/dist`), so the window no longer needs tuning.

## 5. Review of rev1 (independent subagent, same session) and what rev2 did

- B1 shared damage reaches `previous` → R0 (read-only files), R7 (stated weakening), I8.
- S1 hash-then-link window → link to a temp name, hash the held inode (R1).
- S2 base from `listReleases` accepts a person's directory → retention's naming and order (R2), I10.
- S3 base owned by another uid → uid check (R1), I11.
- S4 EPERM can be per file → only EXDEV stops the pass (R4), I9.
- S5 one call over the root changes the number's meaning → shared `seen` set across per-release calls (R6).
- N1 no lock needed → R2. N2 link limits → no change (EMLINK handled). N3 clones → §4. N4 no other per-file size
  reader → no change. N5 → I5 note, I7 sharpened, I9–I11. N6 → R5 says additive.
