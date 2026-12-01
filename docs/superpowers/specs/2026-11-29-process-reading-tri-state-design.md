# Specification: "I could not ask" is not "it is not there"

> 2026-11-29 · Orca · status: **proposed** · tester #592
>
> Orca decides "is this pid still the process I started" and "is this process group empty" by running `ps`. When `ps`
> cannot be run — a sandbox, a restricted container, a `seccomp` profile — the code treats "no answer" as "no such
> process", and four call sites then fail in four different, all wrong, ways.

## 1. The exact defect

`ps` can fail three ways, and only one of them means "gone":

| errno / exit | meaning | what the code does today |
|---|---|---|
| exit 0 with output | the pid exists | fine |
| exit 1, no output | there is no such pid | fine |
| `ENOENT` from spawn | `ps` is not installed | treated as "no such pid" |
| `EPERM` from spawn | `ps` exists but may not be executed here | treated as "no such pid" |

Four call sites, measured by the tester inside a Codex sandbox where `spawn(ps)` answers `EPERM`:

| Site | Call | On failure | Consequence |
|---|---|---|---|
| `src/chain/lock.ts:19` | `execFile("ps", ["-o","lstart=","-p",pid])` | `catch { return null }` | `acquireChainLock` throws `cannot read this process's own start time`: **a chain cannot start at all** |
| `src/service/processInfo.ts:4` | `spawnSync("ps", …)` | `status !== 0` → `null` | pid-reuse protection silently stops working |
| `src/control/store.ts:58` | `execFileSync("ps", …)` **with no try** | throws | `openControlStore` fails: **the panel and the control plane cannot open**, reported as a bare execFile error |
| `src/chain/launch/claudeCode.ts:91` | `execFile("ps", ["-A","-o","pid=,pgid="])` | throws | `leftoverProcesses` (the only reading of "did this session leak a process") throws out of a finished session |

`isProcessAlive` in the same file already gets this right (`process.kill(pid,0)` and `EPERM` ⇒ alive). The distinction is
known; four call sites did not use it.

An important scope note: this matters beyond testers. A container without `ps`, a CI image built `FROM scratch`, and any
sandboxed agent are Orca's target environments, and in all of them the panel currently refuses to open.

## 2. Goals

1. A `ps` failure is **a third answer**, not one of the two existing ones, everywhere Orca asks.
2. The two call sites that are on a **critical path** (`openControlStore`, `acquireChainLock`) degrade with a named
   reason, not an exception and not a silent success.
3. A reading that exists only to report honest state (`leftoverProcesses`) never becomes a new failure source.
4. `ENOENT` and `EPERM` are distinguishable in the message, because the fix differs: install `ps` versus run somewhere
   it is allowed.

## 3. Non-goals

- Replacing `ps` with a platform API in this change. A kernel source (macOS `proc_pidinfo`, Linux `/proc/<pid>/stat`) is
  the better answer on paper, but it is three platform-specific implementations and it does not cover "the pid's start
  time of a process I cannot `kill`", which is the case the chain lock actually needs. It belongs behind the same
  tri-state interface, later.
- Removing `ps` from the test suite's assumptions.

## 4. The design

### 4.1 One tri-state type, one reader

```ts
export type ProcessReading<T> =
  | { kind: "known"; value: T }
  | { kind: "absent" }                                  // ps answered: no such pid
  | { kind: "unavailable"; errno: "ENOENT" | "EPERM" | "EACCES" | "OTHER"; detail: string };
```

`src/service/processInfo.ts` gains `readProcessStartTime(pid): Promise<ProcessReading<string>>` and
`readGroupMembers(pgid): Promise<ProcessReading<number[]>>`. The existing `processStartTime(pid): string | null` stays as
a thin wrapper for the callers that genuinely only need `string | null` **and can live with "unavailable" reading as
"absent"** — it must be documented as such, and every remaining caller named in the code.

The errno is taken from `error.code` on the spawn error (`ENOENT`, `EPERM`, `EACCES`) and from a non-zero exit that
produced no stdout as `absent` (that is how `ps` says "no such process").

### 4.2 The four call sites

| Site | Behaviour with `unavailable` |
|---|---|
| `acquireChainLock` | throws `ChainRejection("chain-start-time-unreadable")` whose message names the errno and the fix. A chain that cannot prove its own identity must not start — but it must say why in one line |
| `lockState` (reading another holder) | treats the holder as **unknown**: returns `{ kind: "held", holder }` with `identityUnverified: true` rather than `stale`. Refusing to steal a lock is the safe direction, and the field makes it visible |
| `openControlStore` | records the owner with `started: null, startTimeUnreadable: "<errno>"`. Recovery then requires the nonce match alone (it already re-reads the owner and compares nonces) and says so in the recovery record. The store **opens** |
| `runClaudeSession`'s `leftoverProcesses` | `null`, with the reading's errno on the returned object (`leftoverProcessesUnavailable`). `0` and "cannot tell" stay distinguishable |

### 4.3 What stays as it is

`isProcessAlive` already answers correctly (`kill(pid,0)`, `EPERM` ⇒ alive). Its one remaining gap is that `EPERM` also
means "exists but not mine", which for pid-reuse is fine (a reused pid is not mine either, and the callers compare start
times when they care).

## 5. Where the change lands

`src/service/processInfo.ts` (the tri-state readers), `src/chain/lock.ts`, `src/control/store.ts`,
`src/chain/launch/claudeCode.ts`, `src/service/manager.ts` + `src/service/servicePanel.ts` (signatures), and one new
rejection code in `src/chain/rejection.ts`. `src/entry/discovery.ts` keeps using `isProcessAlive`.

## 6. Criteria

1. **`openControlStore` opens where `ps` is refused.** A store opened with an injected `ps` that answers `EPERM` returns
   a store whose owner records `startTimeUnreadable: "EPERM"`; the process does not throw. Mutation: remove the
   `unavailable` branch → the criterion gets the raw execFile error.
