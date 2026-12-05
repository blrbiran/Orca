# Four-repository master architecture design

Issue #644 · 2026-12-05 · Orca session `8f752ce6` continuation (controller) · baseline `f1bb8bd5`
(`test(panel): isolate qualification Git and witness each read mode (#646)`).

This document is the parent of the reviewed 2026-12-04 consolidation design, the 2026-12-05
next-boundary design, and the 2026-12-05 four-repository production architecture design. Those
three stay as published; this one records where they conflict, which reading governs, and what the
four programs are being converged into. A slice design still owns its own criteria; this document
owns the map, the roads between slices, and the gates that may not be crossed.

The operator's direction for this round (2026-12-05): total optimum over local convenience, least
technical debt, minimal human intervention; less code and fewer duplicated tests where deletion is
provable; better CPU, memory, transfer and latency, with order-of-magnitude gains pursued where the
work is history-scan, repeated parse or repeated round trip; a system that can be industrialized and
deployed, not merely one that works. The four rulings already made by the operator on 2026-12-04
(archived groups out of the default summary, WAL+NORMAL, merged orchestration kernel, ccloop event
log + snapshot) stand as constraints. If a measurement later shows one of them blocks a stated goal,
this document records the evidence and a proposed reopening; it never silently overrides one.

## 1. Intent and why now

Orca schedules work, dispatches agent runs through ccloop, keeps the decision and memory record in
ccmem, and freezes skill sets through SyncSkill. Each is separately deployed and separately
recoverable; none may read another's database.

The measured shape of the problem (Appendix A, reproduced at the baseline commit):

- Orca is 114,777 lines of source plus 29,749 in the web app, against 223,033 lines of tests. The
  `control` module alone is 285 files and 60,099 lines; `webProtocol.ts` 3,518, `webService.ts`
  2,992, `executionDriver.ts` 2,918.
- 11 strongly connected components hold 253 source files, the largest 197; 1,183 edges inside them.
  139 imports point from `control` into `flow` and 52 the other way.
- A full `/summary` read costs 1,178 ms and 960 KB for 202 groups, of which 95% is archived groups
  the default Web view does not display; `orca status` costs 1.5–2.1 s.
- The production execution lifecycle is one path (`webDispatch` → `executionDriver` → `flow`
  children), but a second round engine (`scheduler/run.ts` with `ControlService.run`) is still
  compiled, still costs a dimension of review, and has no production caller.
- The browser holds a 1,747-line hand-written mirror of server contracts and imports seven server
  modules for values.
- 1,446 test files and 10,070 direct `it/test` registrations (plus 385 `.each` templates); 968 files
  under 150 lines. The duplication is not titles (about 20 exact repeats); it is contract-level
  repetition.

None of this is a language problem. A rewrite would discard 262k lines of behaviour-preserving tests
and cannot reverse external effects already recorded on divergent stores. The problem is four structural
choices: a single large JSON body mutated from 40+ places, an unlayered `control` module, archived
history in every hot computation, and append-by-rewrite persistence in ccloop. Each is addressed by
a boundary replacement with a named retirement, not by a new kernel beside the old one.

## 2. Goals, non-goals, anti-goals

**Goals**

1. Every supported observable behaviour survives: commands, workflows, history, permissions,
   receipts, recovery, human approval points.
2. One authority per persistent lifecycle, with every other copy derived and rebuildable, and a
   mechanical proof that a derived copy cannot be written by two owners.
3. Common-path work proportional to what is returned or changed, never to retained history.
4. Code and tests shrink where deletion is provable: the duplicate implementation, its callers, its
   survivor and a retirement proof are named in a ledger before removal.
5. Order-of-magnitude wins at the boundaries where history scans, repeated parsing, repeated round
   trips and process starts dominate. Where the work is already near-constant (provider calls, cold
   package start, explicit full export, small fixtures) the goal is a measured improvement, not a
   multiple.
6. Expansion through narrow ports with declared capabilities: a new agent kind, provider, flow kind
   or repository enters without a conditional branch in the scheduler or the read path.
7. Each slice is independently deployable, independently reversible, and its rollback artifact is
   exercised on the platform it will be deployed to.
8. Recovery that does not need a person; when a person is needed, the reason and the action are
   named in the product's own output.

**Non-goals**

- No language migration in Orca, ccloop, ccmem or SyncSkill.
- No deletion quota. The operator's 50% figure is a direction for finding candidates; the accepted
  measure is net tracked lines and behaviours retired, reported per slice (Appendix A rules).
- No ANN or vector-store change in ccmem: 1,570 rows at p95 4 ms is not a bottleneck.
- No shared database, broker, service mesh or DSL without a measured need that a local mechanism
  cannot meet.
- No new product surface in this initiative.

**Anti-goals** (a design that satisfies the letter and fails the intent)

- A replacement kernel with shadow/dual persistence. It duplicates authority, cannot backfill live
  work, and has no safe rollback for effects already emitted.
- A big-bang cutover of a default, of a storage format, or of a read route.
- Deleting a compatibility path before the reader/writer matrix for its actual deployment is proven.
- A port, interface or wrapper with no live caller. "No caller" is a deletion, not an architecture.
- Counting test deletions by title, size or dead-export tools. Equivalence is proven by mutation.
- Declaring a performance win from bytes saved, from a warm core, or from a different durability
  level than production.

## 3. Hard constraints

