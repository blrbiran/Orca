# #644 round eight: handoff-request delivery bookkeeping and context observation activation

Status: design only, nothing implemented. Written 2026-12-09 by a design subagent on branch `design/644-r8-context`,
Orca base `b7bf4100`, ccloop read in place at `d1a4dcf` (read-only, no ccloop worktree). Both items were ruled by the
person: keep the capability; item 1 removes the dead path, item 2 activates the unused protocol.

Every line number below was measured at those two commits with the command shown; re-measure before citing (Rule 14).

---

## 1. Handoff-request delivery bookkeeping

### 1.1 Inventory

```
git -C Orca grep -n "deliverHandoffStop\|undeliveredHandoffRows\|'handoff-request'" -- src
git -C Orca grep -n "saveHandoffRequest(\|writeHandoffRequest(" -- src
git -C Orca grep -c "deliverHandoffStop" -- tests
```

Writers of `outbox` rows of kind `handoff-request`, two body shapes:

| Shape | Writer | Row id | Set delivered today |
|---|---|---|---|
| stop | `stopIntent.ts:298` `freezeRun` | desired id `handoff-stop:<g>:<rev>:<run>` / `shutdown:...` | only by `deliverHandoffStop` |
| context | `contextControl.ts:125` | `context-handoff-request:<run>:<gen>:<threshold>` | only by `deliverHandoffStop` |
| service | `service.ts:149` `ControlService.requestHandoff` | `handoff-request:<runId>` | `service.ts:153`, when the run ends `settled` |

`deliverHandoffStop` (`stopIntent.ts:741`) has no caller in `src` (only its definition, the `outboxKinds.ts` comment
and the `stopIntent.ts:1070` comment name it). Tests call it: `tests/control/stopIntent.test.ts` 5 times,
`tests/control/handoffStop.test.ts` once. Its helper `isModelAssisted` (`stopIntent.ts:770`) and type `HandoffDelivery`
(`stopIntent.ts:79`) have no other user.

The live delivery path is the driver: `driverHandoff.ts:335` `deliverAndCollect` sends the request to ccloop
(`handoffRequestFromOutbox`) and moves the request `request-pending → collecting`; settlement goes through
`settleHandoffRequestInTransaction`, `settleCompletedRunRequestInTransaction`, `settleAbandonedRunInTransaction`,
`settleRecoveredRequestInTransaction`, `settleManuallyFailedRequestInTransaction`. None touches the outbox row.

Every request state change goes through one function: `saveHandoffRequest` (`stopIntent.ts:146`). Call sites:
`stopIntent.ts` 268, 630, 757 (dead), 836, 853, 924, 927, 962, 1058, 1089, 1097; `driverHandoff.ts:344`. The only other
writers of `handoff_requests` are the two INSERTs (`stopIntent.ts:142`, `contextControl.ts:119`), both `request-pending`.
Settled states (`handoffRequest.ts:11` `SETTLED_STATES`, not exported) are absorbing: the only reopen,
`requeueUnknownHandoff` (`stopIntent.ts:621`), starts from `outcome-unknown`; settled-to-settled moves exist
(`settleRecovered…`, `settleManuallyFailed…`).