2. **A chain lock refuses by name.** `acquireChainLock` under the same injected `ps` rejects with
   `chain-start-time-unreadable` and a message containing `EPERM`; mutation: return `null` from the reader → the
   rejection is the old natural-language sentence with no errno.
3. **A leaked-process reading never throws.** `runClaudeSession` returns with `leftoverProcesses: null` and
   `leftoverProcessesUnavailable: "EPERM"`; mutation: drop the catch → the call throws.
4. **`ENOENT` and `EPERM` differ in the text.** Both criteria above assert the errno appears; a criterion with a `ps`
   that does not exist asserts `ENOENT`.
5. **Three-way state is observable on the reader itself.** `readProcessStartTime` with an injected executor returning
   (exit 0, text), (exit 1, no text), (spawn `EPERM`) produce `known`, `absent`, `unavailable` respectively. This is the
   criterion the other four rest on, so it comes first.
6. **No behaviour change where `ps` works.** The whole existing suite stays green with no injected failure; every new
   branch is reached only through the injected executor.

## 7. Honest boundaries

- Injected `ps` is not a sandbox. The tester observed `EPERM` on macOS inside Codex's sandbox; whether a given container
  answers `ENOENT`, `EPERM` or a non-zero exit with a permission message is unverified. Criterion 5's injected matrix is
  where this is pinned, and it does not depend on any real sandbox.
- `lockState` choosing "held but unverified" over "stale" is a deliberate trade: it refuses to steal a lock it cannot
  check. A machine that loses `ps` permanently will accumulate stale locks a person must remove. The alternative — treat
  unknown as stale — lets two chains run at once, which is worse.
- The chain lock still needs a start time to prove identity. If `ps` is unavailable there is no fallback in this change;
  the chain names the reason and stops. Making it work there needs §3's kernel source.

---

## Correction — 2026-11-30, session `agent-ae1b2122c1ca33ce5`, based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`

This correction supersedes conflicting claims and criteria in §§1–7. It is a design, not an implementation. The prior
text is retained as history. The source checks below are against the named commit; the `incremental_vacuum` remark in
the handoff concerns #560 and is not part of this change.

### Evidence and scope

- `launchClaudeCode`, not `runClaudeSession`, calls `groupMembers` both to count and to decide whether to kill and wait
  for a session's remaining process group. An unknown group is therefore a safety decision, not merely a missing metric.
- `SessionEntrySchema` strictly requires a nonnegative number for `leftoverProcesses`; `runSessions` copies the launch
  result into a record that `commitChainRecord` validates. Simply returning null breaks recording. Existing v1 records
  and their numeric counts must remain readable.
- `servicePanel.ts` needs its own start time before taking the managed panel lock. `instance.ts` uses the holder's start
  time to remove a stale lock; `detached.ts` uses it before signalling; `managerConflict.ts` uses it for conflict checks.
  The nullable wrapper proposed in §4.1 is unsafe at all of these sites. `panel/chains.ts` currently maps any lock-read
  exception to `free`, which can falsely present a holder as gone.
- `openControlStore` uses host and canonical state path, an `ESRCH` death check, and a second nonce read to recover;
  the stored `started` value is not the death proof. A nonce is an ownership/change token, not proof of death. The
  `recovery-lock` serializes recoverers only: ordinary acquisition can race the rename and replacement. Likewise a
  panel lock's read-compare-unlink is not atomic, and chain unlock reads then removes a directory without excluding a
  concurrent acquisition. No claim of exclusive writers may rely on those checks alone.
- The existing readers directly invoke child-process APIs; no executor can presently be injected at these entry points.
  `isProcessAlive` treats errors other than `EPERM` as dead, so §4.3's general claim of correctness is too broad.

### Reader contract and test seams

Provide a synchronous start-time reader for the synchronous service/control callers and an asynchronous group reader
for the launcher, sharing a `ProcessReading<T>` representation. A `known` start time is a nonempty validated string;
`absent` is allowed only for a specifically documented, tested `ps` no-such-pid response (exit 1, empty stdout and
empty stderr, no spawn error or signal). A successful empty or malformed start-time response, any stderr on a failed
exit, another exit, signal, timeout, truncated output, parse ambiguity or unsupported platform is `unavailable`, with
`ENOENT`, `EPERM`, `EACCES` or `OTHER` plus diagnostic detail. A spawn error always wins over an exit status. Preserve
`LC_ALL=C` and `TZ=UTC` for all start-time reads, but account for existing service lock/panel records written without UTC:
never call an incompatible timestamp a proven PID reuse; refuse takeover/signalling when comparability is uncertain.
The implementation must specify and test a compatibility rule before changing the format; no guessed conversion.

A successful full group listing parses every nonempty line as exactly two positive integer PID/PGID values; malformed,
partial or failed listings are `unavailable`, never empty. A successful listing with no matching rows is `known: []`;
`absent` is not used for a group. PID and PGID inputs must be positive safe integers. A `kill(pid, 0)` probe has its own
three-way contract: success or `EPERM` means present, `ESRCH` means absent, all other errors mean unknown. Do not use a
nullable compatibility wrapper in a decision about ownership, signalling, recovery, conflicts or status.

Inject the executor/probe as an explicit dependency with production defaults, not a mutable global or PATH manipulation.
Thread it through `openControlStore` options, `lockState`/`assertLockFree`/`acquireChainLock` and the preflight and
command call paths, `LaunchRequest`/default chain dependencies, and `ServiceContext`/`runServicePanel`/`acquirePanelLock`.
Tests must exercise the real entry points with their injected dependency, including asynchronous and synchronous failure
paths. Avoid changing caller APIs where an explicit scoped adapter can preserve them; do not conflate an injected fake
with evidence about a real sandbox.

### Control store and panel

