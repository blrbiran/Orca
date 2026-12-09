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

The mark and the request UPDATE are one unit, by the pattern `recordProjectionChange` already uses
(`projectionJournal.ts:67-69`): inside an open store transaction (`inProjectionTransaction(store)`) both run inline, so
they commit or roll back with the caller; outside one, `saveHandoffRequest` opens `store.transaction` itself. (An
earlier draft threw outside a transaction; review finding 3: that breaks `tests/flow/childPortStop.test.ts:126`, and
`isTransaction` needs Node >= 22.16 while Orca accepts 22.13.1, `store.ts:62`.) The body is guarded by
`json_valid(body)` so a malformed row is never touched by `json_extract`.

Why terminal and not delivery to ccloop: a request can settle without ever being sent (`settled-restartable` for a run
that never started, `run-abandoned`, `profile-changed`), and the person ruled "terminal". `$.requestId` matches only
stop and context rows; service rows nest it under `$.request.requestId` and are untouched (§1.5).
`outcome-unknown` is not terminal and leaves the row at 0.

**D2. Retire the dead path.** Delete `deliverHandoffStop`, `isModelAssisted`, `HandoffDelivery`. Its one behaviour not
covered live — latching a `request-pending` non-model-assisted request without telling ccloop — has no production
effect today and is not wanted (the driver latches through ccloop's ack). Its 6 test uses are replaced by criteria on
the live path (C1-1, C1-2); tests that only exercised `deliverHandoffStop` are deleted, not kept on a test-only export.

**D3. Existing rows: idempotent repair at every writable open (controller decision on review finding 4).**
Not a schema step: a version bump would make a plain revert impossible (an older binary refuses v29) and would move
41 literal `"28"` assertions in 17 test files. The repair runs as one autocommit statement right after
`connection.exec(readPathIndexes)` in `openControlStore` (`store.ts:149`), which is reached only on a writable,
non-maintenance open (precedent for open-time idempotent work: `migrations.ts:326-330`):

```sql
UPDATE outbox SET delivered=1
 WHERE kind='handoff-request' AND delivered=0 AND json_valid(body)
   AND json_extract(body,'$.requestId') IN
       (SELECT id FROM handoff_requests WHERE state IN ('settled-recoverable','settled-restartable',
                                                        'settled-unrecoverable','settled-failed'))
```

Idempotent: after the first open it changes 0 rows. Rollback is a plain revert; rows it marked stay marked, which the
old reader already classified `finished`, so the old binary's views differ only in no longer listing them under `all`.

**D4. Readers.** `undeliveredHandoffRows` drops the `requestState?.startsWith("settled-")` branch: a `delivered=0`
stop/context row now always has an open request. If one is found settled anyway, it is classified `unknown` (an
invariant breach stays visible, never hidden as finished). The service-row branch (`serviceRunEnded`) stays: that
shape is out of scope (§1.5), so `finishedHidden` and `all` keep working for it. `outboxKinds.ts` comment is rewritten:
for stop and context rows the bit mirrors "the request settled", not "sent to ccloop" (sending is
`driverHandoff.ts:335-344`, which reads the request state, not this bit; nothing drains these rows); service rows keep
their own rule (review finding 15). `stopIntent.ts:1070` comment drops the `deliverHandoffStop` mention.

Tests that build a settled stop/context request with `delivered=0` by hand now see `unknown` (visible by default,
`controlViews.ts:2444` filters only `finished`): `tests/panel/recoveryFinishedHidden.test.ts` and
`tests/panel/handoffOutboxRecovery.test.ts:22,30` (review finding 5) are rewritten, each with a note naming this spec.
The #372 contract ("default hides finished rows, `all` lists every `delivered=0` row, the read writes nothing") is
unchanged; only which rows are finished changes.

### 1.3 Criteria (each command exits 0 when the criterion holds; each names the mutation that must turn it red)

All run as `npm test -- <files>`; the patch set gate is `npm test` (Rule 18).
As built (`2be823b5`): C1-1..C1-5 live in `tests/control/stopIntent.test.ts` "handoff stop delivery" (they need its
started-group fixtures), replacing the two tests of the removed function.

| # | Criterion (new test file unless named) | Mutation that must be seen red |
|---|---|---|
| C1-1 | `tests/control/handoffOutboxDelivered.test.ts`: inside one `store.transaction`, a stop's request is settled through `settleHandoffRequestInTransaction(settled-recoverable)` and the outbox row is read in the same transaction: `delivered=1` (review finding 6: the mark is visible before commit, so it is in the caller's transaction). | delete the mark in `saveHandoffRequest` |
| C1-2 | same file: `settled-restartable` (`settleNeverStarted…` is not a request path, so via `settleHandoffRequestInTransaction`), `settled-unrecoverable` via `settleAbandonedRunInTransaction`, `settled-recoverable` via `settleCompletedRunRequestInTransaction`, and a context-origin row each end `delivered=1`. | restrict the mark to rows whose `$.origin` is `handoff` (context case red) |
| C1-3 | same file: `outcome-unknown` leaves the row at 0, and the request moving `request-pending → collecting` leaves it at 0. | mark on every state change |
| C1-4 | same file: a service row (`handoff-request:<run>`, body `{workItemId, request:{requestId}}`) with the same request id stays 0. | match `$.request.requestId` too |
| C1-5 | same file (secondary): a transaction that throws after the settle leaves the request and the row unchanged; and `saveHandoffRequest` called outside any transaction marks the row (childPortStop shape). | open a nested `store.transaction` unconditionally (outside case still green; inside case throws `control-nested-transaction`, red) |
| C1-6 | `tests/control/handoffOutboxRepair.test.ts`: a store with a settled stop row at 0, an open stop row at 0, a service row at 0 and a row with invalid JSON body, closed and reopened: exactly the first becomes 1; a second reopen changes nothing. | drop the `state IN (...)` filter (open row red) |
| C1-7 | `tests/panel/recoveryFinishedHidden.test.ts`, `tests/panel/handoffOutboxRecovery.test.ts:22,30` rewritten (D4): a settled stop row left at 0 reads `delivery:"unknown"` and stays listed by default; ended service rows stay hidden and counted. | restore the `settled-` branch in `undeliveredHandoffRows` |
| C1-8 | `test "$(git grep -c deliverHandoffStop -- src tests; echo rc=$?)" = "rc=1"` (fails if git errors with rc 128). | leave the function in place |