Readers that special-case the stale bit:
- `src/panel/controlViews.ts:2386` `undeliveredHandoffRows`: derives `delivery: "finished"` from the request's
  `settled-*` state, and from an ended run for service rows; `readControlRecoveryScoped` hides finished rows unless
  `all` and counts them in `finishedHidden` (tester #372, human ruling).
- `src/control/outboxKinds.ts:11-16`: the comment telling SQL readers that `delivered=0` does not mean pending.
- Criteria pinning that reader: `tests/panel/recoveryFinishedHidden.test.ts`, `tests/panel/handoffOutboxRecovery.test.ts`,
  `tests/panel/handoffOutboxEndedRun.test.ts`.

### 1.2 Design

**D1. Mark at the terminal write.** `saveHandoffRequest` gains, after its UPDATE, when `request.state` is in
`SETTLED_STATES` (exported from `handoffRequest.ts`):

```sql
UPDATE outbox SET delivered=1
 WHERE kind='handoff-request' AND delivered=0 AND json_extract(body,'$.requestId')=?
```

It is the same function, so it is in whatever transaction the caller holds. `store.transaction` refuses nesting
(`store.ts:168`), so the function cannot open its own; instead it throws `control-store-invariant` when
`store.db.isTransaction` is false (node:sqlite; measured `false`/`true` around `BEGIN` on Node v24.22.3; the
implementer re-checks on the Node 22 line the repin uses). All 11 live call sites must already be inside
`store.transaction`/`write`; the implementer lists each with its enclosing transaction in the patch description.

Why terminal and not delivery to ccloop: a request can settle without ever being sent (`settled-restartable` for a run
that never started, `run-abandoned`, `profile-changed`), and the person ruled "terminal". `$.requestId` matches only
stop and context rows; service rows nest it under `$.request.requestId` and are untouched (§1.5).
`outcome-unknown` is not terminal and leaves the row at 0.

**D2. Retire the dead path.** Delete `deliverHandoffStop`, `isModelAssisted`, `HandoffDelivery`. Its one behaviour not
covered live — latching a `request-pending` non-model-assisted request without telling ccloop — has no production
effect today and is not wanted (the driver latches through ccloop's ack). Its 6 test uses are replaced by criteria on
the live path (C1-1, C1-2); tests that only exercised `deliverHandoffStop` are deleted, not kept on a test-only export.

**D3. Existing rows: one-time repair as schema step 28 → 29.** Decision: repair, not reader tolerance. Reader
tolerance is exactly the special case being retired, and Orca's own precedent for "a one-time data repair, no DDL" is
a schema step (18 → 19 `repairEstimateBreachedGroups`, 21 → 22 `repairOverGrantUnlimitedGroups`, `migrations.ts`). The
step runs inside the store's migration transaction:

```sql
UPDATE outbox SET delivered=1
 WHERE kind='handoff-request' AND delivered=0
   AND json_extract(body,'$.requestId') IN
       (SELECT id FROM handoff_requests WHERE state IN ('settled-recoverable','settled-restartable',
                                                        'settled-unrecoverable','settled-failed'))
```

Idempotent (a second run changes 0 rows). `schemaVersion` becomes `"29"`; every `migrateSchema` branch ends with it;
`store.ts:97`'s accepted list gains `"28"`. Counter-argument recorded (Rule 1): a version step makes rolling the binary
back need the pre-upgrade store backup, which a reader-only change would not. Accepted: the release path already takes
that backup (memory "Release path: use + restart"), and conformance wins (Rule 11).

**D4. Readers.** `undeliveredHandoffRows` drops the `requestState?.startsWith("settled-")` branch: a `delivered=0`
stop/context row now always has an open request. If one is found settled anyway, it is classified `unknown` (an
invariant breach stays visible, never hidden as finished). The service-row branch (`serviceRunEnded`) stays: that
shape is out of scope (§1.5), so `finishedHidden` and `all` keep working for it. `outboxKinds.ts` comment is rewritten:
`handoff-request` is a queue kind; stop and context rows are set delivered when their request settles; service rows
keep their own rule. `stopIntent.ts:1070` comment drops the `deliverHandoffStop` mention.

`recoveryFinishedHidden.test.ts` builds rows with settled requests and `delivered=0` directly; after D1 that state is
only reachable for service rows or pre-29 stores. Its fixtures move to service-shaped rows (finished hidden) plus one
stop row whose request is settled through the live path (not listed at all, even with `all`). This rewrites an
existing criterion tied to the #372 ruling; the ruling's contract ("default hides finished rows, `all` lists every
`delivered=0` row, nothing is written by the read") is unchanged, so no new ruling is needed — flagged in the report.

### 1.3 Criteria (each command exits 0 when the criterion holds; each names the mutation that must turn it red)

All run as `npm test -- <files>`; the patch set gate is `npm test` (Rule 18).

| # | Criterion (new test file unless named) | Mutation that must be seen red |
|---|---|---|
| C1-1 | `tests/control/handoffOutboxDelivered.test.ts`: a handoff stop on a running fake-port run, driven through the driver until the request is `settled-recoverable`; the stop's outbox row reads `delivered=1` in the same committed state as the request row (read both in one snapshot after the settling transaction). | delete the UPDATE in `saveHandoffRequest` |
| C1-2 | same file: each of `settled-restartable` (never-started), `settled-unrecoverable` (`run-abandoned` via `settleAbandonedRunInTransaction`), and a context-origin request settled through `settleHandoffRequestInTransaction` sets its row delivered. | restrict the UPDATE to `origin='handoff'` (context case red) |
| C1-3 | same file: `outcome-unknown` leaves the row at 0; `requeueUnknownHandoff` back to `request-pending` leaves it at 0. | mark delivered for every state change |
| C1-4 | same file: a service row (`handoff-request:<run>`) is unchanged when a same-run stop request settles. | match on `id LIKE '%'` instead of `$.requestId` |
| C1-5 | same file: a transaction that throws after `saveHandoffRequest(settled-…)` leaves both the request and the row unchanged. | move the UPDATE into a separate `store.transaction` after the caller's commit |
| C1-6 | `tests/control/handoffOutboxRepair.test.ts` (new; no existing test file covers steps 27/28, `git grep -ln schemaVersion -- tests`): a v28 fixture with one settled stop row at 0, one open stop row at 0, one service row at 0 opens as v29 with exactly the first changed; reopening changes nothing. | drop the `state IN (...)` filter (open row red) |
| C1-7 | `tests/panel/recoveryFinishedHidden.test.ts` (rewritten fixtures, §1.2 D4): default read hides ended service rows, `all` lists them, a settled stop row is absent from both. | restore the `settled-` branch in `undeliveredHandoffRows` (count red) |
| C1-8 | `! git grep -q deliverHandoffStop -- src tests` exits 0. | leave the export in place |

### 1.4 Rollout / rollback

Rollout: one Orca patch set (D1-D4 + criteria), `npm test`, merge `--ff-only`. The panel opens the store, steps 28 → 29,
repairs once. Rollback: revert the commit; a v29 store is refused by the older binary (`control-schema-unsupported`),
so the person restores the pre-upgrade backup the release path takes. No ccloop change.

### 1.5 Out of scope

Service-shaped rows (`ControlService.requestHandoff`; set delivered only when the run ends `settled`) and the
`serviceRunEnded` reader branch: different shape, different writer, not part of the ruling. Whether
`ControlService.requestHandoff` is itself live is a separate question (`git grep -n requestHandoff -- src` shows the
method; `recovery.ts:47` constructs the service). Rows of kind `handoff-recovery`.

---

## 2. Context observation activation

### 2.1 Inventory

```
git -C Orca grep -n "acceptContextObservation\|contextObservation\|contextTokenizer\|handoffAtContextTokens\|context_latches" -- src
git -C ccloop grep -n "contextObservation\|maxRequestInput\|token_count\|cache_read_input_tokens" -- src scripts
```

Orca:
- `contextControl.ts` (130 lines, `wc -l`): `acceptContextObservation` — no caller in `src` (tests only:
  `tests/control/contextControl.test.ts`, `tests/control/webFaults.test.ts`).
- Schema `webProtocol.ts:365` `contextObservationSchema` (`orca-context-observation-v1`).
- Capability: profile `capabilities.contextObservation`, intersected with ccloop's probe (`profiles.ts:176`, order
  unavailable < phase-end < realtime). `webProtocol.ts:224` requires `contextTokenizer` non-null iff observation is not
  `unavailable`, and a `resolved.tokenizerArtifactHashes` entry of purpose `context`. Profiles are operator JSON files
  (`controlAssembly.ts` `loadProfiles`); nothing in Orca builds them.
- Policy: `contextPolicy.handoffAtContextTokens` frozen at confirm (`webService.ts:2530`, threshold ≤ window).
- Effect of a latch: `webDispatch.ts:606` suppresses further work attempts; the request is delivered by the driver
  like a stop's (`driverHandoff.ts:335`).
- Copy: `verbs.ts:358` `contextHandoffLines` ("not active"), `work.ts:922` flag summary.
- **Latent defect found:** `stopIntent.ts:1063` `handoffOutboxSchema` accepts `origin` `handoff|shutdown` only, but
  `contextControl.ts:123` writes `origin: "context"`. The first context request the driver tries to deliver would
  stop at `blocked("handoff-outbox-invalid")`. ccloop already accepts `reason: "context"`
  (`ccloop/src/control/protocol.ts:403`).

ccloop:
- `agents/{claude,codex,omp}.ts` capabilities all say `contextObservation: "unavailable"`.
- claude: `scripts/claude-stream.mjs` observes stream events per stream (`parent_tool_use_id`), and already computes
  `maxRequestInput = max(input + cacheRead + cacheWrite)` per request (line 246), but writes an observation file only
  after an abort (line 264), and folds subagent messages in.
- codex: `runtime/codex/liveUsage.ts` `CodexLiveObserver` polls the call's rollout for `event_msg/token_count` and
  publishes `total_token_usage.total_tokens` as `live-usage.json` (collect field `liveUsage`, `collect.ts:340`).
- omp: `runtime/omp/ompProtocol.ts:84` keeps `maxRequestInput` per assistant `message_end`.
- Orca already consumes `liveUsage` in `executionDriver.ts:1126` `collectInto` (display only, never booked).

### 2.2 What "context tokens" means, per agent

The measure is **the provider-reported input of the main agent's most recent completed request**, as that agent's
transcript reports it:

| Agent | Source event | contextTokens | Exclusions |
|---|---|---|---|
| claude | stream `message_start` with `parent_tool_use_id` null | `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` | subagent streams; a usage with `iterations.length > 1` (no per-request split, existing `requestParts` rule) |
| codex | rollout `event_msg` `token_count`, `info.last_token_usage` | `input_tokens` (already includes `cached_input_tokens`) | `total_token_usage` (cumulative, not occupancy) |
| omp | rpc `message_end`, assistant role | `input + cacheRead + cacheWrite` | non-assistant messages |

Measured read-only against real files on disk (commands with `jq` 1.x, output to files, read back whole):

```
jq -c 'select(.type=="assistant" and (.isSidechain|not) and .message.usage!=null)|.message.usage|[.input_tokens,.cache_read_input_tokens,.cache_creation_input_tokens,(.input_tokens+.cache_read_input_tokens+.cache_creation_input_tokens)]' ~/.claude/projects/-Users-biran-code-skills-orca-Orca/43877970-cfaf-4255-bbcf-8ee46dd88794.jsonl
  -> 246 rows (125 distinct message ids: rows repeat per content block, same usage); last [2,140881,494,141377]; max over the file 285771
jq -c 'select(.type=="event_msg" and .payload.type=="token_count" and .payload.info!=null)|.payload.info|[.last_token_usage.input_tokens,.last_token_usage.cached_input_tokens,.last_token_usage.cache_write_input_tokens,.model_context_window]' ~/.codex/sessions/2026/12/02/rollout-2026-12-02T01-52-41-01a232bc-c3dd-7412-8c87-4242ca68d61c.jsonl
  -> [26349,4480,0,950000]   (input 26349 >= cached 4480: cached is inside input)
jq -c 'select(.type=="message" and .message.role=="assistant" and .message.usage!=null)|.message.usage|[.input,.cacheRead,.cacheWrite,(.input+.cacheRead+.cacheWrite)]' ~/.omp/agent/sessions/-code-skills-models/2026-11-06T15-45-23-204Z_01a1b189-3b04-75b8-84ac-f85d74633591.jsonl
  -> [2,9204,9622,18828] then [2,18826,1792,20620]
```

These are the on-disk session formats; ccloop reads the live stream (claude, omp) or the same rollout (codex). The
usage fields are the same objects; the acceptance run (§2.6) confirms the stream values equal the on-disk ones.
Unverified and left to the acceptance run: whether codex counts `cache_write_input_tokens` inside `input_tokens`
(the sample has 0); whether a codex subagent's tokens appear in the parent rollout.

**Two findings that shape the design:**
1. The published V1 contract (2026-09-19 web recoverable control spec, `occupiedInputTokens` paragraph) defines the
   value as the *exact* count of the *next* request's input under a frozen tokenizer, from *one* worker session per run,
   with a hard pre-call fit check. No installed agent offers that: the agents report the input of a request after it
   completed, and a ccloop run is many calls (each phase and attempt is a fresh agent session). That spec is published,
   so it is not edited (Rule 13); §2.3 defines the activated measure as a declared variant and this section is its
   correction record.
2. claude's window is reported as 200000 for "agent-default" (`ccloop/src/agents/claude.ts` ERRATUM R5), yet a
   main-agent request on disk reached 285771. Under `contextControl.ts:64` (`occupied + maxOut > window → invalid`)
   that reading would be rejected and the latch would never fire, exactly when a hand-off is most needed.

### 2.3 Design

**ccloop (the boundary: ccloop knows nothing of Orca; it only reports what it saw):**

- K1. Each loop-phase adapter, on every main-agent request it observes (§2.2), max-merges into the run-level file
  `<sourceDir>/run/context-usage.json` (atomic tmp+rename, mode 0600):
  `{schema:"ccloop-context-usage-v1", runId, peakContextTokens, last:{attempt, phase, callId, contextTokens,
  observedAt}, measure:"provider-reported-last-request-v1", revision}`. `peakContextTokens` is the maximum over every
  call of the run; `revision` increases by one per change. A run-level peak is monotonic, so a reading Orca samples
  between two collects can never hide a crossing (this keeps the V1 fail-closed intent without per-request delivery).
  - claude: `claude-phase-runner.mjs` gets the path through a new env `CCLOOP_CLAUDE_CONTEXT_USAGE_PATH` (stripped
    from the child env like `CCLOOP_CLAUDE_OBSERVED_USAGE_PATH`); `createUsageObserver` exposes the main stream's
    latest `message_start` parts.
  - codex: `CodexLiveObserver.poll` reads `info.last_token_usage.input_tokens` from the same `token_count` lines.
  - omp: the `message_end` handler that feeds `maxRequestInput` also feeds the file.
- K2. `collect` returns the file as optional top-level `contextUsage` (as `liveUsage`), present iff the file exists;
  strict schema in `control/command.ts`.
- K3. `agents/{claude,codex,omp}.ts` capabilities: `contextObservation: "realtime"`. Single-call paths (estimate,
  requirement calls) never write the file; Orca only consults the capability for the worker slot.
- K4. ccloop exports `CONTEXT_MEASURE_V1` (the table of §2.2 as canonical JSON) so a profile can pin its hash.

**Orca:**

- O1. `ccloopPort.ts` `collectionSchema` accepts `contextUsage` (strict); `ExecutionReport` carries it.
- O2. `executionDriver.ts` `collectInto`, after the live-usage write, for a work run (`phase==="work"`, no `mode`, no
  `recoveryOf`, same guards as `liveUsage`), when the worker profile's intersected capability is `realtime` and the
  frozen `handoffAtContextTokens` is a number: if `contextUsage.revision` is newer than the stored
  `drive.contextRevision`, build `ContextObservationV1 {runId, generation, workerSessionOrdinal: 1,
  sequence: drive.contextSeq + 1, occupiedInputTokens: peakContextTokens, requestMaxOutputTokens: profile.workMaxOutputTokens,
  tokenizerId: "provider-reported", tokenizerVersion: "ccloop-context-usage-v1", observedAt: last.observedAt}` and call
  `acceptContextObservation` in the same `write` that stores `contextSeq`/`contextRevision`. Orca assigns the
  sequence, so gaps cannot arise from sampling; a reading whose `runId` differs is `report-identity-conflict`.
- O3. `contextControl.ts`: for `tokenizerId === "provider-reported"` only, a reading with
  `occupied + requestMaxOutputTokens > window` is accepted and treated as at/over threshold (it is the over-capacity
  case, finding 2). Every other tokenizer keeps the hard-fit `invalid` (existing criterion at
  `contextControl.test.ts:91` stays as is).
- O4. `stopIntent.ts` `handoffOutboxSchema.origin` adds `"context"`; `handoffRequestFromOutbox` maps it to
  `reason: "context"`.
- O5. Copy: `contextHandoffLines(threshold, active)` says "active" when the frozen worker profile observes in realtime,
  else today's text; `work.ts:922` summary loses "(not active: …)" and says it needs a realtime worker profile.
- O6. The capability flips in two places. ccloop's probe (K3) is automatic after the repin. The declared side is the
  operator's profile JSON: `capabilities.contextObservation: "realtime"`, `contextTokenizer:
  {tokenizerId:"provider-reported", tokenizerVersion:"ccloop-context-usage-v1"}`, and
  `resolved.tokenizerArtifactHashes: [{purpose:"context", contentHash: sha256(canonical CONTEXT_MEASURE_V1)}]`.
  Changing a profile file changes its `profileHash`, so groups frozen to the old hash would fail `profile-changed`:
  the person adds a **new** profile file (new `profileId`) and keeps the old one. Orca never writes it (Rule 17).

### 2.4 Criteria

ccloop criteria run in ccloop under its own rules (Rule 15 there: only additions; mutations in `git clone --local`
copies, Rule 17); Orca criteria under Orca Rule 9/18.

| # | Criterion | Mutation that must be seen red |
|---|---|---|
| K-C1 | ccloop `tests/runtime/claude/contextUsage.test.ts`: a recorded stream with main messages (ctx 18828, 20620) and one subagent message (ctx 90000) yields `peakContextTokens` 20620, `last.contextTokens` 20620. | drop the `parent_tool_use_id` filter (90000 red) |
| K-C2 | same: a later smaller main message (compaction) keeps peak, moves `last`; `revision` +1 per change, none on a repeat. | replace max-merge with last-wins |
| K-C3 | ccloop `tests/runtime/codex/contextUsage.test.ts`: rollout lines with `last_token_usage.input_tokens` 26349 and `total_token_usage.total_tokens` 52000 yield 26349. | read `total_token_usage` |
| K-C4 | ccloop `tests/runtime/omp/contextUsage.test.ts`: two `message_end` rows → 20620 = 2+18826+1792. | omit `cacheWrite` |
| K-C5 | ccloop collect test: `contextUsage` present iff the file exists, absent otherwise; strict schema refuses an extra key. | always emit `contextUsage: null` |
| K-C6 | ccloop agents test: the three capabilities report `realtime`. | revert one agent to `unavailable` |
| O-C1 | Orca `tests/control/contextDriver.test.ts` (fake port): collects returning peaks 10000, 30000 (revision 1, 2) with threshold 25000 create one context request; the outbox row's origin is `context`; the driver then delivers it with `reason:"context"` (fake port records the request). | skip `acceptContextObservation` in `collectInto` |
| O-C2 | same: the same revision collected twice feeds one observation (`context_observations` count 1). | feed on every collect |
| O-C3 | same: a profile with `contextObservation:"unavailable"` or a null threshold writes no observation. | drop the capability guard |
| O-C4 | same: peak 285771, window 200000, threshold 150000 → request created (not `invalid`). | remove the O3 branch |
| O-C5 | `tests/control/contextControl.test.ts` unchanged and green (hard fit for other tokenizers). | apply O3 to every tokenizer (line 91 case red) |
| O-C6 | `tests/control/handoffOutboxDelivered.test.ts` (from §1): the context request, once settled, has its row delivered. | covered by C1-2 mutation |
| O-C7 | Orca copy test: `orca proposal show` human text says "active" for a realtime profile with a threshold. | keep the old fixed string |

### 2.5 Repin, rollout, rollback

Order (one patch set each side; Orca's strict parse must accept `contextUsage` in the same Orca patch that repins):
1. ccloop: K1-K6 on a ccloop worktree, ccloop's gate, merge `--ff-only`; push by the person.
2. Orca repin, in a dedicated worktree from current `main`: `npm ci`; `node scripts/pin-ccloop.mjs <full ccloop SHA>`
   (7 checks; behind the local proxy use the env pair recorded in `docs/handoff/handoff.md` "repin 的坑"); O1-O5 and
   §1 in the same branch; `npm test` with `ORCA_CCLOOP_BIN=<that pin's dist/cli.js>`; `--ff-only` into `main`.
3. Person: new worker profile file per §2.3 O6; restart the panel per the release path.

Rollback: revert the Orca repin commit (old pin has no `contextUsage`; capability back to `unavailable`, so O2 never
runs). Existing context latches/requests stay and settle through the normal driver path. Removing the new profile file
leaves groups frozen to it `profile-changed` — retire those groups first.

### 2.6 Opt-in real-agent acceptance (designed, not run; may spend money)

`scripts/live-driver-acceptance.ts --scenario context-handoff`, with `--claude <bin> --model <cheap model>` (then
`--codex`, `--omp` in turn), `--handoff-at-context-tokens 40000`, `--deadline-ms 900000`, all writes under `--output`
(Rule 17). The task asks the agent to read several large repository files in one execute phase. Checks, each in
`summary.json`: (a) collect returned `contextUsage` at least twice with rising `revision`; (b) the run's
`peakContextTokens` equals the maximum, over the call's transcript evidence, of the §2.2 formula (main agent only),
recomputed by the script from the archived transcript; (c) one `context_latches` row, reason
`context-threshold-crossed`; (d) the request reached ccloop with reason `context` and settled; its outbox row is
`delivered=1`; (e) for codex, record whether `cache_write_input_tokens > 0` ever appeared and whether it was inside
`input_tokens` (closes §2.2's open point). Exit 0 iff (a)-(d) hold. Spend is reported only from the tools' own numbers.

### 2.7 Out of scope

Single-call context observation; per-call (non-peak) thresholds; Orca deriving a window from `model_context_window`;
editing the 2026-09-19 spec in place; making the hand-off model-assisted; changing claude's reported default window.

---

## 3. Decisions taken here (reversible, Rule 1 tier 2) and what needs a person

Taken: terminal-state marking in `saveHandoffRequest`; repair as schema step 29 (not reader tolerance); run-level
peak with Orca-assigned sequence; `provider-reported` tokenizer variant with the hard-fit relaxed for it only.

For a person: push of both repos; the new worker profile file (operator data); the paid acceptance run; acknowledging
that the activated measure is a declared variant of the published V1 definition (§2.2 finding 1), and that the
`recoveryFinishedHidden` criterion's fixtures are rewritten under the unchanged #372 contract (§1.2 D4).