A fresh control store may open when its *own* start-time read is unavailable: write `started: null` and a bounded
`startTimeUnreadable` reason; keep nonce, PID, host and canonical path. Extend and validate `readOwner` for both this
shape and existing nonempty `started` records; reject inconsistent/malformed shapes. Never use `started: null` as death
evidence. Recovery still requires matching host and path, `kill(old.pid, 0)` returning **ESRCH**, and the same nonce
on reread; success/EPERM/other errors refuse. PID reuse can conservatively block recovery. Keep `dispatchBlocked` and
existing recovery record/behavior; do not invent an audit record that the implementation does not actually persist.
The owner's own `absent` or malformed reading is also an explicit named failure/unknown, never a fabricated timestamp.
Machine identity failures remain independent failures.

Managed panel startup cannot safely create its existing PID/start-time lock without a verified own start time: refuse
with a named reason and errno, without starting a panel or taking a lock. This means the unmanaged control store may
open under `ps` failure while the managed panel cannot; §2's promise that the panel opens is withdrawn. For a holder
whose start time is unavailable or not comparable, retain the lock and return a distinct unverified/busy result, never
unlink or report a confirmed live holder. Proven absence or comparable mismatching start time can identify a stale
holder only within the serialized protocol below. Malformed locks remain blocked for manual inspection. Detached
stop/restart/uninstall must refuse on unknown and send no signal or delete installation files; state displays unknown,
not stopped. Manager-conflict checks must refuse starting/restarting when a relevant recorded identity is unknown,
including dynamic/no configured port. Discovery and wait-for-exit must not turn unknown liveness into absence.

### Concurrency and recovery boundary

For each control state directory, panel lock, and chain worktree, introduce a distinct atomic filesystem guard directory
in the same local filesystem. **All** participating acquisition, stale takeover, explicit unlock and release paths for
that resource must hold its guard across observing, validating, modifying and publishing the corresponding lock/owner;
normal acquisition must also participate. A holder's guarded release checks its unique ownership token before removal.
Publish a fully written owner before dropping the guard; a failed or incomplete publication blocks subsequent users.
Do not use a check-then-unlink or a nonce reread as a substitute for that guard. Store recovery keeps the guard through
old-owner validation, retirement, replacement and new-owner publication, then opens the database only after ownership
is established; failures retain enough state to prevent another writer from being admitted. Explicit chain unlock must
revalidate under the same guard and must not remove an unknown/live holder, including a newly acquired lock. Chain
`lockState` returns held-but-unverified with reason for unknown; the panel reports unknown separately rather than mapping
exceptions to free or `holderGone`. Chain release must not remove another holder's lock.

A guard is acquired by atomic `mkdir` and never automatically stolen or deleted based on PID, timestamp, timeout, or
nonce. A crash while holding it leaves a named busy/manual-recovery condition, including a crash between lock directory
creation and owner publication. A person may remove the orphan guard only after independently stopping **all** relevant
Orca processes and checking the resource; no automatic retry may assume this has happened. Safety is guaranteed only
among upgraded participants using the same canonical resource path on a local filesystem with atomic mkdir/rename, in
the same PID namespace and host identity, and without external/manual lock tampering. Mixed old/new binaries, separate
PID namespaces, network filesystems or a person removing a live guard are outside this guarantee. Upgrade requires all
old processes stopped before starting a new one. This is a deliberate availability tradeoff; do not claim the existing
port bind, recovery-lock, or `assertOwner` fixes the race. Tests use private temporary directories.

### Session cleanup and records

On initial group reading unavailable after a spawned session, record `leftoverProcesses: null` with
`leftoverProcessesUnavailable` containing the reason; do not infer zero, do not start another session, and stop the
chain as an anomaly with actionable detail. Do not send a new cleanup signal to an unverified group solely because the
reading failed; report that processes may remain and require inspection. Existing timeout/abort termination remains
bounded, but an unknown result during the post-signal wait also stops the chain as an anomaly and must not be reported
as a successful cleanup. For known positive members, retain the existing cleanup attempt and explicitly report failure
or inability to verify emptiness. An empty known group is zero; a launch that never created a child retains zero because
there is no session group to inspect. This change does not establish a race-free OS process-group identity between
observation and signalling; PID/PGID reuse and descendants escaping the group remain explicit limitations, not proofs of
cleanup. Avoid adding a further blind signal in the unknown case.

Extend the strict v1 session schema to accept either the historical nonnegative count with no unavailable field, or
null with a required bounded reason; reject null without reason and numeric count with a reason. Thread this through
`SessionResult`, `runSessions`, record writing/reading, panel/API types and any consumers. Old records remain readable;
new null records are not readable by older strict-schema binaries, so the stopped-old-process upgrade boundary applies
and downgrade requires an explicit compatible reader, not rewriting historical records. Persist the anomaly and reason
before returning; if committing fails, preserve the existing uncommitted-record failure path and report it.

### Acceptance criteria for the implementation

The runnable gate for the eventual patch set is `npm test` under Rule 18; report selected and deferred/skipped files.
The following are targeted assertions that must be included in that gate or named explicitly as deferred. For every new
branch, identify a mutation deleting that branch and observe its criterion turn red in a `git clone --local` copy.

1. Reader matrix covers valid time, specifically confirmed absent, all three spawn errors, nonzero with stderr, nonzero
   other than 1, successful empty, signal/timeout, malformed and partial group output, and an empty valid group. Assert
   `EPERM` and `ENOENT` are distinct. Unknown liveness errors never become dead.
2. An injected `EPERM` opens a fresh control store with a valid null-start owner; close and reread work. Legacy owners
   remain readable. Recovery refuses live/EPERM/unknown, mismatched host/path, changed nonce and malformed owners, and
   accepts only ESRCH with matching identity; assert real state and `dispatchBlocked`, not just return values.
