# Production-verified base: execution plan for M1 (#644)

2026-12-06 · Orca session continuing `2d3079f6` · baseline `565902a4`. Governing map:
[master plan](2026-12-06-orca-refactor-master-plan.md) and
[qualification design](2026-12-06-orca-refactor-qualification-design.md). This file adds execution order for
the base lane only; it does not revise either document.

## Why this plan exists

The 2026-12-05 review of the base (P0.1–P0.5) found four defects in code this tree shipped, plus one
documentation contradiction the human ruled on this session. Every one of them is reachable from a
documented command, and three of them sit on the disaster-recovery path. Until they are fixed the base is
not a base: nothing may be deleted against it, and no read-path work may be justified by it.

Measurements taken this session (Node 24.22.3 unless named, load 5–21, commands in §7):

| Fact | Value | Why it changes the plan |
|---|---|---|
| One group-detail read, 50 tasks | 29 ms, **101 distinct canonical records / 240 KB re-hashed per read** | `verifyCanonicalRecord` parses, re-encodes and sha256s every record on every read |
| Store size does not affect one read | 29 ms at 1, 4, 16, 64 and 64+100 groups | the detail read is already history-independent; the remaining cost is per-record validation |
| 64 live group details | 1,842 ms (adds linearly: 4→109 ms, 16→441 ms) | each detail is ~29 ms of independent work; only batching can collapse it |
| Summary, 164 groups / 64 open | 557 ms, 113 KiB payload | proportional to groups returned, not to tasks |
| Overview, 164 groups | 1,341 ms | the expensive half of one poll tick |
| **Steady poll tick** (`sinceChangeSeq` = current) | **0.1 ms** | the 2 s Web poll does not cost what the summary costs; do not optimise this |
| Full one-group cost in the profile | canonicalJson 29%, zod 10%, snapshot verify 7% | the per-record re-encode is the single largest term |
| Modules unreachable from the two entry points | 4 files / 398 lines | there is no large body of dead code; subtraction must come from retired behaviour |
| Exported names with no second reference anywhere | 53 (17 in `webProtocol.ts`, mostly types) | an upper bound for the type surface, not a deletion list |
| Near-duplicate test files (6-line shingles, Jaccard ≥ 0.35) | **0 pairs** | test duplication is contract-level repetition, never copy-paste |

## The rulings this plan implements

1. **`ORCA_CONTROL_DIR` is the control root, not a state directory** (human decision, 2026-12-06). `controlRoot(env)`
   returns it verbatim; a state directory is `<root>/<controlRepoKey>`, `<root>/panel`, or `--control-state-dir`.
   The accounts store lives directly under the root (`src/panel/server.ts:266`). Three comments and one help
   string call the two interchangeable; only those change. Behaviour changes only to make every command answer
   the same store, which is the defect below.
2. **A read verifies the record's bytes against its id; the canonical form is proven once, at write time.** The
   read-side `canonicalBytes(...) === body` comparison moves to a one-shot scrub command. `sha256(body) === hash`
   stays on every read, so any changed byte still fails closed. Reasons and the residual risk are in §4.3.
3. **Subtraction is reported per provable unit**: net tracked lines, criteria merged, and per-request cost, per
   slice. "Halve the code" and "100×" stay directions; neither is an acceptance line. Reaching 50% would require
   deleting supported behaviour, which the governing document forbids.
4. **The A→B→A drill runs under an isolated label and an isolated control root first.** A drill against the
   human's live panel needs its own authorization and is not part of this session.

## Task 1 — One path to a store, one sentence about it

**Defect.** `orca store backup|restore|list` and `orca gc` derive the state directory from
`dirname(discoverSocketPath(...))`, which consults `--control-state-dir`, the service `panel.json`, the projects
file, `<root>/panel`, then the single socket under the root — and finally *falls back* to `<root>/panel` when
nothing exists. `orca release` uses the same helper. Meanwhile the three headers
(`src/commands/local/store.ts:16`, `src/commands/local/gc.ts:16`, `src/commands/domains/meta.ts:86`) and the
generated CLI help say these commands take `ORCA_CONTROL_DIR` directly. A person who set `ORCA_CONTROL_DIR` and
starts a panel with `--control-state-dir` gets two different answers from two documented commands.

**Change.**

- Rename the helper to `resolveStateDir(io, args)` and put it in one module (`src/entry/stateDir.ts`), with a
  doc comment stating the order and the fact that the last step is a *named fallback, not a creation*.
- The four call sites import it; no call site keeps its own copy.
- Correct the three headers and the help wording in `src/commands/serviceUsage.ts` and the `store`/`release`
  entries to: "the control state directory is resolved by `--control-state-dir`, the service's `panel.json`, the
  projects file's `controlStateDir`, `<ORCA_CONTROL_DIR>/panel`, else the single socket under
  `ORCA_CONTROL_DIR`". Regenerate `docs/cli.md` (`npm run gen:cli-docs`), never hand-edit it.

**Acceptance.**

