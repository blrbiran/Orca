# Reclaiming control-database rows: prune a sealed single call's prompt, never delete a record (#560, row half)

Status: draft for independent review. Author: Claude Opus 5.5, subagent session of 2026-12-02, worktree
`.wt-orca-spec-544-560`, branch `docs/spec-544-560`. Written against Orca `main` at `73538311`
(`docs(handoff): record session eea3b4cf -- ...`); every `file:line` below was read at that commit. Nothing here is
implemented.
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
| conservative mark-and-sweep (every 64-hex token in every column of every other table, then transitively inside reached records) | 185 reached (2,096,614 B); **2 unreferenced (22,432 B, 1.1 %)** | Python `sqlite3` with `mode=ro`, script in the session scratchpad (not kept) |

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

## 2. Design

### 2.1 The one rule: `single-call-prompt`

A record is **prunable** when all of these hold (each a named skip reason when it fails):

| # | Guard | Skip reason |
|---|---|---|
| S1 | The record parses as a start envelope (`startEnvelopeSchema`) with `work.kind = "single-call"` and verifies against its hash (strict `readCanonicalRecord`). Anything else — other kinds, unknown schema, a body that does not verify, an already pruned record — is not this rule's. | `not-single-call-envelope`, `record-unverifiable` |
| S2 | Exactly one `runs` row has `drive.envelopeHash` = this hash, and `envelope.claim.runId` is that row's id. (An envelope embeds its run id, so sharing is not expected; if it ever happens, skip.) | `envelope-shared`, `envelope-unowned` |
| S3 | That run is `active = 0` and `isTerminalRunState(state)` (`budget.ts:65-67`). | `run-live` |
| S4 | The run's `endedAt` is present and older than the retention age (default 30 days, the same default `orca gc` uses, `artifactReclaim.ts:354`). No `endedAt` ⇒ skip; no mtime fallback here. | `too-recent`, `no-ended-at` |
| S5 | The run's usage is settled (`unknown.work` and `unknown.handoff` not `true`), and no outbox row with `delivered = 0` names the run id or the hash (same token matching as `artifactReclaim.ts`). | `usage-unsettled`, `outbox-pending` |
| S6 | The prompt names no id of an existing `artifacts` row. The artifact pass treats every column of every table as a holder (`artifactReclaim.ts:19-30`); pruning a prompt must not silently retire an artifact's only holder. | `prompt-names-artifact` |

Group status is deliberately **not** a guard (§1.3, conclusion 3): the prompt's only reader is the run's own settlement
(§2.4), and S3–S5 say that is over.

### 2.2 What pruning writes

The row keeps its key (`hash`) and `group_id`. Its body becomes canonical JSON:

```
{ "schema": "orca-pruned-record-v1", "of": "<hash>", "rule": "single-call-prompt", "prunedAt": <ms>,
  "removed": { "work.prompt": { "bytes": <utf-8 length>, "sha256": "<hex of the prompt>" } },
  "record": <the original envelope, byte-for-byte except work.prompt = ""> }
```

- Everything but the prompt text survives: claim, protocol, contract hash, response schema, `maxOutputTokens`,
  `sourceDir`. `removed.sha256` is exactly the value ccloop's call record carries as `promptSha256`
  (`executionDriver.ts:1737`), so "which prompt was sent" stays answerable by digest.
- Integrity: the prune verified the original against `hash` inside the same transaction. Afterwards a pruned body is
  checked for canonical form and `of = hash`; the original hash can no longer be recomputed. Stated as a loss.
- **Loss contract (user-visible, in `orca gc` help and the spec):** for a single call that ended more than 30 days ago,
  the exact prompt text is gone; its digest, size and everything else about the call remain. No view shows prompt text
  today (§2.4), so no screen changes.

### 2.3 Readers of a pruned record

- `readCanonicalRecord` (strict, every existing caller): a pruned body with `of = hash` throws
  `ControlError("recovery-blocked", "record-pruned:<hash>")` — fail closed as today, but **named**, so a misclassified
  reader is diagnosable in one line instead of being a generic 423.
- `readEnvelopeIdentity(store, hash)` (new): returns the envelope **typed without `work.prompt`** from either form. The
  two identity readers switch to it: `taskResultStore.ts:86` and `panel/taskResults.ts:53` (they read `claim.ownerToken`,
  `claim.runId`, `claim.generation` only).