3. Orchestrated separate processes pause at each acquisition/recovery/release boundary. Race two recoverers and a normal
   opener, two panel stale-takeovers, and chain unlock versus a new holder; assert at most one owner enters the protected
   critical section and an old release never deletes the new lock. Kill a guard holder at each publication phase and
   assert later entrants refuse without modifying the resource. Exercise malformed/ownerless locks and manual recovery
   preconditions. These tests must use actual filesystem operations, not a mock mutex.
4. Inject unavailable self and holder reads through the actual chain and managed-panel entry points: assert named
   refusal, no lock theft, no panel launch, and distinguish unverified from confirmed running in CLI/panel. Test detached
   stop/restart/uninstall and manager conflicts: no signal, new start, or deletion on unknown. Panel lock read errors
   must be visible, never shown as free or holder gone.
5. Run the launcher with injected group results including unavailable initially and after a positive cleanup signal;
   assert no blind extra signal, no subsequent session, anomaly with reason, and persisted null/reason. Assert known empty
   and positive cases and launch failure remain distinguishable. Round-trip both old numeric records and new null records
   through actual commit/read and panel API; invalid field combinations fail schema validation.
6. Run the existing affected normal-`ps` tests and verify known timestamps, PID reuse, cleanup and recovery still work.
   Include legacy timezone/comparability fixtures and ensure no unsafe takeover or signal on an uncomparable record.

Open safety limitation: a PID/start-time check followed by a signal cannot atomically bind the signal to a process
identity, and group enumeration cannot prove all descendants are gone. This design does not claim to solve that OS-level
race; a stronger platform-specific handle or containment mechanism needs a separate design. Manual intervention and the
stated isolation assumptions are necessary when evidence is unavailable.

---

## Review round 2 — 2026-11-30, session `agent-ae1b2122c1ca33ce5`, based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`

All six review findings are accepted with the qualifications below. This section supersedes conflicting portions of the
preceding Correction. They were checked against the named baseline; no implementation or test run is claimed here.

### 1. Unknown cleanup must quarantine the worktree

**Accepted.** `src/chain/run.ts` releases the chain lock in `finally` after `runSessions`, even after an anomaly. A
stopped supervisor therefore does not establish that its descendants stopped. Stopping the next session inside that
one supervisor is insufficient.

Under the chain resource guard described above, create a durable per-worktree quarantine marker **before every session
spawn**, with chain/session identifiers and a fresh token. Write a complete private file, fsync it and its containing
directory, and only then permit the spawn. A missing marker is normal only when no active/incomplete session is recorded;
if the owner or session state indicates a possible spawn, a missing marker is unknown. Malformed, unreadable, partial,
or inconsistent state is likewise unknown, never permission to proceed; acquisition and explicit unlock must check the
marker and session state under that same guard. A marker created before a spawn that never happened may conservatively
require inspection. On a successful
launch, capture whatever PID/PGID and outcome evidence is available without claiming it proves process identity. A
verified no-child launch failure, or known-empty group after the normal cleanup, may clear the marker under the guard
only after its corresponding result has been durably recorded as described below. Failure to publish, sync, verify or
clear it leaves the worktree blocked. An unverified group, failed cleanup, wait timeout, crash or lost result keeps the
marker even when the supervisor releases its ordinary lock. No stale-lock removal, restart, PID death, timeout or nonce
alone may clear it. If guard acquisition or marker write fails before spawning, do not launch. The marker is separate
from the committed chain record so a Git failure cannot unblock a worktree.

A person may explicitly clear a specific marker only after stopping all relevant supervisors and independently
inspecting/ending any remaining descendants and their ability to write the worktree; a fresh empty `ps` group alone is
not proof about escaped descendants. The clear operation takes the same guard, revalidates the exact marker token and
refuses on guard contention or changes. It identifies what was cleared and leaves an attributable durable local audit
entry before clearing; if that entry cannot be written/synced, the marker remains. If the platform cannot provide this
ordering or the operator cannot establish safety, recovery stays blocked; no automatic forced clear is specified.
Manual interference, escaped descendants, power-loss durability outside the documented filesystem assumptions, and
old binaries ignoring the marker remain outside the guarantee. The pre-spawn marker protects supervisor crashes, not
arbitrary external writers.

Criterion: with real temporary filesystem operations and deterministic pause/crash hooks, kill at marker creation,
after fsync, before/after spawn, during result write, and during guarded release/clear. A fresh process must never start
another session until safe clear; failed sync and malformed marker block. Simulate an unknown group with a still-live
writer and prove a second chain cannot start. Test safe clear, stale token, concurrent clear/acquire and failed audit;
mutation removing the pre-spawn marker or allowing release to clear it must turn these assertions red.

### 2. Read-side consistency

**Accepted.** `lockState` and `chainRepoView` inspect lock files concurrently with publication/removal, and the former
can see a directory before `holder.json` exists. Extend the guard protocol to *consistent snapshots*: acquire the same
resource guard for lock/owner/marker reads used by status or a decision. Guard busy, acquisition/read failure, malformed
publication or inability to obtain a snapshot returns a named unknown/busy result, never free, stale or gone. Release
the guard after capturing the snapshot; a snapshot is an observation at that point, not a reservation or a guarantee
that the state remains current. Mutating decisions revalidate under the guard at the actual operation. Do not hold a
guard while waiting for a process to exit or while making a remote request. Apply the same rule to panel-lock and
control-owner status consumers when presenting their ownership state.

Criterion: pause a real process after creating each lock but before publishing its owner, and during removal/replacement;
concurrent status must answer unknown/busy, never free or stale. Test failures taking the guard and reading state, then a
consistent snapshot after release. Mutation bypassing the guard on a status read must fail the paused-publication test.

### 3. Reconciliation liveness is also tri-state

**Accepted, with scope clarification.** `src/control/driverLanding.ts` `processAlive` maps every error other than EPERM
to false; `stepR` feeds that boolean into `reconcileNextAction`, which can choose spawn. `integrationResolve.ts`
`advanceIntegrationResolution` uses the same helper and action; unlike `stepR`, it does not handle the `orphan` action
before proceeding to spawn. These are kill-probe failures rather than `ps` failures, but become in scope because this
Correction changes the liveness contract. The issue is not limited to the integration path.