- Rule 15: a plain `git push origin <ref>` is allowed only inside a session whose opening message
  the human began with `allow-push` (12-hour window, revoked by `deny-push`); every forced form
  (`--force`, `branch -D`, `worktree remove --force`, `prune`, non-fast-forward merges into `main`,
  `gh pr merge`) is always the human's own terminal. `--ff-only` merges, `branch -d` and non-forced
  `worktree remove` an agent may do. Mutations and fault injection only in `git clone --local` copies.
- Rule 13: published specs and `.superpowers/sdd/**` are never edited; corrections are appended.
  This document therefore appends a conflict section (Appendix B) rather than rewriting the three
  designs it absorbs.
- Rule 17: anything written outside the repository is redirected by environment variable in tests,
  gets explicit modes, and is registered by name in the owning spec.
- Rule 18 gates stand: per patch set and per merge `npm test` (changed part); `test:full` only at a
  release or on explicit request; `npm run verify` only when the human asks for a tag. A red run is
  reported as it is and re-runs are labelled "a re-run, not a gate"; nothing is filtered.
- These are Orca's development rules. ccloop, ccmem and SyncSkill keep their own (ccloop requires
  the human to name each existing criterion it rewrites); Orca's rules do not relax theirs.
- ccloop's own rules apply to ccloop: existing criteria are rewritten only on the human's naming of
  each one; the exact ccloop pin build is used for paired tests.
- Human decision points stay human: owner approval of auth, spend caps, merge schemes, corrections,
  and anything the product declares irreversible.
- Independent deployment units: Orca, ccloop, ccmem and SyncSkill keep separate release processes,
  data directories and rollback; no cross-repository lockstep release.

## 4. Authority map

Each row is a persistent lifecycle with exactly one writer. "Not an authority" lists copies that may
be used for display or for cross-checks but may never authorise an action.

| Lifecycle | Authority | Not an authority |
|---|---|---|
| Group admission, budget policy, delivery intent, command receipts, task/flow scheduling | Orca control store (`<stateDir>/control.sqlite`, owned under the service lock; `groupWrites.ts` is only the group-body writer) | Web projections, CLI compact views, derived membership index, any cache |
| Work lineage and attempt identity | Orca `runs` + immutable envelope + `work-claim` outbox, written in one transaction at dispatch | ccloop run directory, transcripts, driver diagnostics |
| Corrections and reviews | Orca `reviews.jsonl` + correction records + the Git-rendered decision history; the ongoing correction is exported to ccmem asynchronously and does not move authority | ccmem's imported copy (it is a memory, not the decision), Web views |
| Attempt execution and provider-observed usage | ccloop run directory: authoritative transitions + evidence high-water; versioned control protocol | Orca's copy of usage in `usage_ledger` (a settlement, not an observation), transcripts |
| Session lineage, retrieval, memory mutations | ccmem SQLite, daemon as routine writer after the intake slice; CLI writers inventoried before that claim | Hook response cache, injection cache, export files, Orca's decision ledger copies |
| Skill source and manifest, remote publication outcome | SyncSkill local source/manifest store is the authority for *what should be published*; the receiver's committed stage receipts are the authority for *what is published* | rsync exit codes, remote directory listing alone, cached manifests |
| Git refs, trees and decision history of a target repository | the target Git repository | Orca's `attemptSha` copies, ccloop's landing record, SyncSkill's deployed copies |
| Declared/observed provider capabilities | the owning agent installation's catalog, read by ccloop | Orca profile files, frozen contract copies |

Rules that follow from the map:

1. A derived copy carries the identity and the watermark it was derived from. A consumer that cannot
   prove the watermark treats the copy as absent and falls back; absent is never zero and stale is
   never valid.
2. Cross-boundary retries carry a stable intent identity. A lost receipt is reconciled against the
   external authority (Git old/new ref and tree, ccloop receipt bound to generation, receiver
   published hash) before any retry. Unobservable operations are never replayed blindly.
3. An unavailable dependency is reported as unavailable, never as deletion or success.

## 5. Target module architecture

### 5.1 Orca

Four layers, enforced by dependency direction, not by directory aesthetics:

```
domain        pure rules over values: budget arithmetic, policy decisions, state derivation
application   use cases: commands, scheduling decisions, settlement, recovery
adapters      SQLite store, Git, ccloop port, filesystem, transport (HTTP, socket, CLI)
composition   server/panel wiring, CLI wiring, MCP wiring
```

- `domain` imports nothing from the other three and performs no I/O. It is where invariants live and
  where the unit layer of the test programme targets.
- `application` may import `domain` and the port *interfaces*; it must not import SQL, `child_process`
  or Express.
- `adapters` implement ports. Transport never becomes a policy dependency: an HTTP handler calls a
  use case, never the reverse.
- `composition` is the only place that knows concrete constructors.
- A port is created when a second real implementation or a test double of a real boundary needs it.
  `src/ports/` is currently empty and stays empty until then; the directory is not an invitation.

Cycles are retired by moving a *value* or a *rule* out of the cycle, not by splitting files. The
existing gate (`scripts/check-imports.mjs`, AST + tsconfig resolver, cyclic *edges*) is the
instrument; its baseline may only shrink except when a slice records which edge it removed and which
replaced it. Target state: zero cyclic components, reached by named extractions, not by a deadline.
The first three extraction targets, in order, are `webService.ts` (assembly mixed with policy),
`executionDriver.ts` (2,918 lines of lifecycle + settlement + recovery) and `flow/kernel.ts`
(1,319 lines that import `control` 52 times).