### 1.4 Rollout / rollback

Rollout: one Orca patch set (D1-D4 + criteria), `npm test`, merge `--ff-only` by the controller. The next writable open
repairs old rows. Rollback: plain revert; no schema change, no backup restore needed. No ccloop change.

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

Taken: terminal-state marking in `saveHandoffRequest`; repair at open (controller, review finding 4); run-level
peak with Orca-assigned sequence; `provider-reported` tokenizer variant with the hard-fit relaxed for it only.

For a person: push of both repos; the new worker profile file (operator data); the paid acceptance run; acknowledging
that the activated measure is a declared variant of the published V1 definition (§2.2 finding 1), and that the
`recoveryFinishedHidden` criterion's fixtures are rewritten under the unchanged #372 contract (§1.2 D4).

---

## 4. Independent review disposition (2026-12-09)

Review of `b45f9397`, verdict approve-with-fixes; every finding taken; open points decided by the controller (quoted
as "controller"). Item 1 text above is revised in place (§1.2-§1.4). Item 2 sections §2.3-§2.5 are superseded where
this list says so; the plan (`docs/superpowers/plans/2026-12-09-context-observation-and-handoff-delivery.md`) carries
the revised task list.

| # | Finding | Disposition |
|---|---|---|
| 1 | `acceptContextObservation` opens `store.transaction` (`contextControl.ts:50`); inside the driver's `write` it throws `control-nested-transaction` | Split `acceptContextObservationInTransaction`; the driver calls it inside its `write`. Sequence = `MAX(sequence)+1` read in that transaction; the driver stores only `drive.contextRevision`, advanced in the same transaction and only when the result is not `invalid`. Criterion: a crash between the ccloop read and the write, replayed, yields exactly one observation. |
| 2 | handler reads the *declared* capability and window; a null declared window is always invalid | The new worker profile must declare a numeric `contextWindowTokens`; confirm fails loudly (`execution-policy-unrepresentable`, detail `context-window-undeclared`) when the threshold is set and the worker profile observes context but declares no window. O2 gates on the same declared view the handler checks, plus the intersected probe. Criterion + mutation (drop the confirm check). |
| 3 | D1 guard breaks `childPortStop.test.ts:126`; `isTransaction` Node floor | D1 revised to the `recordProjectionChange` pattern (§1.2). |
| 4 | schema bump | Controller: no bump; repair at every writable open next to `readPathIndexes`, `json_valid` guarded; rollback = revert (§1.2 D3). |
| 5 | `handoffOutboxRecovery.test.ts:22,30` breaks | Listed and rewritten (§1.2 D4). |
| 6 | C1-5/C1-1 cannot go red under their mutations | Criteria reworked: read inside the same transaction (§1.3). |
| 7 | `estimator.ts:117,165` freezes `observed.contextObservation`; rollback degrades it | Controller: ccloop reports `realtime` only where the per-call file is written (loop work phases), never for single-call. Rollback note: after reverting the repin, estimates frozen with `realtime` re-check as `context-observation-degraded` (`estimator.ts:165`) and need a re-estimate; listed in §2.5's rollback. |
| 8 | one runner process per call (`claudeAgentAdapter.ts:281`); run-level file has many writers | Controller: per-call files (single writer, keyed by `callId`, beside the call's evidence); collect aggregates `{current:{callId, contextTokens, peak}, runPeak}`. Orca latches on the **current call's** crossing only; earlier calls' crossings are advisory (recorded, no request). A revision or peak regression for the same call is ignored and logged as `report-identity-conflict` (stderr line, no throw, never a gap latch); criterion with mutation (treat regression as gap). |
| 9 | after a context hand-off settles, the task is `held` (`stopIntent.ts:988-993`) | Controller: auto-continue from the hand-off's checkpoint through the existing continuation path (precedent `usagePause.ts` auto-continue), at most **3** consecutive context continuations per task (reason: each continuation starts a fresh context, so a task that crosses three times in a row is not converging and a person should look); the 4th is held with reason `context-continuations-exhausted`. Criteria: continuation 1-3 claimed automatically; 4th held with the reason; a non-context settlement resets the count. |
| 10 | `tests/commands/contextHandoff.test.ts:10,36,43` pins "not active"; `webService.ts:2532-2533` comment | Rewritten with the note: #195's premise changed — the person ruled 2026-12-09 to activate rather than retire the context protocol. |
| 11 | evidence choice | Window under-report cited from `ccloop/src/agents/claude.ts:70-72` ERRATUM (native-1M under-reported), not the dev-session sample. Codex: check `total_tokens == input_tokens + output_tokens` on the sample (26349 + 345 = 26694, matches; cached therefore inside input). O-C4 adds `occupied < threshold` but `occupied + maxOut > window` (accepted, crossing). |
| 12 | tokenizer hash decorative | Drop K4; O2 checks `contextUsage.measure` equals the profile's `contextTokenizer.tokenizerVersion` (`ccloop-context-usage-v1`), else no observation. The `context` artifact hash is the sha256 of the measure string's canonical bytes, documented in the shipped profile example. |
| 13 | observation literal needs `schema`; malformed `contextUsage` fails strict collect | Literal includes `schema: "orca-context-observation-v1"`. `contextUsage` is parsed loosely (`z.unknown()` in `collectionSchema`), then `safeParse`d in the driver: malformed ⇒ ignored + one stderr line (advisory data must not block collect). `ccloopPort.ts:366` passes it through. |
| 14 | criteria hygiene | O-C6 folded into C1-2; O-C1 names the O4 mutation (revert `origin` enum); C1-8 uses an rc-checked command; C1-6 wording fixed. |
| 15 | after D2 nothing drains the rows | `outboxKinds.ts` comment says the bit mirrors "settled" (§1.2 D4). |

Profile shipping (controller): Orca has no repo-shipped profile mechanism (`controlAssembly.ts` `loadProfiles` reads
operator-named files only), so the profile is shipped as `docs/examples/profiles/worker-context-realtime.json` and
installing it stays a person item.

---

## 5. Item 2, ccloop side as built (appended 2026-12-09, phases 2-3 subagent; ccloop `feat/644-context-usage` tip `1c429d6`)

Appended, not edited in place. Accepted by the controller on 2026-12-09; they differ from §2.3 K1-K3 and §4 finding 8:

1. **Location.** A loop phase call writes `<runDir>/context-usage/<kind>.<attempt>.<phase>.<callId>.json`, beside the
   call directories, not inside them (a call directory's exact file set is pinned by
   `ccloop/tests/runtime/claude/claudeAgentAdapter.test.ts:133`). Document: `{schema:"ccloop-context-usage-v1", callId,
   contextTokens, peak, revision, measure:"ccloop-context-usage-v1", observedAt}`; one writer per file (the call's own
   process); the adapters create `run/context-usage` at call start and a write never creates a directory.
2. **Opt-in.** collect returns `contextUsage {current:{callId, attempt, phase, contextTokens, peak, revision,
   observedAt}, runPeak, measure}` only when the start envelope carries `work.contextUsage: "v1"` (new optional key in
   both loop work schemas); without it collect answers byte for byte as before (`ccloop/tests/control/toolRulesCollect.test.ts`
   T1 pins its key set). **Orca must send `work.contextUsage: "v1"` for a work run it observes.**
3. **Capability (K3).** `contextObservation: "realtime"` for claude, codex and omp. The seven-key view is per agent, not
   per path; it describes the loop phase (precedent: codex `usageObservation: "realtime"`, ruling #225/#297). A single
   call writes no reading and its own answer is `singleCallExecution`; finding 7's single-call concern is therefore
   Orca's to honour (never consult `contextObservation` for single-call/estimate work). Criteria rewritten under the
   person's grant 2026-12-09 ("批准改写所有必要的判据") and the same day's ruling to activate the protocol:
   `ccloop/tests/agents/registry.test.ts` (codex case), `ccloop/tests/control/singleCallCapability.test.ts` C1.
4. **§2.2 open point closed.** On 4742 real codex `last_token_usage` rows: `total == input + output` on 4736 (the other
   6 are all-zero rows), `cached <= input` on all, and on the 85 rows with `cache_write_input_tokens > 0`,
   `cache_write + cached <= input`: cache write is inside `input_tokens` too.

---

## 6. Item 2, Orca side as built (appended 2026-12-09, phase-3 subagent; branch `feat/644-context-activation`)

Appended, not edited in place. Commits: `e0b15033` (repin), `b57ef996` (activation), and the commit that appends this
section. Base: Orca main merged in at `1ae15f51`; ccloop pin `1c429d64efa95ab5c7b1604a3f78f38f398142d7`.

**Built as §2.3 O1-O5 under §4 and §5**, with these reversible calls (Rule 1 tier 2), each a difference a reader would
otherwise trip on:

1. **Repin and npm 11.** `node scripts/pin-ccloop.mjs 1c429d64…` passed 6 of 7 checks; the lock check failed only on npm
   11.19.1 reformatting (root and ccloop `license`, lightningcss `peer` flags, `package.json` script indentation). Those
   lines were restored by hand, so the committed diff is the ccloop line, `resolved` and `integrity` alone; `npm ci` in a
   `git clone --local` copy with the two committed files: exit 0, hidden lock `#1c429d6`, lock byte-identical (`cmp` 0).
2. **Who is observed (`executionDriver.ts` `contextObservedRun`).** A2 sends `work.contextUsage: "v1"` and collect feeds a
   reading only for a plain work run (no `mode`, `recoveryOf`, saved recovery or single-call purpose) whose frozen
   `agentCapabilities.contextObservation` (ccloop's answer, intersected at confirm) is `realtime`, whose worker profile
   declares `realtime`, a numeric window, `workMaxOutputTokens` and the tokenizer `provider-reported` /
   `ccloop-context-usage-v1`, and whose group froze a numeric threshold. ccloop offers no `features` flag for the key; the
   intersected capability is the lockstep (an older ccloop answers `unavailable`, so the key is never sent to it).
3. **What is fed.** The current call's `peak` is `occupiedInputTokens`; `runPeak` (earlier calls) is advisory and only
   recorded in `drive.contextReading` (new optional key of the strict drive record). A reading of another call whose
   `observedAt` is not newer than the stored one is skipped silently; a revision or peak regression for the same call is
   skipped with one `report-identity-conflict` stderr line. A malformed `contextUsage` is skipped with one stderr line.
   An `invalid` handler answer leaves `contextReading` unchanged (one stderr line), so the next revision is offered again.
4. **Estimates (finding 7).** `estimateCapabilityDegradationReasons` no longer compares `contextObservation`; the request
   still records it (its bytes and hash are unchanged in shape). So the rollback note of finding 7 no longer applies: a
   reverted repin does not degrade a queued estimate.
5. **Auto-continue (finding 9), `contextContinuation.ts`.** Through the allowance continuation (`ready` +
   `allowancePredecessorRunId`, as `usagePause.ts` `classifyCeilingStop`), not a registered continuation: a registration
   needs a command revision for its identity and wake id, and the settle path has none. Consequences: (a) only for groups
   under the optional token policy (new imports); a legacy fixed-allocation group keeps today's `held`; (b) each
   continuation is a run and spends one attempt and one session of the task's grant, so a task whose grant runs out stops
   before the limit (`task-budget-unavailable`, as any continuation). The count lives on the work item
   (`contextContinuation {count, predecessorRunId, held?}`) and chains only when the settling run is the run claimed right
   after the previous automatic continuation's predecessor and carries no `continuationIntentId`; anything else (retry,
   a person's `task continue`, another run in between) counts from one. The 4th consecutive hand-off leaves the task `held`
   with `contextContinuation.held: "context-continuations-exhausted"`. **No surface shows that reason yet** (no new
   activity kind: `ActivityKind` is in the frozen Web type set); the held task shows as any held task (`task-held`).
6. **Copy (O5).** The CLI cannot see the frozen profile's capability in the proposal view (wire unchanged), so the human
   line names the condition: `context hand-off: active at <n> context tokens under a worker profile that observes context
   in realtime; …`, and `off (…)` without a threshold. The flag help lives in `src/panel/operations.ts` since S1 2c, so it
   was changed there, in the full-registry oracle `docs/research/evidence/644-cli-registry.json` (one summary string) and
   in the generated `skills/orca-control/references/group.md`. The Web note (`budget.contextUnavailable`, en and zh) said
   "not active" too and was rewritten with its two web criteria, under the same grant.
7. **Shipped profile.** `docs/examples/profiles/worker-context-realtime.json` (window 200000, `workMaxOutputTokens`
   32000); the `context` artifact hash is `sha256("\"ccloop-context-usage-v1\"")` =
   `622dffdc88e81427fcbdc7cf773b415e7f361094a23f220992a497f7c7fdcc90`, documented in README "A worker profile that hands
   off on context". Installing it stays a person item (Rule 17).
8. **Acceptance scenario (not run live).** `scripts/live-driver-acceptance.ts --scenario context-handoff` implements §2.6
   (a), (c), (d); (b) compares the largest fed observation with the largest `peak` in ccloop's per-call files under the
   run's `run/context-usage/`, not a recomputation from the transcript; (e) is dropped (closed by §5 item 4). A `--fake`
   smoke (free) ran the path against the real ccloop `1c429d6`: the envelope carried `contextUsage: "v1"` and ccloop
   accepted it; the fake agent writes no reading, so (a)-(d) were false as expected; `orcaHomeUntouched` was also false
   (not investigated; another panel on the machine is the likely writer).
9. **Criteria, each seen red under its named mutation** in a `git clone --local` copy of `b57ef996` (clean baseline of the
   four files green first; after each mutation `git diff` and `git diff --cached` 0 and 0 bytes), runner
   `r8/mut/run.py` in the phase-3 session's scratchpad: skip the feed (O-C1); revert `origin` to handoff|shutdown (O-C1,
   O4); feed on every collect (O-C2); drop the `agentCapabilities` guard, drop the threshold guard (O-C3); remove O3, apply
   O3 to every tokenizer (O-C4, O-C5 `contextControl.test.ts` unchanged); feed outside a transaction (crash replay: [1,2]
   instead of [1]); feed a regressed reading; latch on `runPeak`; throw on a malformed reading; drop the confirm
   `context-window-undeclared` check; estimate consults `contextObservation` again; no auto-continue; limit 4; count
   never resets; the old CLI string (O-C7); a wrong `context` hash in the shipped profile. 18 of 18 red.