Inject the three-way liveness probe into both entry paths. For a recorded PID with unknown liveness, block or wait with
an explicit observable unknown reason before collect, delete, spawn or other destructive work; a recorded live PID waits,
and only ESRCH establishes absence. An unresolved spawn with no PID remains orphan/blocked in **both** paths, never
respawned; preserve independently validated terminal collection only where it cannot race a live writer. In particular,
move the integration `spawnSeq === 0` directory removal behind the decision that makes it safe. Do not treat a terminal
file alone as proof that a recorded process exited. A present/reused PID may conservatively delay progress. Persist or
surface the blocked reason through each path's existing state without claiming an exact process identity from kill(0).

Criterion: at both real entry points inject EPERM, ESRCH and an unrelated error for recorded PIDs, and exercise terminal,
nonterminal, collected and uncollected loop states; unknown/live cause no spawn, collection or directory deletion, while
ESRCH follows the existing eligible path. Test `spawning=true,pid=null` in integration as well as landing, including
`spawnSeq=0`; no directory is removed and no second child is started. Mutation mapping unknown to absent or letting the
integration orphan fall through must fail.

### 4. Start-time precision and signalling

**Accepted.** `ps -o lstart` records seconds, so the same PID reused within that second can compare equal. UTC fixes
comparability, not precision; equality plus PID is only a heuristic and is not proof of process identity. The separate
check followed by `kill` also has a reuse race. A successful check must not be described as guaranteeing a safe signal,
exclusive identity, or proof that a lock holder is the original process.

This revision does not specify a portable race-free signalling primitive. For the stronger guarantee the implementation
must use an OS-supported process handle/containment mechanism with a separately reviewed lifetime contract; until then,
any path that requires proof of identity before signalling an unrelated recorded PID is **blocked**, including detached
panel stop on a record recovered across processes. It must report the reason and allow human inspection; a matched
second-resolution timestamp is insufficient. Existing in-process child/process-group termination remains subject to the
explicit group limitations above and must not be advertised as an identity guarantee. Adopting a stronger mechanism is
outside this design and cannot be silently substituted with another timestamp check.

Criterion: simulate same PID and same `lstart` for different process generations and a change between check and signal;
no recorded-PID signal is emitted. Verify unknown and legacy timestamps also refuse; a deliberate mutation restoring
match-then-signal must fail. These deterministic fakes establish policy, not real kernel-handle safety.

### 5. Persist unknown before fallible post-session work

**Accepted.** In `runSessions`, after `deps.launch` returns, `exitCheckpointAtHead`, Git facts and `decideNext` all run
before the session is pushed to the record. Any can fail and replace the intended anomaly. A Git commit alone is not an
adequate first durable write.

On receiving unknown/failed cleanup, first update the existing pre-spawn quarantine marker with the bounded reason,
session identity and any available outcome, atomically publish and fsync it and its directory, before checkpoint reads,
Git facts, decision logic or ordinary chain-record commits. Then stop without starting another session. Attempt to write
and commit the chain record with that anomaly; if record writing or commit fails, report the separate failure and leave
the durable marker intact. If marker update/fsync itself fails, retain the original pre-spawn marker, report that the
specific reason could not be persisted, and remain blocked. On restart the marker is authoritative evidence of an
unresolved session even if the chain record is absent or older. This does not promise persistence of an error when the
storage itself refuses all writes.

Criterion: inject failures individually into checkpoint lookup, each subsequent Git fact, decision, record write,
commit, marker write and fsync. For post-marker failures, a new process reads the original unknown reason and quarantine;
for failed marker update it sees at least the pre-spawn block and an explicit error. Verify neither failure nor `finally`
clears quarantine. Mutation placing the marker update after Git/checkpoint must fail the injected-failure test.

### 6. Chain panel protocol and old clients

**Accepted.** `src/panel/chains.ts` exposes `holderGone: boolean`; `web/src/ChainPanel.tsx` treats `false` as running,
uses it to display a current session and offers the stop action. Merely adding an unknown field while returning false
therefore misleads already-served clients; mapping unknown to true would falsely claim orphaned.

Version the chains read protocol explicitly: a new endpoint or negotiated version returns a holder state of `held`,
`gone`, or `unknown` (with a bounded reason); the new Web UI displays unknown and does not offer actions requiring a
confirmed holder. The legacy endpoint keeps its exact boolean contract **only for known observations**. If any chain
in its response has unknown holder state, return a non-2xx error with an explicit code, never a fabricated boolean or a
partial successful response that old clients could mistake for complete state. Confirm the old client renders the error
rather than cached running data; if its actual error handling cannot do that, block rollout until it is made safe. Serve
and test matching new server and web bundle, and require the old-process shutdown upgrade boundary; cached clients must
receive the legacy non-2xx behavior. Changes to chain view field lists and API consumers are part of the eventual patch.
The status is a snapshot, not authority to signal or remove anything.

Criterion: exercise new UI/API for held, gone and unknown; confirm unknown shows no running claim or unsafe action.
Run the actual old client against the legacy endpoint's unknown response, including a previously cached running result,
and assert no running/stop presentation remains; assert legacy known responses retain their old shape. Mutation returning
`holderGone:false` for unknown or serving stale successful data must fail. If this compatibility behavior cannot be
established, rollout is blocked rather than claiming a safe mixed-version deployment.

---

## Review round 3 — 2026-11-30, session `agent-ae1b2122c1ca33ce5`, based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`

This section supersedes conflicting instructions in the preceding Corrections. These are source-verified design
revisions, not implemented behavior or test results.

### Legacy Web client caches successful state