- `writeCanonicalRecord`: when the existing row is the pruned form of the same hash and the caller supplies the full
  canonical bytes (which hash to the key), it **restores** the full body. A writer that has the bytes can always undo a
  prune; today no writer re-writes a settled run's envelope, but the invariant costs three lines.
- `readReviewRecord` (`checks/settings.ts:138-145`) scans a group's rows by `group_id` and keeps only
  `orca-model-review-record-v1`; a pruned row has another schema and is skipped. No change.

### 2.4 Reachability as code: the reader registry and its forcing test

`src/control/recordPrune.ts` holds the rule and a checked-in table of **every site that reads this store**, by file, with
a count and a class:

| Class | Meaning | Sites at `73538311` |
|---|---|---|
| `prompt-live` | reads `work.prompt`; only reached while the run settles | `executionDriver.ts:1721-1737` (single-call settlement). Plus the #544 lint in `requirementReview.ts` `evaluate` once `2026-12-02-review-evidence-checked-design.md` lands — also at settlement. |
| `envelope-live` | reads a start envelope for a live run (dispatch, inspect, collect, handoff, lost worker, saved-result) | the `readStartEnvelope(` calls in `executionDriver.ts`, `driverHandoff.ts`, `webService.ts:1909`; (`schedulerBridge.ts:34` uses `dispatch.ts:18` `readEnvelope`, which reads the `outbox` `start:<runId>` row, not this table); `savedResultRecovery.ts:38` and `savedResultNoDispatch.ts:25` (both refuse anything but `loop`); `priorFailures.ts:242` (a continuation's predecessor; single calls have none) |
| `identity` | reads claim fields only; uses `readEnvelopeIdentity` | `taskResultStore.ts:86`, `panel/taskResults.ts:53` |
| `other-kind` | reads a record kind this rule never touches | every other `readCanonicalRecord(` site (plans, contracts, documents, amendments, debug inputs, flow, estimates, dispatch envelopes) |
| `raw-sql` | SQL on the table | `snapshot.ts:97/99/107`, `executionDriver.ts:1549` (existence of a debug input), `controlViews.ts:1136` (bulk plan/budget records), `controlViews.ts:1190` (owner by hash), `checks/settings.ts:139` |

The forcing test reads `src/**/*.ts` as text and counts, per file, occurrences of `readCanonicalRecord(`,
`readStartEnvelope(`, `readEnvelopeIdentity(` and the string `execution_snapshots`; the counts must equal the table. A
new reader anywhere fails the gate until someone classifies it — the same discipline as `artifactReclaim.test.ts`'s
"every table and column of a fresh store is classified". The runtime net is §2.3's named fail-closed error.

What this proves and what it does not: it proves every reader **site** was classified by a person or agent who read it
(Rule 5: the classification is code, reviewable in diff). It does not prove a `envelope-live` site can never be reached
for a sealed run; if one is, the result is `record-pruned:<hash>`, loud and named, never wrong data. S4's 30 days makes
that a month-old terminal run being revisited.

### 2.5 Where views stand (the readers the caller named)

| View / path | Reads from this store | After pruning |
|---|---|---|
| `group show`, panel group summary, archived groups | plan, budget proposal, contracts (`controlViews.ts:914-1142`, `queries.ts:136-237`) | unchanged — other kinds |
| `group brief` | review/acceptance from the group body; requirement document (`controlViews.ts:2218`) | unchanged |
| requirement export | requirement document (`requirementExport.ts:256`) | unchanged |
| accept-attempt / attempt review | derived contract (`panel/attemptReview.ts:107`) | unchanged |
| recovery, saved-result verify | loop envelopes only (`savedResultRecovery.ts:38-39` refuses non-loop) | unchanged — loop envelopes are never pruned |
| task results | envelope identity | unchanged — `readEnvelopeIdentity` |
| `orca gc --include-artifacts` | every column as holders | unchanged plan — S6 |
| `run show`, activity, history | no envelope body | unchanged |

### 2.6 When it runs

- **Phase 1 (this spec): explicit.** `orca gc --include-records` — dry run by default, the same shape and read path as
  `--include-artifacts` (`commands/domains/meta.ts:15-30`; the CLI's read-only open at `gc.ts:97`, which `orca gc` has
  used since #366 — no new open path). It prints prunable records and prompt bytes, and skipped records by reason with
  their bytes. With `--apply` the **panel** prunes (`webService` method next to the artifact one, `:635-645`, under
  `this.mutate`). `orca status --disk` names prunable prompt bytes and the command above a threshold, as #468 did for
  artifacts (`status.ts:424`).
- **Phase 2 (needs the human's ruling, Q1): automatic.** The panel runs the same apply once a day, bounded, behind a
  setting that defaults on. Designed now so the ruling is one default.
- **Bounds (both phases).** Batches of at most 100 records, one `store.transaction` each; every guard S1–S6 is
  re-checked inside the batch's transaction (the plan is advice, the transaction decides); the event loop is yielded
  between batches so ticks and commands interleave; at most 2,000 records per invocation, the remainder reported. A
  crash leaves earlier batches pruned and the rest untouched; each batch writes one `activity` row (`records-pruned`:
  count, bytes, first/last hash).

### 2.7 VACUUM policy

- Pruning frees pages to the freelist. In NONE mode (observed locally) SQLite **reuses** them, so the file stops growing
  until they are used up; it does not shrink. That alone answers "grows without bound" for the measured driver.
- Returning bytes to the filesystem is explicit only: `orca gc --include-records --apply --compact`. The panel, after
  pruning, checks free space on the database's filesystem ≥ 2 × the file size (VACUUM rewrites the file and the
  rollback journal holds the original), then — once — runs `PRAGMA auto_vacuum = INCREMENTAL; VACUUM;` and records the
  conversion in `meta` and `activity`. Precondition failed ⇒ refusal naming the bytes needed; nothing changed.
- Once converted, every later prune pass (either phase) ends with `PRAGMA incremental_vacuum(<pages freed by this
  pass>)`, which returns those pages without rewriting the file.
- **Never an automatic VACUUM.** It holds the database exclusively and blocks the panel's synchronous connection for its
  whole duration; that duration is unmeasured and criterion R13 measures it on a fixture instead of guessing.
- `status --disk` reports freelist pages as "reusable inside the database", never as "freed disk" (the earlier
  Review 1's wording requirement, kept).

### 2.8 Rule 17 registration

Writes stay inside Orca's own control database (`<control dir>/control.sqlite`, redirected by `ORCA_CONTROL_DIR` /
`--control-state-dir` in every test). Trigger: phase 1 `orca gc --include-records --apply [--compact]`; phase 2 the
panel's daily pass. Residue on failure: none partial within a batch (one transaction); earlier batches stay pruned;
`--compact` failure leaves the mode unchanged (VACUUM is transactional). No new files; no mode changes on existing files.

## 3. Rejected alternatives

1. **Delete rows of archived/done groups** (the 2026-11-29 proposal). Breaks archived-group reads (`recovery-blocked`,
   423), first-writer `group_id` is not ownership, and Reviews 1–3's objections stand. Also misses most bytes (§1.3.3).
2. **Mark-and-sweep of unreferenced records.** 1.1 % locally, and it needs a complete proof of every root (tokens in any
   table, future readers) for that 1 %.
3. **"Keep the latest snapshot per run/group."** Execution snapshots (`orca-execution-snapshot-v2`) are 8 rows / 69 KB
   locally; superseded ones are still referenced. Not where the bytes are.
4. **Compress bodies.** Changes the canonical bytes that each of the 44 `readCanonicalRecord(` call sites verifies; every read pays CPU; a
   format migration of the whole table.
5. **Stop storing prompts in envelopes for new runs** (a prompt artifact referenced by digest). Fixes growth at the
   source, but changes what Orca hands ccloop through the port (Rule 16: ccloop's own contract and its in-flight work),
   and leaves existing rows. Kept as Q5.
6. **Retention on `commands`/`outbox`/`checkpoints`/`requirement_drafts`.** Each has replay, delivery or history
   semantics catalogued in the 2026-11-29 Correction; each needs its own design. Out of scope (Q4).
7. **Automatic VACUUM / converting at a migration.** Exclusive lock and up to 2× disk at a moment the person did not
   choose; a migration failing on disk space would stop the panel from starting.

## 4. Rollout and compatibility

- Phase 1 ships the rule, the pruned form, the strict/identity readers, the registry test, `gc --include-records`,
  `status --disk`, `--compact`. No schema migration: the table, key and columns are unchanged.
- **First use on the tester's machine is the dry run**, which reports by record kind (a `--by-kind` section listing
  every kind's rows and bytes, prunable or not). If prompts are not the bulk there, Q3 applies before anyone claims
  #560 fixed.
- Older builds reading a pruned row: their strict read fails closed with the generic `recovery-blocked` (same as a
  missing row today). Downgrade after pruning is not supported; stated.
- Phase 2 after the Q1 ruling: a setting and the daily trigger; no other change.

## 5. Acceptance criteria

Gate: `npm test` (Rule 18) exits 0 with these files selected; every fixture lives in a temp control dir (Rule 17). Each
mutation is made in a `git clone --local` copy and must be seen red (Rule 9).

| # | Criterion | Mutation that must turn it red |
|---|---|---|
| R1 | Guard table: a fixture with one record per guard failure (S1–S6, each reason) plus one prunable record ⇒ the plan prunes exactly the one and lists every other with its reason. | Remove any single guard (one mutation per guard; each must go red on its own fixture row). |
| R2 | Pruned form: body is canonical; `of = hash`; `removed.bytes`/`sha256` match the original prompt; `record` equals the original with `work.prompt = ""` (canonical byte comparison); key and `group_id` unchanged. | Drop `work.responseSchema` from `record`; or write `of` as the run id. |
| R3 | Strict read of a pruned record throws `recovery-blocked` with detail `record-pruned:<hash>` (`readStartEnvelope`, `readCanonicalRecord`, the bulk map path at `controlViews.ts:1136`). | Return the pruned record's `record` from the strict reader. |
| R4 | Task results of a pruned run render identically before and after (string equality of the view; `sourceError` false). | Point `readEnvelopeIdentity` at the strict reader. |
| R5 | Registry completeness: per-file counts of the four tokens equal the checked-in table. | Add one `readCanonicalRecord(` call in any `src` file. |
| R6 | Views unchanged: for a done, an archived and an un-archived-again group, `group show`, `group brief`, the panel group summary, requirement export and attempt review produce identical output before and after an apply. | Extend the rule to `orca-control-plan-v1` records. |
| R7 | Restore: `writeCanonicalRecord` with the full canonical bytes of a pruned hash restores the full body; a strict read then succeeds. | Keep `ON CONFLICT DO NOTHING` only. |
| R8 | A prompt naming an existing artifact id is skipped (`prompt-names-artifact`) and the `--include-artifacts` plan is identical before and after the apply. | Remove S6. |
| R9 | Dry run writes nothing: file bytes and directory entries of the control dir identical before and after `orca gc --include-records`. | Call the apply path from the dry run. |
| R10 | Bounds: 250 eligible, batch 100, limit 200 ⇒ 200 pruned in two transactions, "50 remaining" reported; a command submitted between batches is admitted before the second batch commits. | Prune in one transaction. |
| R11 | Re-check: a record made ineligible after planning (an undelivered outbox row naming its run is added between plan and apply) is not pruned. | Apply the planned list without re-checking S1–S6. |
| R12 | NONE fixture: after apply, `freelist_count > 0`, file size unchanged, `status --disk` says "reusable inside the database". | Report freelist bytes as returned disk. |
| R13 | `--compact`: with space, the mode becomes 2 and the file shrinks; a later prune pass shrinks it again via `incremental_vacuum`; with injected insufficient space ⇒ refusal, mode and bytes unchanged. Duration on a 100 MiB fixture is printed in the test log (measured, not asserted). | Skip the free-space precondition; or skip `incremental_vacuum` after conversion. |
| R14 | `status --disk` names prunable prompt bytes and `orca gc --include-records` above the threshold, nothing below it. | Drop the threshold check. |
| R15 | Shape scan (Rule 9 corollary 2) of these tests recorded in the plan. | — |

Not claimed: any byte figure for the tester's machine. Not claimed: that an `envelope-live` site is unreachable for a
sealed run — only that it fails closed by name if it is.

## 6. Open questions

- **Q1 (needs the human; irreversible)** Phase 2: prune automatically, daily, 30 days after a single call ended? The
  #468 ruling was "不自动回收" for artifacts (files a person may open); prompts are internal inputs no view shows, and the
  goal of this round is no deliberate intervention. Recommendation: yes, default on, with the setting to turn it off.
- **Q2** Retention age 30 days (matches `orca gc`) vs shorter. Recommendation: 30.
- **Q3** If the tester's dry run shows another kind dominating (e.g. `orca-repository-overview-v1`,
  `budget-estimate-request-v1`), that kind gets its own rule and its own registry rows; this spec does not pre-approve it.
- **Q4** `commands` is the second-largest table locally (901,120 B). Its replay/receipt semantics need their own design.
- **Q5** Stop embedding prompts in new envelopes (rejected alternative 5) as a later, ccloop-coordinated change.
