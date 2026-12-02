# Reclaiming control-database rows: prune a sealed single call's prompt, never delete a record (#560, row half)

Status: Revision 1 (review round 1) applied in place; implementation on the same branch. Author: Claude Opus 5.5, subagent session of 2026-12-02, worktree
`.wt-orca-spec-544-560`, branch `docs/spec-544-560`. Written against Orca `main` at `73538311`
(`docs(handoff): record session eea3b4cf -- ...`); every `file:line` below was read at that commit. Nothing here is
implemented at that commit; the Revision 1 section at the end records what review round 1 changed and why.
Inputs: tester #560; `2026-11-29-control-store-retention-design.md` — its original proposal, the Correction, Reviews
1–3 (rejected row deletion; asked for a reachability design first) and the 2026-12-01 backup-file Correction (merged);
`src/control/artifactReclaim.ts` (`ARTIFACT_HOLDER_TABLES`, `:61-…`), `src/control/backupRetention.ts`;
`docs/handoff/handoff.md` §3.最新 ("#560 行回收（原 spec 三轮评审要求另起可达性设计）").
Human goal for this round (relayed by the caller): overall optimal, minimal technical debt, no deliberate human
intervention needed.

## 1. Problem and evidence

### 1.1 The tester's machine (reported, not re-measured here)

`control.sqlite` 109 MiB, of which `execution_snapshots` 50.7 MiB; 1,894 of its rows belong to groups whose status is
`done`. Nothing shrinks it. The handoff adds: `commands`/`outbox`/`checkpoints`/`requirement_drafts` hold about 40 MiB
with no retention; `activity` already keeps 500 per group.

### 1.2 What `execution_snapshots` actually is (read from code)

Despite its name it is Orca's **content-addressed store of canonical authority records**:
`execution_snapshots(hash TEXT PRIMARY KEY, group_id TEXT NOT NULL, body TEXT NOT NULL)` (`migrations.ts:44`), written
only by `writeCanonicalRecord` (`snapshot.ts:89-101`, `INSERT … ON CONFLICT(hash) DO NOTHING`, then read back and
compared) and read through `readCanonicalRecord` (`snapshot.ts:104-…`, re-hashes and fails closed with
`recovery-blocked`). 42 `writeCanonicalRecord(` call sites and 44 `readCanonicalRecord(` call sites (`grep -rho … src | wc -l`, minus the definitions) handle about 20 record kinds: start envelopes, plans, contracts, derived
contracts, execution snapshots, requirement documents, call contracts, estimates, flow templates and outputs, debug
inputs, amendments.

### 1.3 Local measurement (the human's machine, read-only)

Measured 2026-12-02 on `~/.orca/control/panel/control.sqlite`, opened `sqlite3 -readonly "file:…?mode=ro"`, at Orca
`73538311`. This is one small machine, not the tester's; it is shown for the *shape*, and §4 makes the tester's machine
report its own.

| Observation | Value | Command |
|---|---|---|
| journal / auto_vacuum / page size / pages / freelist | `delete` / `0` (NONE) / 4096 / 1361 / 0 | `PRAGMA journal_mode; PRAGMA auto_vacuum; PRAGMA page_size; PRAGMA page_count; PRAGMA freelist_count;` |
| largest tables by pages (dbstat) | `execution_snapshots` 2,363,392 B; `commands` 901,120; `outbox` 352,256 | `SELECT name, sum(pgsize) FROM dbstat GROUP BY name ORDER BY 2 DESC` |
| records / body bytes | 187 / 2,119,046 | `SELECT count(*), sum(length(body)) FROM execution_snapshots` |
| start envelopes, `work.kind = single-call` | 31 rows, 1,421,346 B; of which **`work.prompt` 1,245,532 B (58.8 % of all record bytes)** | `json_extract(body,'$.work.kind')`, `length(json_extract(body,'$.work.prompt'))` |
| start envelopes, `work.kind = loop` | 16 rows, 64,974 B | same |
| state of the 31 single-call runs | all `active = 0`, `settled-restartable` | join `runs` on `json_extract(runs.body,'$.drive.envelopeHash') = hash` |
| record bytes by the owning group's status | done 530,584; ready 1,419,321; clarifying 123,169; running 24,887; review 21,085 | join `groups` on `group_id` |
| conservative mark-and-sweep (every 64-hex token in every column of every other table, then transitively inside reached records) | 185 reached (2,096,614 B); **2 unreferenced (22,432 B, 1.1 %)** | the Python 3 script in Appendix A, run with `python3 -I` |