**Browser boundary.** `web/src` may import two things from the repository: type-only declarations
generated from canonical contracts, and pure value modules under a shared boundary with no Node
imports and no I/O. The rule is transitive: a module reached from a browser value import must itself
have no `node:*`, no filesystem, no store and no business assembly anywhere in its reachable graph —
"lands in `contracts/`" is not enough. Today `web/src` imports server modules for values
(`budgetSuggestions`, `taskCost`, `sessionCleanupCommand`, `transcriptLiveness`,
`suiteCountEvidenceProtocol`, `structuredOutputHint`, `repeatedFailureStop`) and `controlTypes.ts`
(1,747 lines) mirrors 39+ contracts by hand. The target is:

- `src/contracts/` — zod schemas and `z.infer` types that depend on no business or storage module.
  `webProtocol.ts` cannot simply move here: it imports `usageSettlement`, which reaches `node:fs`,
  and budget code imports wire schemas back. The first move is a *leaf* set (schemas whose import
  graph is already pure), then one real consumer follows; a contract edge back into storage or
  business code is forbidden and gated.
- `src/shared/` — pure values both sides need. No `node:*`, no store, no assembly.
- Two boundary checks in the import gate: (a) any `web/src → src/**` value import must land in
  `shared/` and its transitive graph must be free of `node:*` and of the forbidden modules; (b) no
  module under `contracts/` may import `adapters`/`application`/`composition`. The gate resolves the
  browser graph with the web tsconfig, not only the root `src` graph.
- `controlTypes.ts` is deleted once its last consumer moves; the drift check fails on an added
  optional field, a widened union or a renamed field.

### 5.2 ccloop

Three concerns, already partly separated; the design makes the separation enforceable:

- **control** (protocol methods, leases, generations): the public surface Orca speaks to.
- **runtime** (agent adapters, phase execution, evidence capture): provider-specific, never read by
  Orca directly.
- **persistence** (run directory layout, event log, snapshots, high-water marks): versioned, with
  readers shipped before writers.

Telemetry (transcripts, debug lines, rollout diagnostics) is explicitly not authority and never
reconstructs state. The durability points are named by "can this be rebuilt?": events, owner
records and saved-result evidence get a barrier; loop-state and transcripts do not.

### 5.3 ccmem

- **hook path**: synchronous retrieval only; it may read and must answer within the harness budget.
  It never becomes a write authority.
- **daemon**: the routine SQLite writer, consuming a durable intake in bounded batches, with queue
  age, refusals and retry reasons visible.
- **CLI**: direct writers exist today and must be inventoried before "single writer" is claimed;
  their acknowledgement semantics (committed vs accepted) are part of the contract.
- **export**: the public boundary; versioned, column-stable, already consumed by Orca.

### 5.4 SyncSkill

- **source resolution** (local, git, managed), **manifest** (identity, hashing), **transport**
  (batched control, rsync for payloads), **receiver** (staged atomic publication with per-stage
  evidence). Capability negotiation and immutable snapshot identity are the public contract.

## 6. State and storage model

**Orca.** `groups.body` stays a single JSON document — splitting it into 39 columns would trade one
parse for a join and was explicitly rejected — but the write path converges to one function per
semantic family that records the projection change in the same transaction (already landed as #645;
raw writers now exist only in `groupWrites.ts` and migrations). Derived state is a rebuildable
projection, never an authority:

- Membership classification, terminal facets and counts are derived from the archive mark and body;
  an opt-in accelerated reader may exist only with an exact-equality oracle against V1, a resumable
  backfill, a dirty/unready fallback, and a rollback artifact that restores the old GC disposition.
- Materialisation is allowed only for a measured hotspot, only for the smallest validated fact, with
  complete invalidation, a watermark, and a live-read fallback. No full-summary cache. Clock-derived
  facts (`needsYou`, slot wait, confirm reasons) stay live or are invalidated by a named deadline.
- History is a scoped protocol: a cursor binds scope, terminal kind, epoch and history-visible
  revision; unrelated live writes never starve or mix a page; legacy cursor bytes stay legacy.

**Persistence.** Orca moves to WAL + NORMAL with an equal-durability WAL + FULL control and a
DELETE + FULL fallback that is shipped and exercised, not implied.

NORMAL can lose the last committed transactions on power failure. Reconciliation against Git,
ccloop and flow cannot recover a decision that exists only in Orca's database (an approval, a budget
or spend-cap change, a schedule change, a group admission, a command receipt). Therefore the store
names two classes and tests them separately:

- **Acknowledged-durable writes** — anything whose acknowledgement the caller acts on, and anything
  that immediately precedes an external effect: command receipts, approvals and confirmations,
  budget/spend-cap/orchestration changes, admission and scheduling intent. These commit behind a
  named durable barrier before acknowledgement (`synchronous=FULL` on that transaction or an
  equivalent fsync'd record) and are in the power-loss matrix. A lost acknowledged write must be
  detectable: on open, claimed-but-absent receipts and admission records are isolated, the affected
  scope is marked unready, and its work is paused for a person/re-read rather than dispatched from
  stale approval or budget.
- **Derived writes** — projections, membership index facts, counters, activity. These keep NORMAL
  and may be lost; they rebuild from the authority or are simply re-read.

The rollback artifact is the exact build the operator last deployed (identified by
`dist/build-info.json`), plus a pre-change backup; a source checkout is not a rollback. Restore is
reconciliation under the same identities, and unknown effects are refused rather than replayed.

**ccloop.** Generation-fenced append to an event log plus a replayable snapshot; cursor reads seek
the requested range instead of decoding the full history; torn tail, committed corruption and
high-water binding (allowance H−1 distinct from saved-result H) are named failure classes with
tests. Readers ship first, old directories stay readable, and a mixed pin may not interpret an
unsupported format as absent proof. A new format is written only by a writer that has proven it is
the fenced owner of that run: an old worker that claimed before the fence is drained, never allowed
to write the new format, and revocation is proven to survive a crash between the revocation commit
and its acknowledgement.

**ccmem.** One daemon writer; intake with stable producer identity, same-transaction receipt,
deduplication by identity and bytes (same ID, different bytes refuses), bounded dequeue, backpressure
and a drain before rollback. Retrieval and context output stay synchronous and byte-stable.

The daemon-absent contract is part of the design, not an afterthought: "accepted" (durably queued)
and "committed" (visible to the next round) are distinct acknowledgements. With no daemon, a write
may be accepted into the durable queue and says so; it may not be reported as committed, may not fall
back to unfenced direct SQL, and a queue that cannot be written gives a named diagnostic rather than
silently dropping the write. Before rollback, the queue is drained or a compatible consumer takes it
over. A stale lock row without its epoch key still does not authorise a takeover.

**Artifacts and locks.** Content-addressed for new bytes while legacy identities stay valid; GC only
after checked references, verified file identity, reader pin and no-follow ownership; retired lock
records get bounded retention and an inventory, never an unbounded rename graveyard.

## 7. Execution lifecycle (#649)

The production path stays: `webDispatch` commits run + envelope + claim outbox + lineage in one
transaction; `executionDriver` owns uncertain launch, never-claimed, collected, settled; a FlowWork
child is an ordinary child group charged once; flow rewind, typed non-run steps and scheduler
landing order/lock are distinct policies and stay distinct.

Convergence is by moving *live callers* onto shared primitives, one at a time, with existing bytes
and wire identity in the first extraction. The ordinary work claim is not the whole lifecycle; the
claim/evidence/settlement owner per path is inventoried first:

| Path | Claim / identity | Evidence | Settlement |
|---|---|---|---|
| Ordinary work task | `runs` + envelope + work-claim outbox | ccloop collect under the same run/generation | `executionDriver` settle |
| Single-call (estimate/clarify/split) | its own claim row and pool reservation | caller response + usage record | single-call settlement, pool return |
| Flow child | ordinary child group, charged once by its own work claim | ordinary collect | ordinary settle; the parent books nothing |
| Flow non-run steps (typed steps, rewind) | flow step execution | step output / vault | kernel, no run lifecycle |
| Legacy `after-accept` recovery | existing run identity, existing stop proof | existing saved-result evidence | legacy recovery path, retained |
| Legacy scheduler round | never produced in production (no caller) | — | — |

Rules that follow: a flow child never claims a second slot and never books its own usage twice; a
non-run step never enters the run lifecycle; the legacy round's repo lock, topological barriers and
deterministic landing order are a distinct policy and are not interchangeable with flow rewind. The
production driver's reconciliation path starts `ccloop run` directly and reads `loop-state.json` to
decide collect/spawn; that file is an execution-authority input for that path and keeps its recovery
guarantees until the path itself is re-based on verifiable evidence — the blanket "loop-state has no
barrier" rule applies to its role as a transcript, not as this input.

Steps of the convergence:

1. Freeze the current visit order and dedup (landed as a test).
2. Prove recovery through a real panel boot for legacy `after-accept` and Web `B-after-accept`
   separately: missing proof, valid proof plus incomplete archive, unknown/partial usage, held
   grants, restart/retry without a second start or settlement.
3. Extract the smallest reusable transaction operation from a live caller; adopt it in another
   caller only where the invariants are identical.
4. Retire `scheduler/run.ts` + `ControlService.run/runProfiled` and their adapters only when the
   inventory shows no production caller, preview and recovery paths are mapped, and their tests have
   a surviving replacement at the right boundary (or the behaviour itself is retired — see §15.8).
   The scheduler *modules* still used (plan reading, Git helpers, landing order) move under the
   application layer rather than being deleted wholesale.

## 8. Read path and transport (#646–#648, #650)

The read-path work is five separately qualified pieces, in this order; the last one is the only
default switch:

1. **Open-membership acceleration** (opt-in): the derived side table/trigger scheme (or the V1 mark
   scan when unready) that decides open vs archived membership. Replacement-only: unready or dirty
   reads fall back to the V1 scan, never to an empty projection.
2. **Batched open read**: one request loads the requested membership and IDs, bulk-loads their owned
   work/runs/canonical owners by stable ID, and shares strict parse per request. Ordering and V1
   refusal precedence are preserved.
3. **Exact terminal facets and damage diagnostics**: counts and the unreadable list must match V1
   readable rows, including terminal groups whose mark is valid but whose plan/proposal/runs are not
   (V1 reads plan/proposal for repo and readability; a valid mark or raw repo ID is not a readable
   card). These are a separate workload with their own parity test.
4. **Scoped history cursor**: binds scope, terminal kind, epoch and history-visible revision;
   BINARY keyset; explicit continuation on an empty page; a page walk completes under a write storm;
   legacy cursor bytes stay legacy.
5. **Web default switch**: only after 1–4 pass HTTP, socket and browser parity (including Board
   Graph, deep links, menus, receipt/revision recovery), a real browser run on isolated state, and a
   write-storm walk. The switch changes **Web's** read source to the open-only route; `/summary` and
   `/groups` keep their V1 responses for existing clients — V1 is the compatibility oracle and is
   not retired by this default.

CLI compact reads are a transport boundary, not an optimisation claim: same computation, smaller
projection, byte parity with V1 when fields are not requested. Measure cold process, warm process,
request bytes, SQL and projection work separately. #650 (indexing a derived fact) happens only after
query plans and exact predicate parity justify it; the narrow flow-role column is the first
candidate because it removes a full-table `json_extract`.

## 9. Testing and deletion governance (#660)

Three layers with distinct work:

| Layer | What it defends | Shape |
|---|---|---|
| pure rules | invariants and decisions | value in, value out; no I/O; fast |
| state/transaction/crash | storage, fencing, recovery, concurrency | real SQLite/file sandbox; fault injection |
| entry coverage | auth, wire bytes, CLI output, real panel boot | one minimal real entry per contract |

Deletion rules:

1. **Retired behaviour** (the product no longer does it): the implementation and its tests leave
   together; the ledger records `removed_with_implementation: true`, the caller inventory that
   proves no live entry point reaches it, and the recovery/rollback matrix of the build. There is no
   survivor mutation for code nobody calls.
2. **Still-supported behaviour**: a test may be removed only when its production mutation is proven
   caught by a surviving test at the same boundary, with the proof being a mutation that turned the
   removed test red and turns the survivor red. A single shared mutant does not prove two tests
   defend different failure faces; when they do defend the same one, the survivor must name that
   failure.
3. Keep replay and negative cases when they defend different failure modes. Storage/crash,
   auth/transport and corruption criteria are the last categories eligible.
4. Fragmented files are merged when the isolation boundary is identical; a merged file must report
   the same total duration or less, and skips/flakes are recorded, not just pass counts.
5. The deletion ledger (Appendix D) is machine-checked: every removal carries the right evidence
   kind for its rule above. The routine gate validates the record; it does not re-run mutations
   (those run once, in a clone, and the log is cited).

Budgets: deterministic counters (SQL reads, prepared statements, serialized bytes, process starts,
fanout) belong in the routine gate; wall-clock budgets belong to dedicated bench runs with frozen
fixtures, recorded OS/Node/commit/load. A flake is judged by the registered rules
(`docs/handoff/known-load-flakes.md`), never by a single green re-run being called a fix.

## 10. Performance programme

Boundaries, each accepted separately (no average multiplier across four programs). For every row the
figure is one of: **history** (a recorded past lead, not current), **current** (re-measured at the
slice's baseline with command and commit), or **target** (a goal to test, not a claim).

| Boundary | History | Current (measure before the slice) | Target mechanism | Target |
|---|---|---|---|---|
| Orca default summary | 1,178 ms / 960 KB, 202 groups, 200 archived (2026-12-04, issue #644) | open-only route already exists; archived share ≈95% of groups, bytes unmeasured on it | open membership + batched read | test 10 ms warm scoped read; archived bytes not in the default request |
| Orca history page | open read candidate p50 204→8.85 ms, SQL 9,102→100 on 3 open/500 archived (pre-fix keys, not re-measured) | measure | scoped keyset + continuation | page cost ∝ page |
| Orca CLI | `status` 1.5–2.1 s, `group list` 1.3–1.5 s (2026-12-04) | `status` now tries compact `/work-health` first | compact projection over one socket round trip | cold/warm measured separately |
| Orca store writes | DELETE+FULL 0.40 ms vs WAL+NORMAL 0.01 ms | the gap is a different durability level | WAL+NORMAL with WAL+FULL as the equal-durability control | not an accepted speedup until the same-durability arm is compared; NORMAL's durability cost is reported separately |
| ccloop collect | cursor 9990 on 10,000 rows: NDJSON 0.31 / SQLite 1.08 / JSON 11.4 ms | measure on the event-log prototype | event-range seek | cursor cost ∝ range, not history |
| ccloop run writes | whole-file rewrite ×20 call sites (~0.29 ms each) | measure | generation append + snapshot | barrier count by rebuildability |
| ccmem intake | hook competes for the write lock (Stop silent loss observed) | measure | daemon single writer, bounded batch | no hook write loss |
| SyncSkill push | 9 ssh + 2N per skill, duplicate hashing (warm push) | measure | batched control, per-operation hash reuse, set membership | spawn and exchange counts |

Rules: equal frozen inputs on both arms; same durability and dispositions; report p50/p95 with
population, command, runtime, commit, load; never compare bytes with latency or a warm core with a
cold package start. An arm that changes durability is not a speedup. 100× is expected only where the
hot path is history-proportional today; it is not promised for startup, provider calls, full exports
or small fixtures.

## 11. Expansion model

- **New provider/agent**: a port with a declared capability record. The scheduler reads capabilities,
  never the provider's name. ccloop already owns the capability vocabulary; Orca consumes it.
- **New flow kind**: registered kind with prompt, tool rules and outcome fold; no branch in the
  kernel.
- **New repository**: multi-dir project with per-repo keys; the same authority map applies.
- **New deployment unit**: must not require the other three to release in lockstep.
- Local mechanisms (SQLite, filesystem, per-process locks) are preferred over distributed ones; a
  broker or shared database requires a measured need that the local mechanism cannot meet.

## 12. Release, rollback, deployment

Every slice ships as: producer/adapter first, opt-in use, measured parity, then default. A default
switch requires the slice's named prerequisites plus:

- HTTP/socket/browser parity where the surface is Web;
- a real browser run against isolated state;
- a walk under an active write storm where the surface is history;
- old-reader/new-writer and new-reader/old-writer modes actually supported;
- crash/restart, consistency/backup restoration, and opt-out or forward repair;
- a rollback artifact built from the exact previous release and exercised on the deployment platform.

Deployment platform of record: Darwin (Node 22.23.4 and 24.x) plus Linux on an isolated VM whose
repository copy lives on the VM's own disk (`/Users` shared mount is not a durability testbed). The
OrbStack Ubuntu arm64 machine on this host is the first Linux target; the repo is copied in, Node 22
installed, and the matrix run there. Docker endpoints being down does not block this.

Rollout is staged: telemetry and dry-run first, then isolated opt-in, then general default, with a
documented non-destructive recovery route and a named reason whenever human action is required.

**Joint rollback of two switches.** Two independently qualified switches are not a reversible
combination just because each reverses alone. The concrete pair this matters for is #646 (derived
membership schema) and #653 (WAL). Before both are available together, the release must demonstrate
one joint exit order on the actual packaged build: take the service lock exclusively; convert the
journal mode while keeping accepted commits; remove the derived schema; then start the old GC and
the old opener. The membership-exit command currently refuses a WAL store, and the old opener only
proves it can return to DELETE after other connections close, so "each works alone" does not compose.
If the previous package cannot read the combined state, ship a transitional package first; a source
build does not stand in for it. Until this is demonstrated, the two remain mutually exclusive on any
one deployment.

## 13. Independent review dispositions

Carried from the four-repository design, unchanged in substance:

1. **Membership/GC**: use a real rollback build and an artifact reclaimable before the derived tables
   existed; the old scanner searches text and BLOBs; three arms (no schema, schema present, schema
   removed under the service lock) with parity or an explicit removal step before old GC runs.
2. **WAL intent loss**: lose receipts and lose intents in separate fixtures; `webDispatch` may mint a
   new identity after a lost intent; when identity is unknown, refuse another start.
3. **ccloop revocation**: the diagnostics log is not replay authority; cursor usage comes from
   `control/usage.json`; exercise a paused old writer that already read permission through the real
   Orca revocation path.
4. **ccmem shared content history**: `context_snapshots` shares hash and hit count across sessions;
   per-session FIFO alone does not preserve first-seen time; qualify two sessions, out-of-order
   delivery and retries.
5. **SyncSkill partial publication**: a verified content hash does not prove manifest or links; test
   disconnect after directory promotion, after manifest publication, during link application. Local
   expected state and receiver-committed state are different records: a resume receipt binds host,
   target, publication generation and stage, a later publication by someone else is not overwritten
   by a stale resume, and a deletion preflight is never crossed by a resume.

Added by this design:

6. **Legacy engine retirement**: the absence-of-callers claim must be re-verified at the moment of
   removal (a grep is not a proof; check preview, recovery, MCP and CLI entry points), and the
   scheduler modules still in use move rather than vanish.
7. **Browser contract generation**: a type-only generation that drifts is worse than the hand-written
   mirror. The drift check must fail on an added optional field, a widened union and a renamed field;
   it must not require Zod runtime in the browser. Contract modules may not import back into storage
   or business code, and the gate checks the browser graph transitively.
8. **Test deletion**: a green suite after deletion proves nothing by itself; the mutation record (or,
   for a retired behaviour, the caller inventory) is the evidence.
9. **Local acknowledged writes**: WAL+NORMAL reconciliation cannot recover a decision that exists
   only in Orca's database; the durable-write class and the "isolate and pause" recovery are the
   guard (Section 6).
10. **Old-writer fencing**: a new storage format is written only by a proven fenced owner; an old
    worker that claimed before the fence is drained, and a crash between revocation and its
    acknowledgement is a named case.

## 14. Slice order and dependencies

This maps the issue ledger (#644–#664) onto the order. Each row is a release unit with its own gate;
independent lanes (persistence qualifiers, SyncSkill, ccmem intake) may progress without blocking the
read lane, but no lane's default switch skips its prerequisites.

| # | Slice | Depends on | First gate | Retires |
|---|---|---|---|---|
| 0 | #645 single group-body writer + projection in-transaction | — | landed; raw writers only in `groupWrites.ts`/migrations | 40+ ad-hoc writers |
| 1 | #646a open-membership accelerator (opt-in, replacement-only) | #645 | V1 parity, GC rollback, dirty fallback | archived work from the accelerated route |
| 1b | #646b batched open read | #646a | ordering + refusal precedence parity | per-request re-derivation |
| 1c | #646c exact terminal facets + damage diagnostics | #646b | readable-row and unreadable parity with V1 | shorthand facets that miss invalid plans/runs |
| 1d | #646d scoped history cursor | #646c | write-storm walk, empty-page continuation | global-sequence history cursor for default |
| 1e | #646e Web default switch | 1a–1d + #653 joint rollback (if both land) | HTTP/socket/browser parity, real browser, rules above | archived groups from the Web default request |
| 2 | #647 narrow materialisation, only measured facts | #645, #646 | query plan + predicate parity | repeated per-request derivation |
| 3 | #648 compact CLI over one round trip | #646 | byte parity, cold/warm measurement | full-summary CLI reads |
| 4 | #649 lifecycle convergence; retire legacy round | visit-order frozen; recovery proof | entry coverage per caller (table in §7); parity on frozen input | `scheduler/run.ts` round caller, adapters |
| 5 | #650 flow-role column + index | #649 or independent | plan shows index use; 13 call sites move | `json_extract` full scan |
| 6 | #651 contracts/shared split + generated browser types | boundary rule | drift check red on three mutations; bundle unchanged | `controlTypes.ts` mirror, 7 value imports |
| 7 | #652 dependency gate grows into layer rules | — | baseline only shrinks; reviewed diff | new cyclic and layer-violating edges |
| 8 | #653 WAL+NORMAL + rollback artifact | deployed artifact | old/new opener, backup restore, reconcile | DELETE+FULL default |
| 9 | #654/#655 ccloop event log + snapshot + barriers | readers first | mixed pin, torn tail, high-water | whole-file rewrite, zero-barrier evidence |
| 10 | #656 ccmem intake slice 1 | lock/epoch fence | same-transaction receipt, drain | hook write contention |
| 11 | #657/#658 artifact dedupe + lock retention | checked refs | GC dry-run parity | duplicate bytes, rename graveyard |
| 12 | #659 SyncSkill batching + hash reuse | receiver publication proof | spawns and exchanges measured | duplicate probes/hashes |
| 13 | #660 test programme + deletion ledger | continuous | mutation proof per removal | provably redundant tests |
| 14 | #661/#662 ccmem skipped status + backup rotation | #661 shares the `tasks` retention batch with #507; neither depends on #656 | health counts and rotation, on their own criteria | unbounded backups, false failures |
| 15 | #663/#664 envelope on unknown command; orphan inventory | — | CLI parse + listing verbs | silent zero-byte output, orphan groups |

Sequencing rules: #645 before any cache or materialisation; #646 and #647 in the same batch of
evidence though separately releasable; #649 before #650 if #650 would otherwise encode the second
engine's shape; #654 before #655; #659 independent.

## 15. Answers to the builder's open questions

An independent builder review asked eight questions; the controller decides them here so no slice
plan has to guess.

1. **#653 — which acknowledged local writes must survive a power loss?** Any write whose
   acknowledgement the caller acts on for an irreversible or expensive next step: command receipts
   for external effects, approvals/confirmations, budget and spend-cap changes, schedule changes and
   work admission. Those commit with a durable barrier (a `synchronous=FULL` transaction or an
   equivalent named barrier) and are acknowledged only after it. Ordinary derived/projection writes
   keep NORMAL and may be lost; after a lost commit the affected scope is marked unready and its
   work is paused for re-read, never dispatched from stale approval or budget. The slice's test
   matrix separates "acknowledged durable write" from "NORMAL write that may be lost".
2. **#653 — which deployment versions are the rollback targets?** For every slice the rollback
   artifact is the exact build the operator last deployed, identified by `dist/build-info.json`'s
   commit: an archived built bundle plus a pre-change database snapshot, and for ccloop the exact
   pin build. Source checkouts do not count. A slice whose rollback target cannot be expressed as
   that bundle does not switch a default.
3. **#646 — is the default change the Web read source or `/summary` itself?** The Web default read
   source. `/summary` and `/groups` keep V1 responses for existing clients; Web moves to the
   open-only route. (Appendix B now says this.)
4. **#654/#655 — what does the first event-log default cover?** Only Orca-managed loop runs. Single
   calls and standalone runs keep the legacy format until they are qualified separately; a mixed
   directory is legal and both readers must serve it.
5. **#659 — what visibility does atomic publication guarantee?** Readers resolve skills through the
   manifest, and the manifest is published last; a half-published directory or link set is therefore
   invisible. Stages resume from per-stage receipts. Receivers without the capability keep the old
   per-item path; batched publication is only offered after capability negotiation.
6. **#656 — is this initiative done at intake, or when the daemon is the only writer?** Done at the
   first slice: durable history intake with a same-transaction receipt, shared-hash ordering and a
   drain/revert path. "Single writer" is not claimed until PromptSubmit, Stop, CLI writers and
   maintenance-side reads are inventoried and moved; those are named follow-up slices, not part of
   this acceptance.
7. **#657 — does a producer's `artifactId` stay?** Yes. The public reference stays the producer's
   id; content addressing is internal storage with an id→content alias, so old readers by id keep
   working. Bytes are reclaimed only when every reference resolves to the same content and no live
   pin exists.
8. **#649/#660 — how is a test for a retired behaviour removed?** When the behaviour itself leaves
   the product, its tests leave with the implementation, and the deletion ledger records
   `removed_with_implementation: true` with the caller inventory. The mutation-plus-survivor rule
   applies only to tests whose behaviour remains supported.

## 16. What is left to the builder

- Exact module-by-module move list for the layer extraction (the extraction targets are named, the
  order inside each is not).
- The shape of the deletion ledger file and its gate command, beyond the required fields.
- The concrete frozen fixtures for each bench boundary.
- Whether the shared pure boundary lives at `src/shared/` and `src/contracts/` or a workspace
  package; both satisfy the boundary rule.
- The Linux VM provisioning details beyond "copy the repo onto the VM disk".

Everything else in this document is a decision, not an option.

## Appendix A — measurements at the baseline

All figures measured 2026-12-05 at `f1bb8bd5` unless noted; commands are the ones run in the session.

```
Orca   runtime 617 files / 114,777 lines (src), web/src 29,749 lines
       tests 1,446 files / 262,848 lines (tests 223,033 + web/tests 39,815),
              10,070 direct it/test registrations + 385 .each templates
       control module 285 files / 60,099 lines
       largest files: webProtocol 3,518 · webService 2,992 · executionDriver 2,918 ·
                      controlViews 2,848 · App.tsx 2,080 · controlTypes 1,747
       import cycles: 11 components / 253 files / largest 197 / 1,183 cyclic edges (gate RC 0)
       browser imports server modules for values: 7 files
       schema 27; 60 tables, 14 indexes in migrations.ts (640 lines)
ccloop runtime 27,442 lines; tests 64,564; control 6,765 · runtime 5,569 · controller 5,191 · persistence 2,030
ccmem  runtime 30,784 lines; tests 47,900; daemon 5,825 · lib 18,208
SyncSkill runtime 18,272 lines; tests 32,918; core 4,571 · config 2,163
Test size distribution (root + web): ≥800 lines 6 · 400–799 76 · 150–399 396 · <150 968
Legacy engines: scheduler/run.ts 1,209 lines, runPreparedRound has no production caller
               (only src/control/service.ts); flow/kernel.ts 1,319 lines; control→flow 139 imports,
               flow→control 52
```

Test counts use `rg -c '^\s*(it|test)\('`; the earlier 10,072 figure included `it(` occurrences in
comments and strings. Both are recorded here so the discrepancy is not re-litigated.

Prior operator-recorded baselines (2026-12-04, issue #644 body): `/summary` 1,178 ms / 960 KB for 202
groups, of which **200 groups (≈95% of groups)** are archived — the byte share was 94.8% by
`group list --json` serialisation, not measured on the open-only route; `/overview` 43–71 ms;
`orca status` 1.5–2.1 s; panel RSS 430 MB; SQLite DELETE+FULL 0.40 ms vs WAL+NORMAL 0.01 ms (a
different durability level — not an accepted speedup); artifacts 40.7 MB duplicated of 128.4 MB;
ccmem cosine retrieval p50 3 ms at 1,570 rows.

## Appendix B — conflict rulings

The issue ledger's #644 body (2026-12-04), `2026-12-04-architecture-consolidation-design.md`,
`2026-12-05-architecture-consolidation-next-design.md` and
`2026-12-05-four-repository-production-architecture-design.md` disagree in places. Published
documents are not edited (Rule 13); the governing reading is recorded here.

| Topic | Ledger #644 | Later reviewed design | Governing reading |
|---|---|---|---|
| #647 | Materialise all 39 summary fields into `group_summary` | Materialise the smallest validated facts only; no 39-field summary | **Later design.** A 39-field materialisation duplicates every invalidation dependency; it is replaced by narrow facts plus live fallbacks. |
| #649 | Extract an orchestration port pure interface first | No port without a live caller; migrate callers one at a time | **Later design.** Ports are consequences of moving callers, not prerequisites. |
| #646 default | Archived groups out of `/summary` by default | Same intent, with the full parity/rollback gate before the default | **The default Web read path**, not the `/summary` contract. `/summary` and `/groups` keep their V1 response for existing HTTP/socket clients (they are the oracle); Web switches to the open-only route, which is what removes the ~95% payload. Changing `/summary`'s own default would break every existing client for no additional benefit. |
| Web history | Not specified | Scoped cursor, explicit continuation, write-storm walk | **Later design** adds the requirement; the ledger's "archived out of default" stays. |
| Tests | "delete 15–20%" | Mutation-equivalent deletions only, with a ledger | **Two evidence kinds**: retired behaviour deletes with its implementation and a caller inventory; supported behaviour needs the mutation/survivor proof (Section 9). Percentages are leads, not quotas. |
| "#652 in CI" | Add a cycle gate | Gate is on cyclic edges and forbidden layer edges | **Later design**, plus the browser boundary rule added here. |
| WAL durability | Drops the last transaction | Reconciliation against Git/ccloop/flow | **Both, plus the durable-write class**: acknowledged local decisions and pre-external-effect records need a durable barrier before acknowledgement (Section 6); reconciliation is not a substitute for them. |
| ccmem single writer | Single writer + queue | First slice only `recordWriteHistory` | **First slice only**; the daemon-absent contract (accepted ≠ committed, no unfenced fallback) is part of that slice; the full single-writer claim is a later slice. |

## Appendix C — module inventory (Orca)

| Module | Lines | Role now | Target layer |
|---|---:|---|---|
| `control` | 60,099 | storage, commands, scheduling, execution, settlement, recovery, transport assembly | split: domain rules, application use cases, store adapter |
| `flow` | 9,336 | flow kernel, kinds, vault, feedback | application + domain; kernel imports control by value today |
| `panel` | 13,166 | server, routes, assembly, views | composition + read adapter |
| `scheduler` | 4,997 | plan reading, Git landing, legacy round | application + adapters; round caller retired |
| `commands` | 9,002 | CLI verbs and formatting | transport/CLI |
| `corrections`, `ledger`, `metrics`, `memory`, `checkpoint`, `chain`, `gate`, `level`, `service`, `agents`, `agentTranscript`, `skills`, `entry` | 11,700 combined | mostly adapters and small domains | as-is or minor moves |
| `web/src` | 29,749 | React client | transport; server imports removed except types/shared |

This appendix exists so the builder does not re-derive the map; it is not a move plan.

## Appendix D — deletion ledger (format sketch)

One JSON object per retired item, checked by a script in the routine gate:

```json
{
  "slice": "649",
  "removed": ["src/scheduler/run.ts:runPreparedRound", "src/control/service.ts:ControlService.run"],
  "rule": "retired-behaviour",
  "callers": ["..."],
  "caller_inventory": {"command": "grep ...", "log": "...", "commit": "..."},
  "survivor": [],
  "mutation": null
}
```

For `rule: "still-supported"` the record instead carries `survivor`, `mutation`
(`{file, change, removed_test_red, survivor_red}`) and `evidence` (`{command, log, commit}`).
A removal without the matching evidence for its rule fails the gate. The exact schema and command are
left to the builder (Section 16).