- `tests/commands/stateDirResolution.test.ts`: five arms (flag, panel.json, projects file, `<root>/panel`,
  single socket), plus the ambiguity refusal and the "empty flag" refusal. Names the resolved absolute path in
  each arm and asserts the *same* answer from `store list`, `gc --dry-run`, and `release list`.
- Mutation: make the helper prefer `<root>/panel` before the flag → the flag arm must go red.
- Mutation: drop the ambiguity refusal → the two-socket arm must go red.
- `npm run gen:cli-docs` produces a docs diff only in the sentences above (checked by reading the diff).

## Task 2 — The health read answers exactly, in fixed work

**Defect.** `readQueueHealth` issues six statements regardless of history — but two of them
(`SELECT ... FROM outbox WHERE delivered=0`, `... FROM scheduler_wakes WHERE delivered=0`) have no index, so
the statement count is constant while the *work* is a full scan. `EXPLAIN QUERY PLAN` at the qualification
review returns `SCAN outbox`, `SCAN scheduler_wakes`. A person reading "6 SQL" concludes it is cheap; it is not.

**Change.**

- Add `CREATE INDEX ... ON outbox(delivered)` and `... ON scheduler_wakes(delivered)` as an **additive**
  migration (a new table is not needed; two indexes are). The qualification design's later derived-counter row
  is explicitly out of scope here: an index removes the scan without adding a second writer of a counter.
- Add a query-plan assertion to the health criterion: for each of the three queue statements, `EXPLAIN QUERY
  PLAN` must not contain `SCAN <table>` without an index name.
- Keep the SQL count budget in `scripts/check-read-budgets.mts` as is; add a row-count assertion so a queue
  that grows by 10× still costs the same measured time within a stated tolerance (wall clock stays out of the
  routine gate; the plan is the deterministic guard).

**Acceptance.**

- The migration applies to a store at schema 27 and leaves it readable by the old opener (additive check).
- `tests/panel/panelHealth.test.ts`: a plan arm per statement; a mutation that drops each index turns its own
  arm red and leaves the others green.
- Mutation: remove `WHERE delivered=0` from the count → the count arm goes red (the plan arm alone would not
  notice a wrong number).

## Task 3 — Restore owns what it replaces

**Defect (two of the four review findings).**

1. `snapshotStore` records `sourceChangeCounter` by reading the **`VACUUM INTO` copy's** header. SQLite resets
   the change counter on the copy to about 1, so `planRestore` compares a copied file's counter against the live
   store's accumulated counter and concludes that *every* live store has newer work. The reviewer's probe: 20
   transactions, snapshot equal to current state, `losesWork=true`.
2. `runStoreRestore` calls `acquireServiceLock(stateDir)` **without** `{ recovery: true }`. After a panel crash
   that left a dead owner, the disaster-recovery command is refused `control-writer-active` until a person
   deletes the lock by hand — the one situation restore exists for.

**Change.**