Three conclusions drive the design:

1. **Almost nothing is garbage.** Rows are referenced: by `runs.body.drive.envelopeHash`, `groups.body.planHash`, work
   items' contract hashes, outbox and activity bodies. Deleting "unreferenced" rows would buy about 1 % here and needs the
   complete root proof the earlier reviews asked for.
2. **The bytes are one field of one kind**: the `prompt` inside a single-call start envelope (review, clarify, split,
   estimate prompts carry diffs, repository overviews and documents — the review diff alone may be 200 KB,
   `REVIEW_DIFF_MAX_BYTES`).
3. **Group status is the wrong key.** Most prompt bytes here sit under `ready` groups (a requirement's clarify/split calls
   settled long ago, the group is waiting to start). A "done or archived groups only" rule would miss them.

### 1.4 Why the earlier attempt was rejected, and how this one differs

The 2026-11-29 proposal deleted whole rows of archived groups and baselines by newest-N. Reviews 1–3 found: a row's
`group_id` is only its first writer; archived groups must stay fully readable (a missing record makes the group
`recovery-blocked`/HTTP 423, not the #469 degradation); readers are many and unenumerated; backup is not proof of safe
deletion. All of that stands.

**This design never deletes a row and never touches any record kind but one.** The question "who may still name this
hash" (open-ended: any table, any token, archived groups, future readers) becomes "who reads this one field of this one
record kind" — a finite set of call sites that code can enumerate and a test can keep complete (§2.4).


## 2. Design (as revised by review round 1)

### 2.1 The one rule: `single-call-prompt`

A record is **prunable** when all of these hold (each a named skip reason when it fails):

| # | Guard | Skip reason |
|---|---|---|
| S1 | The body parses as a start envelope with `work.kind = "single-call"` and a string `work.prompt`, and verifies against its hash. Other kinds, unknown shapes, unverifiable bodies and already-pruned records are not this rule's. | `not-single-call-envelope`, `record-unverifiable` (an already-pruned record is not counted) |
| S2 | Exactly one `runs` row has `drive.envelopeHash` = this hash, and `envelope.claim.runId` is that row's id. | `envelope-shared`, `envelope-unowned` |
| S3 | That run is `active = 0` and its state is one of `settled-restartable`, `settled-failed`, `settled-unrecoverable`, `failed-before-provider`. **Not** `settled-recoverable` (`predecessorPriorFailures`, `priorFailures.ts:237-243`, reads a predecessor's envelope strictly) and not plain `settled` (not a single call's end state; skipped to stay narrow). | `run-live` |
| S4 | The run's `endedAt` is present and older than 30 days (the `orca gc` default, `artifactReclaim.ts:354`). | `too-recent`, `no-ended-at` |
| S5 | `unknown.work` and `unknown.handoff` are not `true`; no outbox row with `delivered = 0` names the run id or the hash. | `usage-unsettled`, `named-by-undelivered:<outbox kind>` |

Group status is deliberately not a guard (§1.3, conclusion 3). Order (implementation): S2–S5 are read from the run rows
first, for runs whose `phase` is `single-call` or `estimate` (only such a run owns a single-call envelope), and only the
bodies of runs that pass are read for S1, oldest end first, stopping at the batch size -- a step reads at most a batch's
bodies however large the store is.

**Artifact holders (replaces the first version's S6 skip).** The artifact pass treats every column of every table as a
holder (`artifactReclaim.ts:19-30`, index built in `readUniverse`, `:231-262`). Pruning keeps that plan identical by
construction: at prune time the index keys the prompt names (`keysIn`, `:197`) are written into the pruned body as
`names`, so the token scan finds the same keys afterwards. Not covered: an artifact created *after* the prune whose key
only the old prompt text contained; such an artifact is held by its own run or group.

### 2.2 What pruning writes

Key (`hash`) and `group_id` unchanged; body becomes canonical JSON:

```
{ "schema": "orca-pruned-record-v1", "of": "<hash>", "rule": "single-call-prompt", "prunedAt": <ms>,
  "removed": { "work.prompt": { "bytes": <utf-8 length>, "sha256": "<hex>", "names": [<artifact index keys>] } },
  "record": <the original envelope, every field equal, work.prompt = ""> }
```

`removed.sha256` is the value ccloop's call record carries as `promptSha256` (`executionDriver.ts:1737`). The prune
verified the original against `hash` in its own transaction; afterwards a pruned body is checked only for `of = hash`.
**Loss contract** (in `orca gc --help` and `orchestration set --help`): for a single call that ended more than 30 days
ago, the prompt text is gone; digest, size and every other field remain. No view shows prompt text today.

### 2.3 Readers of a pruned record

- `readCanonicalRecord` (every caller): a body that parses as `orca-pruned-record-v1` with `of = hash` throws
  `ControlError("recovery-blocked", "record-pruned:<hash>")` — fail closed as before, but named.
- `writeCanonicalRecord`: unchanged `ON CONFLICT DO NOTHING` + read-back; when the stored body is the pruned form the
  mismatch throws `recovery-blocked` with the same `record-pruned:<hash>` detail. No restore-on-write.
- The task-result collector's resolver (`executionDriver.ts:2368-2370`) read every run's envelope before the collector
  checked `work.kind !== "loop"` (`taskResultCollector.ts:122-123`); it now returns null for a single-call or estimate run
  **before** reading the envelope. Equivalent for the collector (it ignored non-loop runs) and for `flushTaskResults`'
  identity check (both reads now say `absent`).
- `taskResultStore.ts:86` and `panel/taskResults.ts:53` read identity only of runs with a task result, which the
  collector stores only for loop runs; loop envelopes are never pruned. No change.
- `readReviewRecord` (`checks/settings.ts:138-145`) keeps only `orca-model-review-record-v1` bodies; unaffected.

### 2.4 Reachability as code: the read-site registry and its forcing test

`src/control/recordPrune.ts` exports `RECORD_READ_SITES`: per source file, the count of the tokens `readCanonicalRecord(`,
`readStartEnvelope(` and `execution_snapshots`, with a class:

| Class | Meaning |
|---|---|
| `prompt-live` | reads `work.prompt`, only while the run settles: `executionDriver.ts` single-call settlement; `requirementReview.ts` `evaluate` (#544 L4) |
| `envelope-live` | reads a start envelope for a run that is not sealed: driver, handoff, lost worker, saved result (loop only), `priorFailures.ts` (S3 excludes its case) |
| `loop-only` | identity reads of loop envelopes (task results) |
| `other-kind` | reads a record kind this rule never touches |
| `raw-sql` | SQL naming the table: `snapshot.ts`, `executionDriver.ts:1549`, `controlViews.ts:1136/1190`, `checks/settings.ts:139`, `migrations.ts:44` (DDL) |
| `holder-scan` | `artifactReclaim.ts:81` and its generic table scan — what the `names` carry-over protects |
| `prune` | `recordPrune.ts` itself |

The test counts the tokens in every `src/**/*.ts` and compares with the table; a new site fails the gate until it is
classified. Stated limit: a generic reader that enumerates `sqlite_master` and reads every table without naming this one
is invisible to the count; the one that exists (`artifactReclaim.ts`) is listed by hand.

What this proves: every site naming the store was classified in review. What it does not prove: that an `envelope-live`
site is unreachable for a sealed run; if one is, it fails with `record-pruned:<hash>`, never with wrong data.

### 2.5 Where views stand

| View / path | Reads from this store | After pruning |
|---|---|---|
| `group show`, panel summary, archived groups | plan, budget proposal, contracts | unchanged — other kinds |
| `group brief`, requirement export | requirement document | unchanged |
| accept-attempt / attempt review | derived contract | unchanged |
| recovery, saved-result verify | loop envelopes only | unchanged |
| task results | loop envelope identity | unchanged |
| `orca gc --include-artifacts` | every column as holders | identical plan (`names`) |
| `run show`, activity, history | no envelope body | unchanged |

### 2.6 When it runs: a daily pass in the panel, default on

- **Setting.** `recordPrune: boolean` in the orchestration settings body (`orchestration.ts:48`), absent = on; CLI
  `orca orchestration set --max-running-groups N --record-prune on|off` (wire key `recordPrune`, optional, omitted keeps
  the stored value — the `criteriaReview` pattern, `orchestrationCommands.ts`).
- **Persisted pass state.** `meta` row `recordPrunePass` = `{startedAt, completedAt, pruned, bytes, remaining,
  failure}` (JSON). Due when no pass is open and `completedAt` is absent or ≥ 24 h old; open while `startedAt` is set
  and `completedAt` is not. Survives a restart, so a restart within 24 h of a completed pass starts none.
- **Where.** The driver's round (`executionDriver.ts`, beside the memory-outcomes step) calls
  `recordPruneStep` when the panel enabled it (`recordPrune: true` in the driver's deps, set by `controlAssembly.ts`,
  as `memoryOutcomes` is) and the setting is on. One step = one batch of at most 100 records in one
  `store.transaction`, every guard re-checked inside it against the store as it is; the step never reports progress,
  so batches go one per round and other work interleaves. A pass ends after 2,000 records or when nothing is left.
- **Failure.** The batch's exception is caught: the pass is closed with `failure: {at, code}` and the next attempt
  waits the normal 24 h; stderr gets one line. Not a Problem. Not an activity row: `activity` rows require a group
  (`group_id REFERENCES groups`) and the 500-per-group cap would evict a group's history to make room for housekeeping.
- **Visible.** `orca status --disk` adds `last record prune: <when>, <n> prompts, <bytes>` (or `failed: <code>`, or
  `off`, or `never`), read with the read-only open `schemaCheck` already uses.
- **Dry run.** `orca gc --include-records` (read-only, `gc.ts:97`'s open) prints what a pass would prune, skips by
  reason with bytes, and a by-kind table of every record kind (rows, bytes) — what the tester's machine must report
  before #560 is called fixed (Q3). There is no `--apply` for records: the panel's pass is the only writer.

### 2.7 VACUUM policy

Pruning frees pages to the freelist; in NONE mode (observed) SQLite reuses them, so the file stops growing until they
are used; it does not shrink. **No VACUUM, no auto_vacuum conversion, no free-space check in this delivery** (deferred,
Q6): a VACUUM holds the database exclusively against the CLI's read-only readers (`gc.ts:97`, `status.ts:251`; the
store's busy timeout, `store.ts:132`) and blocks the panel's synchronous `node:sqlite` connection for its duration.

### 2.8 Rule 17 registration

Writes stay inside Orca's own control database (`<control dir>/control.sqlite`, redirected by `ORCA_CONTROL_DIR` /
`--control-state-dir` in every test): `execution_snapshots.body` of prunable records, and the `meta` row
`recordPrunePass`. Trigger: the panel's daily pass while `recordPrune` is not off. Residue on failure: none within a
batch (one transaction); earlier batches of the pass stay pruned; the `meta` row records the failure. No files.

## 3. Rejected alternatives

1. **Delete rows of archived/done groups** (2026-11-29). Breaks archived-group reads; first-writer `group_id` is not
   ownership; misses most bytes (§1.3.3).
2. **Mark-and-sweep of unreferenced records.** 1.1 % locally, for a complete root proof.
3. **"Keep the latest snapshot per run/group."** Execution snapshots are 8 rows / 69 KB locally and still referenced.
4. **Compress bodies.** Changes the canonical bytes each of the 44 `readCanonicalRecord(` call sites verifies.
5. **Stop embedding prompts in new envelopes.** Changes what Orca hands ccloop (Rule 16) and leaves existing rows (Q5).
6. **Retention on `commands`/`outbox`/`checkpoints`/`requirement_drafts`.** Replay, delivery and history semantics
   (2026-11-29 Correction); each needs its own design (Q4).
7. **An explicit `--apply`, an identity reader for pruned envelopes, restore-on-write, `--compact`** (this spec's first
   version). Cut in review round 1: the daily pass makes the explicit writer redundant; the identity readers only reach
   loop envelopes; no writer re-writes a settled run's envelope; VACUUM's locking is its own design.
8. **Automatic VACUUM / conversion at a migration.** Exclusive lock and up to 2× disk at a moment no one chose.

## 4. Rollout and compatibility

- One delivery: rule, pruned form, named fail-closed reads, collector resolver fix, registry test, daily pass with its
  setting and persisted state, `status --disk` line, `gc --include-records` dry run with the by-kind table. No schema
  migration (a `meta` row is data).
- The first pass runs on the first driver round after the panel restarts on this build (the setting is absent = on).
  Before restarting on the tester's machine, `orca gc --include-records` shows what it would do.
- An older build reading a pruned row fails closed with the generic `recovery-blocked`. Downgrade after a pass is not
  supported; stated.

## 5. Acceptance criteria

Gate: `npm test` (Rule 18) exits 0 with these files selected; every fixture is a temp control dir (Rule 17). Each
mutation is made in a `git clone --local` copy and seen red (Rule 9).

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| R1 | Guard table: one fixture record per skip reason (S1–S5, incl. `settled-recoverable`, and `named-by-undelivered:<kind>`) plus one prunable ⇒ the plan prunes exactly the one and names every other with its reason. | Remove any single guard (one mutation each). |
| R2 | Pruned form: canonical; `of = hash`; `removed` bytes/sha256 match the original prompt; `record` equals the original with `work.prompt = ""`; key and `group_id` unchanged. | Drop a field from `record`; or write `of` as the run id. |
| R3 | `readCanonicalRecord` and `readStartEnvelope` on a pruned record throw `recovery-blocked` `record-pruned:<hash>`; `writeCanonicalRecord` of the original over it throws the same. | Return the pruned `record` from the strict reader. |
| R4 | Collector resolver returns null for a single-call run without reading its envelope: `flushTaskResults` on a pruned single-call run succeeds. | Read the envelope before the kind check. |
| R5 | Registry: per-file token counts equal `RECORD_READ_SITES`. | Add one `readCanonicalRecord(` call in a `src` file. |
| R6 | Views unchanged: `group show`/summary, `group brief` and requirement export of a group whose single-call prompts were pruned produce identical output before and after. | Extend the rule to `orca-control-plan-v1`. |
| R7 | Artifact plan identical: a prompt naming an artifact id ⇒ `--include-artifacts` dry-run result equal before and after; `names` holds the key. | Omit `names`. |
| R8 | Dry run writes nothing: control dir file bytes and entries equal before and after `orca gc --include-records`; output has the by-kind table. | Call the pass from the dry run. |
| R9 | Batch bound: 250 eligible ⇒ step 1 prunes 100 in one transaction and the pass stays open with `remaining`; a single-call settlement transaction between steps commits; three steps close the pass after 250. | Prune the whole pass in one step. |
| R10 | Pass cap: 2,100 eligible ⇒ the pass closes at 2,000. | Remove the cap. |
| R11 | Re-check: a record made ineligible after the step's plan (outbox row added) is not pruned. | Prune the planned list without re-checking. |
| R12 | Daily: a completed pass ⇒ a new driver (restart) within 24 h starts none; at 24 h it starts one. | Keep the pass state in memory. |
| R13 | Setting off ⇒ no step writes anything; absent ⇒ on; `orchestration set --record-prune off` stores `false`, omitted keeps it. | Treat absent as off; or ignore the setting. |
| R14 | Failure: an injected batch error closes the pass with `failure`, no Problem appears, `status --disk` prints `failed: <code>`. | Rethrow from the step. |
| R15 | `status --disk` prints the last pass (`when`, count, bytes) from a fixture `meta` row. | Drop the line. |

Review steps, not criteria: the Rule 9 corollary-2 scan; the registry's classifications are read in review.

## 6. Tester criteria (#560) and where they stand

| Tester criterion | Status after this delivery |
|---|---|
| 1. Old rows are deleted / the database shrinks | Not met as asked: no row is deleted and the file does not shrink (§2.7); growth from the measured driver stops. Why: deletion breaks archived-group reads (§1.4). |
| 2. `status --disk` shows the database and its copies | Met earlier (`status.ts:443-457`); this delivery adds the last-pass line. |
| 3. Archived groups stay readable | Met; R6. |
| 4. A retention policy on `execution_snapshots` rows | Partly: a retention policy on the one field that holds the bytes measured here; rows kept. |

## 7. Open questions

- **Q1 (ruled by the controller: default on)** Kept here for the record.
- **Q2** Retention age 30 days.
- **Q3** The tester's composition: `orca gc --include-records` by-kind table first. Other prompt holders — flow call
  contracts (`flow/calls.ts:157`, read at `:236`) — need their own rule and registry rows.
- **Q4** `commands` is the second-largest table locally.
- **Q5** Stop embedding prompts in new envelopes (ccloop-coordinated).
- **Q6** Returning bytes to the filesystem (`auto_vacuum = INCREMENTAL` conversion, VACUUM, its locking and space
  precondition).

## Appendix A — the mark-and-sweep measurement script (§1.3)

```python
import sqlite3, re
db = sqlite3.connect("file:<control dir>/control.sqlite?mode=ro", uri=True)
HEX = re.compile(r"[a-f0-9]{64}")
roots = set()
for (t,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
    if t == "execution_snapshots": continue
    for row in db.execute(f'SELECT * FROM "{t}"'):
        for v in row:
            if isinstance(v, (str, bytes)):
                roots.update(HEX.findall(v if isinstance(v, str) else v.decode("latin1")))
recs = {h: b for h, b in db.execute("SELECT hash, body FROM execution_snapshots")}
marked, stack = set(), [h for h in roots if h in recs]
while stack:
    h = stack.pop()
    if h in marked: continue
    marked.add(h); stack += [x for x in HEX.findall(recs[h]) if x in recs and x not in marked]
print(len(recs), len(marked), sum(len(recs[h]) for h in recs if h not in marked))
```

## Revision 1 — review round 1 (2026-12-02, same session, Claude Opus 5.5)

Review: `scratchpad/review-544-560.md` of the coordinating session. Controller decision: the daily prune is default on.
The body was edited in place (not yet on `main`); the first version is in this branch's first commit (`de8d3e42`).

| Finding | Resolution |
|---|---|
| 560-1 registry incomplete | `holder-scan` (artifactReclaim) and `migrations.ts` DDL added; the `sqlite_master` blind spot stated; the collector resolver checks the kind before reading (§2.3, §2.4); R4. |
| 560-2 identity reader | Cut; identity readers reach loop envelopes only (§2.3). |
| 560-3 restore-on-write | Cut; the read-back throw gains the `record-pruned` detail (§2.3); R3. |
| 560-4 `--compact` | Deferred (§2.7, Q6). |
| 560-5 phase 2 design | Setting, persisted pass state, failure handling, status line, criteria R9–R15 (§2.6). Deviation: failure is recorded in the pass state and `status --disk`, not as an activity row (activity needs a group and has a per-group cap). The explicit `--apply` is dropped. |
| 560-6 S3/S5 | S3 lists the four end states, excludes `settled-recoverable`; S5 names the outbox kind (§2.1). |
| 560-7 tester table | §6. |
| 560-8 NITs | Measurement script inlined (Appendix A); the unreachable bulk-map R3 clause dropped; flow call contract prompts → Q3. |
| (own) S6 skip | Replaced by carrying the prompt's artifact keys in `names`, so the artifact plan is identical by construction instead of prompts being skipped (§2.1); R7. |

## Revision 2 — the daily pass is off by default (2026-12-02, Orca session `b1bc857e`, Claude Opus 5.5)

Human ruling, this session: "按你的建议做" on the controller's recommendation to turn the daily pass off by default.
This supersedes Q1 ("ruled by the controller: default on") and §2.6's "default on"; the text above is kept as written.

- **Why.** The pass prunes irreversibly, yet with no VACUUM (§2.7) the database file does not shrink — freed pages are only
  reused — and the one local measurement (§1.3) is a 2 MB table. The tester's by-kind readout (`orca gc --include-records`)
  has not come back, so the benefit is unmeasured while the cost (a prompt nobody can read again) is certain.
- **What changes.** `recordPrune` absent is off (an unreadable settings row still fails the pass by name, as before, and
  `status --disk` shows that failure rather than `off`); only an explicit `orca orchestration set --record-prune on`
  (stored `true`) lets the panel's step run. `recordPruneEnabled`, `dryRunRecordPrune` and `dryRunPassFacts` read
  `=== true`. `status --disk` and `orca gc --include-records` print `off (orca orchestration set --record-prune on)` for an
  absent setting. Nothing else in §2 changes: the rule, the pruned form, the read sites and the registry are as written.
- **Already pruned.** The human's own panel ran one pass under the old default before this revision
  (`orca status --disk`, 2026-12-02 08:1x CST: `last record prune: 2026-12-01T18:04:49.742Z, 5 prompts, 910.9K`); those five
  prompts are gone (the digest and size remain), as §2.2 says.
- **Reconsider when** the tester's by-kind table shows prompt text is a large share of a large database; turning the pass on
  then should come with Q6 (returning bytes to the filesystem), or it buys slower growth only.