**Accepted.** In `web/src/App.tsx` `loadChains` replaces `chains` only on success; its catch sets `chainOutcome` but
leaves the previous `chains` intact. `ChainPanel.tsx` consequently continues rendering cached `running` and its stop
button after a non-2xx response. Round 2's proposed legacy error response cannot cause already-running old JavaScript
to clear that cache and cannot establish safe compatibility.

The new bundle must clear or invalidate cached chain data immediately on *any* failed, malformed, or unknown refresh,
display an explicit unavailable/unknown state and suppress the running claim and stop/start controls that depend on
that snapshot. Prevent older in-flight responses from reinstating data after a newer failure or unknown result by using
request generations, including overlapping timer and action refreshes. A new successful, validated response can restore
known display. Server-side start/unlock checks remain authoritative irrespective of the displayed state; an unknown
legacy read still receives non-2xx, but this does not repair already-loaded old clients.

**Rollout blocker:** an existing old tab cannot be remotely made safe by changing this API response. Do not claim safe
mixed-version operation. Deployment must ensure every old panel server and old browser tab/service-worker/bundle that
could reach the new server has been stopped or reloaded into the new validated bundle; if that cannot be established,
rollout is blocked. A new server must serve the corresponding new bundle and disallow cached old assets for new page
loads, but HTTP cache headers or a version field do not invalidate an already-running old tab. The design does not
claim it can detect or forcibly close all tabs. Even the new UI is a periodically sampled view: before a failed refresh
arrives, previously observed state may be stale, so it is not an authorization to mutate.

Criterion: mount the actual new App, receive a successful running response, then exercise non-2xx, network failure,
malformed response and explicit unknown. Each removes the running claim and controls, and shows unknown/error; resolve
an older in-flight successful request after the failure and verify it cannot revive them. Then deliver a newer valid
response and verify recovery. An actual baseline old App test must demonstrate the existing stale-cache behavior, so it
cannot be mistaken for a passing compatibility test. Test new server/bundle version and caching headers; these tests do
not prove that all real old tabs were closed. Mutations retaining cached chains on failure or accepting an older response
must turn the new App assertions red.

### Unknown cleanup must not write the contested worktree

**Accepted.** `run.ts` currently executes checkpoint/Git reads, pushes session data, and finally calls
`commitChainRecord`; `record.ts` writes a worktree file and runs `git add`/`git commit`. If a surviving session can
still write, these operations can race it. Round 2's instruction to attempt a record commit immediately after unknown
cleanup is withdrawn.

