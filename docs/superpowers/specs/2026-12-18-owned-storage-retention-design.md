# Owned storage retention: one registry for what Orca writes and keeps (#725, with #670 export retention)

Status: draft rev1, 2026-12-18, session `952abb46` (base: Orca main after `docs(handoff): record the orphan reclaim, Overview, archive dedupe batch and the panel release`).
Human ruling (2026-12-18, this session): approve the direction — automatic retention that always keeps every rollback path, a person's named copies are never deleted, spec first, then independent review, plan and implementation.

## 1. Problem

Orca writes several kinds of whole copies outside the control database and, except for two kinds of database backup, never removes any of them. `status --disk` does not see most of them.

Measured by the tester (2026-12-18, Orca `36f7d8fc`, #725): `~/.orca` was 5.8 GB; 16 store snapshots (1.9 GB, 123–127 MiB each) and 16 release directories (2.9 GB, 184 MB each) were 83% of it. `orca status --disk` reported only runs, workspaces, artifacts, the database and `database backups 2 files 225.8M`. Neither `orca store` nor `orca release` has a delete verb. Every panel release adds one release directory, and every pre-release backup adds one snapshot.

On this machine (2026-12-18, read-only `ls`/`du`): `~/.orca/panel/releases` holds 7 release directories (1.3 GB), and `~/.orca/control/panel` holds 2 snapshots. The rate depends on how often a person releases. Nothing bounds the total.

This is the third or fourth time the same shape has appeared:
- #560: database backups were never pruned. Fixed by `backupRetention.ts`, which keeps the newest 3 of each kind.
- #658: `retired-lock-*` directories were never removed. Fixed in `serviceLock.ts`, which removes them after recovery.
- #670: the orphan reclaim exports have a 30-day keep (`ORPHAN_EXPORT_KEEP_MS`) instead of the `max(ttl, 30)` the spec asked for.
- #725: snapshots and releases are never pruned.

Each fix was local, and `status --disk` learned about none of them. The next kind of copy will repeat it.

## 2. Invariants

- **I1 (rollback always possible).** Retention never removes:
  - the release a running panel is executing;
  - the `current` or `previous` release;
  - the target of an activation that is in progress;
  - the newest `KEEP` copies of each kind.
- **I2 (a person's copies are theirs).** Only names Orca itself generates are candidates. A snapshot named with `--name`, a file with another suffix, a symlink, or anything that is not of the expected type is never removed. It is still counted, under "not Orca's".
- **I3 (one rule, one place).** Each kind is declared once: where it lives, which names are Orca's, how many to keep, and what is protected. Pruning, `status --disk` and `doctor` all read that one declaration.
- **I4 (bounded by construction, no daemon).** A kind is pruned right after Orca writes a new copy of it, once the step the copy protects has committed. That is the moment the set grows. There is no periodic sweep, and pruning never runs while that step is still in flight.
- **I5 (fail soft, report loud).** A removal that fails leaves the file, is reported in the command's output, and never fails the step it follows. This is the existing `backupRetention.ts` contract.
- **I6 (Rule 17).** Every root comes from the state directory or the release root the command already uses. Both are redirectable, and tests use isolated roots.

**Failing observation today.** In an isolated root, write 8 auto-named snapshots with `orca store backup`. All 8 remain, and `status --disk` names none of them. Build 6 releases with `orca release build` and use the newest. All 6 remain.

## 3. Design

### 3.1 The registry

`src/control/ownedStorage.ts` replaces `backupRetention.ts`; its two kinds move in unchanged. It exports one table:

| kind | root | Orca's names | keep | protected beyond the newest `keep` | written by |
|---|---|---|---|---|---|
| `db-carry-over` | state dir | `control.sqlite.bak.<ms>[-n]` | newest 3 | — | profile carry-over (unchanged) |
| `db-migration` | state dir | `control.sqlite.pre-v<N>-<ms>[-n]` | newest 3 | — | schema migration (unchanged) |
| `store-snapshot` | the output dir of `orca store backup` | `control-<ISO stamp>.snapshot` and its `…manifest.json` (a pair) | newest 5 | — | `orca store backup` without `--name` |
| `release` | release root | `<12 hex>-<ISO stamp>/` directories with a release manifest | newest 3 | `current`, `previous`, the running panel's `checkout`, an in-progress activation's target | `orca release build`, `orca release use` |
| `orphan-export` | `<state dir>/orphan-reclaim/` | the export files `orphanRows.ts` writes | by age: `max(ttl, 30 days)` | — | the orphan reclaim pass (unchanged trigger) |

Each row is a value. It carries `match(name) → { at, n } | null`, `keep`, `protected(ctx) → Set<name>` and `remove(path)`: a file, a file pair, or a directory. `prune(kind, ctx)` and `inventory(kind, ctx)` are the only two functions. `inventory` returns, per kind:
- Orca's copies: count and bytes, with which ones are kept and why;
- the not-Orca's entries: count and bytes, never removed.

Not in the registry, because each already has its own complete mechanism:
- `retired-lock-*`: `serviceLock.ts`.
- Panel logs: log rotation.
- Run directories and artifacts: `orca gc`.

Where `status --disk` reports them today, it keeps doing so.

### 3.2 Triggers

| trigger | prunes | when |
|---|---|---|
| profile carry-over, migration | `db-carry-over`, `db-migration` | as today: after the new copy is written and the step committed |
| `orca store backup` (auto name) | `store-snapshot` in that output dir | after the new snapshot verified (integrity and manifest) |
| `orca release build` | `release` | after the new artifact verified |
| `orca release use` | `release` | after `current`/`previous` switched and the activation record is closed |
| orphan reclaim pass | `orphan-export` | as today, with the keep fixed to `max(ttl, 30 days)` |

`--name` backups do not prune. A person who names a snapshot is making their own copy (I2). Pruning on `release build` covers a person who builds candidates without using them.

### 3.3 Reporting

- `status --disk` lists every registry kind on one line each, as `kind: N (bytes), keeps newest K`, plus `M not Orca's (bytes)` when there are any. It replaces the current single `database backups` count. Total reported disk then matches what Orca wrote.
- Each pruning command prints what it removed (`removed 11 older snapshots (1.4 GB)`) and what failed. `--json` carries the same data.
- `doctor` gets no new check. The retention is automatic, so there is nothing to fix. `status --disk` is where a person looks.

### 3.4 First run on an existing machine

The first trigger after upgrade applies the rule to the backlog. On the tester's machine, the next `store backup` would remove 11 of 16 auto-named snapshots. The next `release build` would remove 13 of 16 releases, keeping `current`, `previous`, the running checkout and the newest 3. Both commands print exactly what they removed. Upgrading needs no separate migration step and no command a person must remember.

## 4. Alternatives considered

- **A prune verb per kind** (`orca store prune`, `orca release prune`). Rejected: it needs a person to remember to run it, and was what the tester proposed. The keep rule protects every rollback path, so there is no judgement for a person to add.
- **A periodic sweep in the panel driver.** Rejected: it would run when nothing changed, would need the panel to be up, and the CLI-only paths (`store backup`, `release build`) would still grow without it.
- **Linking each snapshot to the release it preceded.** Rejected for now. It needs a new record, and "newest 5" already keeps the snapshot taken before the previous release unless five backups have been taken since. Revisit if a person reports losing that snapshot.

## 5. Scope

**In scope:**
- `ownedStorage.ts`, with the two `backupRetention.ts` kinds moved in unchanged and the old module removed;
- the snapshot, release and orphan-export kinds;
- the triggers in §3.2;
- `status --disk` reporting;
- the orphan export keep set to `max(ttl, 30)`.

**Out of scope:**
- any change to what is written;
- `--name` snapshots;
- run directories and artifacts (that is `orca gc`);
- ccmem's own backups (ccmem #662 covers them).

## 6. Verification (each criterion is observed red on the base first)

1. **Snapshots.** In an isolated state dir, 8 auto-named `store backup` calls plus 1 `--name keep-me` leave exactly the newest 5 auto pairs and `keep-me`. A snapshot file without its manifest, or a symlink with a matching name, is not removed. Mutation: keep 8 → red.
2. **Releases.** In an isolated release root, build 6 releases, `use` the 2nd newest, and write a `panel.json` whose `checkout` is the oldest. After the next build, the kept set is the newest 3 plus current, previous and the oldest (the running checkout). A directory without a release manifest is untouched. Mutations: drop the running-checkout protection → red; drop `previous` → red.
3. **Activation in progress.** An interrupted activation record names a target older than the newest 3; `release build` keeps it. Mutation: ignore the activation record → red.
4. **Fail soft.** A removal that fails, such as a read-only directory in the test root, leaves the file. The command exits 0 and names the failure.
5. **Reporting.** `status --disk` reports, per kind, the count and bytes of the copies in criteria 1–2, and the `keep-me` snapshot under "not Orca's". Mutation: drop a kind from the registry → its line disappears, red.
6. **Orphan export keep.** With `ttl = 45` days, an export 40 days old is kept and one 46 days old is removed. Mutation: keep 30 days → red.
7. **No regression.** The existing `backupRetention` criteria (#560) pass unchanged against `ownedStorage`.

## 7. Risks

- **Deleting the wrong release breaks rollback.** Mitigated by I1: the protected set includes everything `release use --artifact previous` and a running panel can reach. Criteria 2–3 test each member.
- **A person relies on more than 5 auto snapshots.** The output names every removed file. A person can name the snapshots they want to keep, and named ones are never removed.
- **A slow first prune.** One directory removal per release, roughly 0.3 s each on this disk. Not measured here; the next `release build` will report it.

## Rev2 — independent review of rev1 (2026-12-18, same session; findings verified against the cited lines). Where this section and rev1 differ, this section rules.

**R2.1 Protected releases: everything that may still execute (fixes B1, S4).**
- **Membership.** A release is protected when any of the following names it:
  1. `current`;
  2. `previous`;
  3. the installed service's `service.json` `entry` (`run.sh` execs it; `src/service/command.ts:146-147,172-175`);
  4. the running panel's `panel.json` `checkout`;
  5. an in-progress activation's target;
  6. the artifact this command just wrote;
  7. **every release that was `current` within the last 14 days**.
- **Activation history.** Item 7 covers detached ccloop children that outlive a panel restart (`ccloopRunner.ts:192`). It needs `activation.json` to keep a bounded history: the last 16 `{target, at}` entries. Older records have no history, and are read as "no extra protection".
- **Identity.** The protected set is built from `realpath` of each reference and compared with each candidate's `realpath` (fixes B2). A reference that does not resolve protects nothing and is reported.

**R2.2 Order by when the release was packaged, not `builtAt` (fixes B3).**
- `buildReleaseArtifact` adds `packagedAt` to the release manifest. A release without it falls back to the directory's mtime (set by the final rename).
- Names are never sorted for age; the `listReleases` order is not reused.
- The release just written is always protected (item 6 above).
- Orca's release names match `^(?:[0-9a-f]{1,12}|no-commit)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$` and carry a release manifest (fixes S1).

**R2.3 One lock for the release root (fixes B4, S3, S5).**
- `release.lock` (`O_EXCL`, pid and process start time, stale when the pid is gone) is held by `release use`, by the final rename of `release build`, and by prune.
- Prune reads the protected set inside the lock.
- A directory is removed by first renaming it to `.<name>.removing-<pid>`, then deleting it. `ENOENT` counts as already removed.
- Residue is inventoried:
  - `*.staging-<ms>`: older than 1 day it is removed under the lock, because no build lives that long;
  - `.removing-*`: removed;
  - `*.tmp`: removed after 1 day.

**R2.4 Snapshots (fixes S2, S6).**
- Only the state directory's auto-named pairs are pruned: `control-<YYYY-MM-DDTHH-MM-SS-mmmZ>.snapshot` and `control-<same>.manifest.json`.
- `store backup --output <other dir>` never prunes.
- Within a pair, the snapshot is removed first and the manifest last. An auto-named manifest left without its snapshot is residue and is removed.
- `control.sqlite.replaced-*` and `control.sqlite.restore-*` (restore's undo) are inventoried and never removed.

**R2.5 Orphan exports (fixes S7).**
- Keep = `max(ttl, 30)` days; `ttl = off` keeps 30.
- Exports are pruned on every orphan pass, applying or not.
- Name: `^\d{13,}(-\d+)?\.sqlite$` under `<state dir>/orphan-reclaim/`; `.staging-*` there is residue, removed after 1 day.

**R2.6 Reporting (N2, N3).**
- `current`, `previous`, `activation.json`, `release.lock` and `logs/` are Orca's control files and are not counted as "not Orca's".
- The release root is resolved as `orca release` resolves it (`ORCA_PANEL_DIR`).
- Sizes use `directorySize` with its entry cap.

**R2.7 Verification additions (S8).**
- Criteria that are green on the base because the base deletes nothing (the "keeps" halves, the old #560 criteria) are guarded by their mutations only.
- New criteria, each with a mutation that removes the guard:
  1. the `service.json` entry is kept after two `use`s without a restart;
  2. a root reached through a symlink keeps `current`;
  3. a just-built artifact with an old `builtAt` is kept, and releases whose commit-hex order disagrees with time order are pruned by time;
  4. a release that was `current` 3 days ago and is no longer among current/previous is kept;
  5. `use` and prune interleaved through a test hook leave `current` resolvable;
  6. `--output` elsewhere does not prune;
  7. `ttl = off` keeps 30 days.
- The fail-soft criterion uses a non-writable parent directory.

**R2.8 Measurement correction (N1).** On this machine, `ls ~/.orca/control/panel` on 2026-12-18 showed 5 snapshot pairs (about 30 MB) and 7 releases (`du -sh ~/.orca/panel/releases` = 1.3 GB). §1's "2 snapshots" was wrong.

## Rev3 — second independent review (2026-12-18, same session: "rev2: no blocking findings"). This section rules over rev2 where they differ.

**R3.1 Release history lives in its own file.**
- The history moves to `releases/activations.jsonl`: append-only, one `{target, at}` line per switch, written inside `release.lock`.
- `activation.json` stays exactly v1. An older binary that rewrites it can no longer erase the history.
- A release is protected by item 7 when its *current interval* ends after `now − window`. The interval ends at the next entry's `at`, or at now if the release is still current.
- Lines are trimmed by age: entries older than the window are dropped, except the one just before the window starts. They are not trimmed by count.

**R3.2 The window is 3 days, and its cost is reported.**
- It covers detached ccloop children that outlive a panel restart. Their lifetime is bounded by run budgets and timeouts, which are hours, not weeks.
- `status --disk` prints how many releases the window protects and their bytes.

**R3.3 Every writer of the release root holds `release.lock`.**
- The writers are `use`, `recoverInterruptedActivation` (reached through `panel install` and `panel restart`), the build's final rename, and prune.
- The lock reuses `acquirePanelLock`'s pid plus start-time stale probe (`instance.ts:24`), not a second implementation.
- When the lock is held:
  - prune skips, reporting `release root busy` (I5);
  - `use` waits up to 5 s, then refuses with `release-root-busy`.
- If `current` does not resolve, the release kind is not pruned at all.
- §7 accepts that an older binary's `use` takes no lock, until every installed CLI has this change.

**R3.4 `packagedAt` fallback.** A release without `packagedAt` falls back to the directory mtime, which is when `manifest.json`, the last entry written, was created (`release.ts:112`). A copy that reset mtimes makes all legacy releases equally new. That is harmless, because the protected set still holds.

**R3.5 Residue and manifests.**
- Each residue rule gets a criterion, with the threshold-0 mutation:
  - a `.staging-` directory older than 1 day is removed, and a fresh one is kept;
  - `.removing-*` is removed.
- A lone auto-named manifest is reported as not Orca's, never removed. A person's `mv` can produce one.
- New criterion: an old-format rewrite of `activation.json` keeps the release that was current 2 days ago.

## Implementation notes (2026-12-18, same session)

- **Where the kinds live.** The control-layer kinds share `src/control/ownedStorage.ts`, which replaces `backupRetention.ts`:
  - database backups;
  - automatic snapshots.

  The release kind lives in `src/service/releaseRetention.ts`, because the release root and its lock belong to the service layer and the import rules keep `control` from depending on `service`. Orphan exports keep their pruning in `orphanGc.ts`, with `exportKeepMs` as the one keep rule. `status --disk` reads all of them.
- **Orphan exports with the reclaim off.** The automatic pass never runs when `ttl = off`, so pruning happens on the next manual `gc --orphans --apply`. That is accepted: with the reclaim off, no new exports are written.
- **A finding from the fail-soft criterion.** A release root whose lock file cannot be created used to make the build or switch throw after it had already succeeded. Prune now reports the failure instead.
