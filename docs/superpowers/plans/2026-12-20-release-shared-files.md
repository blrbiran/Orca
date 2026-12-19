# Plan: release shares unchanged files (spec 2026-12-20-release-shared-files-design.md rev2)

1. `releaseRetention.ts`: export `newestRelease(releaseRoot)` (RELEASE_NAME + manifest + packagedAt order); prune keeps
   using the same scan/order.
2. `release.ts`: after copying into staging, `makeReadOnly(staging)` (R0), hash as today, then
   `shareUnchangedFiles(staging, files, base, ops)` (R1/R4) with injectable `link/lstat` for tests; `buildReleaseArtifact`
   returns `shared`.
3. `commands/local/release.ts`: print `shares N files (X) with <base>`; JSON `shared` (additive).
4. `diskUsage.ts`: optional `seen` set; `status.ts` passes one set across per-release calls (R6).
5. Tests in `tests/service/release.test.ts` (I1–I4, I7–I11) and a status/diskUsage test (I6). Mutations: drop pass (I1),
   trust manifest hash (I3), drop chmod (I8), EPERM stops pass (I9), listReleases base (I10), drop uid check (I11),
   per-release sum without seen (I6).
6. Gate: `TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/orca-pin-ccloop-1218/dist/cli.js npm test -- --base main`; deferred files
   run directly; merge ff; post-merge gate in a `git clone --local`; release build/use/restart; read back status --disk.