- Read the change counter from the **source** store, not from the copy: under the held lock, read the header of
  the live file before the snapshot transaction (or read `PRAGMA data_version`-equivalent state from the
  snapshot's own connection at the moment of the copy). Store that number in the manifest. Keep the copy's own
  identity and schema checks unchanged.
  - If a source read is impossible (the store is being damaged on purpose, the recovery case), record
    `sourceChangeCounter: null` and let `planRestore` say "unknown lineage" instead of inventing a number.
- Pass `{ recovery: true }` on the restore path. A **live** owner must still refuse: `recovery: true` only
  admits an owner proven dead by the existing probe.
- While there: the reviewer's Minor — `restoreStore` moves the old database and its `-wal`/`-shm` aside; assert
  the same treatment for a `-journal` file (a DELETE-mode store that crashed mid-transaction leaves one).

**Acceptance.**

- `tests/commands/storeRestoreOwnership.test.ts`: (a) 20 commit, snapshot-current, `losesWork=false`; (b)
  dead-owner lock plus `--panel-stopped`, restore proceeds; (c) live-owner lock, restore refuses
  `control-writer-active`; (d) a `-journal` sidecar is moved with the database.
- Mutation: restore the buggy copy-header read → (a) goes red with the reviewer's numbers.
- Mutation: drop `recovery: true` → (b) goes red.
- Mutation: treat a live owner as recoverable → (c) goes red.

## Task 4 — Verify the record's bytes, prove the canonical form once

**Defect (the largest measured cost).** `verifyCanonicalRecord` (`src/control/snapshot.ts`) parses each record,
re-encodes it with `canonicalBytes` and compares both the bytes and the hash, on **every** read. One 50-task
group read verifies 101 records / 240 KB this way; `canonicalJson.ts` is 29% of the read's CPU.

**Change.**

- Read path: `sha256(stored) === hash`, plus the pruned-record refusal and the "missing record" refusal. No
  parse, no re-encode. The function keeps its name and its fail-closed behaviour.
- Write path (`writeCanonicalRecord`, `readCanonicalRecord`'s producing side, `snapshotStore`) keeps the full
  canonical proof — it already does.
- New one-shot command `orca store scrub [--json]`: walks every `execution_snapshots` row, verifies hash **and**
  canonical form, reports the offending ids, refuses to modify anything. This is the only place the old
  comparison lives, so a writer bug is still detectable, just not on the hot path.
- `scripts/check-read-budgets.mts` gains a counter for record bytes verified, with a budget that fails if the
  read path starts re-encoding again (detected by a canary record whose bytes are canonical but whose parse is
  observable through a counter the fixture installs).

**Acceptance.**

- `tests/control/recordVerification.test.ts`: (a) a record whose bytes are valid JSON but not canonical is
  **accepted by the read path** and **refused by `store scrub`** — this is the accepted residual risk, written
  as a criterion rather than as a comment; (b) a single flipped byte is refused by the read path; (c) a pruned
  record is refused by both; (d) `store scrub` on a clean store exits 0 and names nothing.
- Mutation: remove the hash check from the read path → (b) goes red.
- Mutation: make `store scrub` reuse the read path → (a) goes red.
- Measured: group-detail p50 before/after on the same fixture, command and commit recorded in the slice's log.

## Task 5 — The artifact is closed and its identity is exact

**Defect.** P0.2's artifact is a tree plus a manifest. It carries the production dependency closure and the
built-in flows (`release-closure-missing` refuses their absence), and `verifyReleaseArtifact` now walks every
file and refuses unlisted ones or symlinks. What it still does not guarantee is that a **restored or copied**
artifact is the one that was built: the manifest lists files, and `activation.json` names a target directory.
The reviewer's Minor also stands: `status` compares the served Web bundle by `existsSync`, not by hash.

**Change.**

- Manifest gains `treeSha256` over the sorted `(relative path, fileSha256)` list, and `storeSchemaVersion` (it
  already has the latter after the rollback fix). `verifyReleaseArtifact` recomputes it and refuses a mismatch.
- `status` compares the served Web bundle's hash against the manifest instead of `existsSync`.
- `activation.json` records the manifest's `treeSha256` as the identity it activated, so `current` can prove
  the pointed-at directory is the activated one rather than merely present.

**Acceptance.** `tests/service/release.test.ts`: (a) an artifact with one file changed after build is refused
by `release use` and by `release verify`; (b) an artifact copied intact is accepted and its `treeSha256`
matches; (c) `status` names a Web-bundle hash mismatch instead of "ok"; (d) `activation.json` refuses to
reconcile onto a directory whose tree hash differs from the recorded one.
Mutations: recompute the tree hash from the manifest itself (not the files) → (a) red; compare only file
count → (b) red.

## Task 6 — The A→B→A drill, isolated first

**Defect.** Nothing has ever restarted from one artifact into another on a real service manager. The existing
service criterion resets `current` to the checkout before `restart`, so it proves entry selection, not a
rollback.

**Change.** A drill script (`scripts/drill-release-ab.mts`) that:

1. builds two artifacts from the same checkout with distinct `build-info.json` (a marker file distinguishes
   them), under a temporary `ORCA_CONTROL_DIR` and `ORCA_PANEL_DIR`;
2. installs the panel under a distinct service label (`--service-label`/`ORCA_SERVICE_LABEL`), on a free port;
3. activates A, restarts, reads `/api/control/health` and one persisted read, records the running build
   identity;
4. activates B, restarts, repeats;
5. `release use previous` → A, restarts, repeats;
6. removes the temporary service, label and roots; asserts nothing under the real `~/.orca` changed.

**Acceptance.** The drill prints one machine-readable verdict line and exits non-zero on any identity mismatch.
Run on Darwin launchd this session. **Linux systemd is blocked** (no reachable VM here) and is recorded as
`awaitingHuman` with the exact command to run.

## Task 7 — What this session does not do

- No deletion. The legacy round stays until the drill above has run against a build that was actually deployed,
  which is a separate decision.
- No read-path change beyond Task 4. #646a–e get their own spec (§3 of the qualification design), reviewed
  before implementation.
- No storage-format switch, no WAL, no repin, no production restart, no schema migration beyond Task 2's two
  additive indexes.
- ccloop, ccmem and SyncSkill receive their own P0 equivalent in a later session; this plan records the shape
  (build identity, artifact, backup, gate) so it is not re-derived.

## 7 — Measurement commands used for the table above

```
node --import tsx /tmp/orca-probe/scale.mts          # one-group and all-live detail vs store size
node --import tsx /tmp/orca-probe/summary.mts        # summary / overview / detail, 24 and 164 groups
node --import tsx /tmp/orca-probe/steady.mts         # one poll tick with since = current changeSeq
node --import tsx /tmp/orca-probe/records.mts        # distinct records verified and bytes, one group read
node --import tsx --cpu-prof --cpu-prof-dir=... /tmp/orca-probe/profile.mts
node /tmp/dead2.mjs ; node /tmp/scc.mjs              # unreachable exports, import components
```

The scripts are scratch (session-only). The numbers they produced are quoted above with the fixture
(`buildControlPollFixture`, 50 tasks per group) so they can be reproduced.