Place the pre-spawn quarantine marker and its durable outcome journal under the worktree-specific `chainStateDir`
(`.git/orca-chain` for an ordinary checkout and the linked worktree's own Git directory), outside the checked-out
worktree. Resolve that path before spawning and retain it; after unknown cleanup do not run Git even to rediscover it.
These files carry explicit private modes and are written atomically and synced under the resource guard. The journal
records the reason, identifiers and available outcome before any fallible checkpoint or Git operation. Once unknown is
observed, take the early anomaly path: no checkpoint lookup, Git fact, worktree record write, git add/commit, new session,
or other worktree mutation. Report the durable journal location and why final chain-record reconciliation is pending.
The ordinary lock may be released under its guard only while the quarantine remains; inability to write the specific
reason retains the already-durable pre-spawn marker and reports the failed write.

After a person has independently stopped and inspected remaining processes, an explicit recovery operation obtains the
same guard, validates the marker token and durable journal, and records the stopped/anomaly session in the ordinary
chain record. It may use Git only after that human-established quiescence, and it must retain the quarantine if the
record write/commit or audit fails; no automated recovery guesses that the worktree is safe. Clear the marker last,
after the record and attributable audit are durable. Recovery must be idempotent after each crash boundary: inspect
existing record/commit and journal before writing, never duplicate a session or commit, and retain quarantine on an
ambiguous outcome. Existing `commitChainRecord` does not provide this transactional guarantee; the implementation plan
must specify its durable reconciliation and crash tests before claiming it. If safe reconciliation cannot be proved,
leave quarantine in place and report the worktree blocked. The state directory is outside the checkout but within the
Git directory; it is not an OS security boundary against a malicious child with the same filesystem permissions.

Criterion: keep a fake session writer live while injecting unknown cleanup; instrument all worktree and Git operations
and assert there are no post-result calls to checkpoint/Git, record write, add or commit, and no next launch, while a
fresh process can read the journal and sees the blocked marker. Exercise reason-write failure and crash at every journal,
record, audit and clear boundary. After simulated human quiescence, retry recovery and prove one recorded session, no
duplicate commit, and a marker that clears only on complete success; ambiguous or failed reconciliation remains blocked.
Mutation calling the existing final commit in the unknown path must make the live-writer test fail.

### Recorded PID signals and ordinary detached panel operations

**Review round 2 revised.** `src/service/detached.ts` ordinarily implements stop/restart/uninstall by comparing the
recorded `panel.json` PID and start time with a fresh `ps` reading, then signalling the PID. An unconditional ban on
cross-process recorded-PID signals removes these normal operations even with working `ps`, beyond the requested #592
change.

Two options were considered. A kernel process handle or a stronger containment protocol could give stronger identity
and signalling guarantees, but requires platform-specific design and does not automatically solve escaped descendants.
Preserving the current PID plus comparable start-time check keeps existing normal operations with a known pre-existing
risk; this revision selects that behavior for #592. With a known, comparable and matching reading, detached stop may
signal as before; mismatch, absent, or unavailable follows the existing appropriate no-signal/refusal behavior, with
unknown explicitly refused. Restart and uninstall proceed only after stop establishes its normal successful outcome;
unknown means neither a signal, subsequent start nor deletion. The legacy timezone comparability rule remains required:
a value that cannot safely be compared is unknown, not a match. A positive liveness probe or equal timestamp alone is
not a proof of original identity.

The selected behavior does **not** guarantee signalling the intended process: `lstart` has only second resolution,
and the PID can be reused between checking and signalling, including same-PID same-second reuse. These are pre-existing
limitations, not fixed by this issue; the design must expose them honestly and must not call this path race-free or
identity-proven. If a requirement for strict process-identity safety is imposed, the two goals cannot be met with this
mechanism: block implementation/release of that stronger guarantee until a platform-specific handle/containment design
is reviewed. Do not silently fall back from a promised stronger guarantee to `ps`.

Criterion: with injected deterministic probes and signal spy, matching comparable `ps` preserves stop and permits
restart/uninstall after the stopped outcome; unavailable `EPERM`/`ENOENT`/OTHER and uncomparable timestamps send no
signal, perform no restart or uninstall deletion, and report why. Mismatch never signals. Test same-second PID reuse
and check-then-signal replacement as documented limitations: show that the heuristic cannot distinguish them, rather
than falsely asserting the target is safe. A mutation treating unavailable as absent or as a match must fail the
unknown-path tests.

---

## Review round 4 — 2026-11-30, session `agent-ae1b2122c1ca33ce5`, based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`

This section supersedes conflicting text in earlier Corrections. It is a specification review, not an implementation or
observed test result.

### Unresolved session covers exceptions before a cleanup result

**Accepted.** In `src/chain/launch/claudeCode.ts`, log closing, group enumeration/waiting and stdout reading can throw
after a child was spawned and before the caller receives a result. `src/chain/run.ts` catches errors around
`runSessions` and then attempts a final record commit. A rule that only recognizes a returned unknown reading misses
these paths.

Treat the session as unresolved from the instant the pre-spawn quarantine marker is durably published until an
explicit **safe completion proof** is durably recorded: either spawn is known not to have created a child, or the
created child's cleanup is completed and its group is verifiably empty according to the bounded reader, subject to the
already documented escaped-descendant and PID/PGID limitations. A failed spawn callback, log close/read error, rejected
launcher, exception, abort, signal, timeout, supervisor crash, incomplete wait, or lost result is not that proof by
itself. Spawn failure must distinguish a confirmed spawn error with no child from an ambiguous failure after a child
may exist. In every unresolved case, including exceptions thrown before any `SessionResult`, the outer supervisor must
skip all checkpoint/Git operations and worktree writes, preserve quarantine, and try to persist the bounded anomaly in
the private journal. A journal failure still leaves the durable pre-spawn marker and produces an explicit diagnostic.
Do not unconditionally run the final record-writing catch/finally path. Releasing the ordinary chain lock remains
permitted only with quarantine intact and under the resource guard; later acquisition and unlock check quarantine.
A safely completed session may follow the normal record path only after the proof has been durably recorded; failure
or ambiguity writing it remains unresolved. No code may clear a marker on a generic launcher exception.

Criterion: inject failures after spawn at child-event handling, stdout/stderr close, initial group read, post-signal wait,
stdout read and launcher return, plus a thrown injected launcher that may have spawned a child. Assert a second chain is
blocked, the original marker survives, a fresh process sees journal/marker, and no checkpoint call, Git invocation or
worktree record write occurs. Contrast a verified pre-child spawn failure and a durably verified empty group. Crash or
inject fsync failure between proof and marker clear: no new chain is admitted until valid recovery. A mutation restoring
unconditional final commit, or treating any exception as no child, must fail.

### Concrete panel timestamp versions and legacy behavior

**Accepted.** At the baseline, `service/processInfo.ts` uses `LC_ALL=C` but inherits local `TZ`; `instance.ts`
serializes unversioned `{pid,startTime}` and `panel.json` has an unversioned `startTime`. Earlier text required a
compatibility rule without specifying one. Define new panel lock and panel metadata records with an explicit identity
format version `2`, `pid`, and `startTime` produced by `ps -o lstart=` with `LC_ALL=C,TZ=UTC`. Validate the entire
record and compare only v2 with a new v2 UTC reading. Keep `url`, `socketPath` and `version` fields in panel metadata;
the identity format version has a distinct name such as `identityVersion`, not the existing product `version` field.

Unversioned legacy records remain readable for inspection and display, but their inherited timezone is not recorded;
no portable, reliable comparison to v2 UTC exists. Treat every legacy timestamp comparison as **unknown**, even when
strings happen to match. Do not automatically unlink its panel lock, signal its PID, overwrite its metadata, or claim it
is gone based on this comparison. A fresh installation or a panel started after old processes have been stopped can
create v2 records. An existing legacy installation therefore needs a documented, explicit, guarded human recovery step:
the operator independently stops the old panel and verifies its processes, records attributable recovery evidence,
and only then removes/replaces its exact legacy artifacts. No automatic migration asserts identity from a guessed local
timezone. If old processes or artifacts cannot be safely inspected, startup/stop/restart/uninstall stay blocked. For a
valid v2 record with a known matching v2 reading, retain the existing detached signal behavior and its explicitly stated
same-second/check-to-signal race; v2 is a format/comparability label, not a stronger process identity guarantee.

Criterion: real serializer/parser round-trip for v2 lock and panel metadata; compare UTC fixtures under differing host
TZ settings. For every unversioned legacy shape, equal-looking and unequal-looking readings both produce unknown, no
signal and no lock takeover; test malformed/unknown version likewise. Verify the explicit human recovery refuses changed
artifacts and requires stopped processes and audit, and then permits fresh v2 startup. Test v2 matching normal
stop/restart/uninstall and mismatching/unknown no-signal. Mutations treating legacy equality as proof or dropping TZ=UTC
must fail. The legacy recovery is an availability cost and an implementation/release prerequisite, not an already
available command.

### Private paths, durability and same-resource serialization

**Accepted.** Resolve the canonical worktree-specific Git directory once, before a spawn, using the same resolution for
all chain commands, status, acquisition, unlock, release and explicit recovery. For an ordinary checkout this is its
canonical `.git` directory; for a linked worktree it is the canonical per-worktree administrative Git directory, not
the shared common Git directory. Put the chain guard, lock, quarantine marker and journal in its `orca-chain` state
directory so every spelling/symlink of that same worktree converges on the same guard, while different linked worktrees
have distinct guards. Do not infer this path from a `.git` file's textual contents or fall back to a different guard
when canonicalization/Git resolution fails: return unknown/refusal before spawn. Verify the location is outside the
checkout and belongs to the intended worktree; if these conditions cannot be established, refuse. Resolve and retain it
before spawn so an exception path needs no Git call.

Create new state/guard directories with explicit `0700`, new marker/journal/owner/temp files with explicit `0600`;
existing user-owned modes are not changed. Verify file types, avoid symlink traversal or replacement of unexpected
entries, and use exclusive creation and atomic publication on the same filesystem. Fsync the file and containing
directory at each ordered publication, audit and removal boundary; if fsync, rename, write, permission checks, ENOSPC,
or ownership validation fails, fail closed without clearing the existing durable quarantine. No guarantee is made if the
filesystem cannot provide the required atomicity and durability; that environment is blocked. Filesystem permissions do
not protect the journal against a same-user child or external actor that deliberately alters the Git directory; that
threat requires a separately isolated owner and is outside this design.

Criterion: use private temporary repositories for both ordinary and linked worktrees, invoke operations via canonical and
symlinked paths, and verify all references to one worktree contend on the identical guard, while two different linked
worktrees do not share it. Assert new object modes, unchanged existing modes, unsafe symlink/file-type rejection, and
that paths resolve outside the checkout. Inject failures at creation, write, file fsync, rename, directory fsync, journal
update, audit and clear, including ENOSPC and EACCES, then restart and assert either the original marker/guard blocks or
no spawn ever occurred. Do not use real user Git directories or user data. Mutation changing a path alias to a separate
guard or ignoring a failed fsync must fail the corresponding criterion.

### Deployment and implementation blockers

**Accepted.** The old browser's in-memory cache cannot be invalidated by a new server's error. An operator must close or
reload every old tab and stop old panel processes before serving this change; the new bundle/server version and HTTP
asset caching policy must be checked. Since this design cannot enumerate arbitrary old tabs or service workers, neither
an API response nor a test can prove that a particular deployment has no old client. If the operator cannot establish
that boundary, the deployment is blocked; do not advertise mixed-version safety.

Before implementation is considered ready for rollout, review must also resolve the detailed crash-idempotent journal
and chain-record reconciliation protocol and the explicit guarded legacy panel recovery operation. Until their ordering,
audit and failure behavior are implementable and their acceptance criteria pass, keep the affected recovery paths
blocked. These are named open implementation prerequisites, not a claim that the current repository has those
operations.

---

## Path correction — 2026-11-30, session `agent-ae1b2122c1ca33ce5`, based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574`

Round 4's requirement that the chain state directory be physically outside the checkout is incorrect and is superseded.
The requirement is that it be inside the **canonical worktree-specific Git administrative directory**, separate from the
checked-out working-file set. In an ordinary checkout this is normally `<worktree>/.git/orca-chain`, physically inside
the worktree directory; in a linked worktree it is `orca-chain` inside that worktree's own administrative Git directory,
not the shared common directory. Resolve and verify the administrative directory for the intended worktree before spawn;
all aliases of the same worktree must use the same canonical resource guard. Do not reject an ordinary checkout merely
because `.git` is physically inside its root. Tests must verify the correct administrative location and separation from
working files for both layouts, rather than asserting physical containment outside the worktree root.

This placement and its modes do not isolate against a child or other actor with the same UID and filesystem access; no
such security guarantee is made. The crash-idempotent journal/chain-record reconciliation protocol and the guarded
legacy panel recovery operation remain implementation and rollout prerequisites as stated in Review round 4.
## Implementation status — 2026-12-01, session `68a5e25a`

Slices 1-3 of §4.2 are implemented on Orca `main` (topics: `feat(service): a process read is known, absent or
unavailable`, `feat(chain): a lock whose holder cannot be checked is unverified, not stale`, `feat(control): the store
opens where ps is refused`). `src/service/processInfo.ts` has the tri-state reader (§4.1); the chain lock reads
`unverified` and refuses to steal (§4.2 rows 1-2); the control store opens with `started: null` +
`startTimeUnreadable` (row 3).

**The fourth row is deliberately NOT implemented.** `leftoverProcesses` is written into the chain record, whose schema
is `.strict()` with `leftoverProcesses: z.number().int().nonnegative()` (`src/chain/recordSchema.ts:23`) and committed
to the worktree's `.git`. Making it `null` — what §4.2 asks — changes a published record format, which §6 criterion
does not cover and which this round will not do unilaterally. Until that is decided, `runClaudeSession` under an
unreadable `ps` still throws out of `groupMembers` (`claudeCode.ts:92`); the fix is the same tri-state reader plus a
record-format decision, not a code detail.

Also unverified at implementation time: criterion 4's "a `ps` that does not exist asserts ENOENT" holds for the reader
(`tests/service/processReadingTriState.test.ts`) but has no end-to-end test through a real sandbox.

## Implementation status — 2026-12-01, session `94b2f66d`: slice 4

The human ruled (this session) to widen the chain record. `SessionEntrySchema.leftoverProcesses` is now
`number | null` with an optional `leftoverProcessesUnavailable` (`ENOENT|EPERM|EACCES|OTHER`); `v` stays 1, so every
record written before still reads. `runClaudeSession` reads the process table through `readGroupMembers` (tri-state,
injectable `psExecute`); an unavailable reading records `null` plus the errno, still sends the group SIGKILL (harmless
when empty), and the session returns instead of throwing. Criteria: `tests/chain/launch.test.ts` (#592 slice 4) and
`tests/chain/record.test.ts` (round-trip of null, and an older numeric record unchanged). The earlier status section's
"deliberately NOT implemented" is superseded by this one and kept as written.
