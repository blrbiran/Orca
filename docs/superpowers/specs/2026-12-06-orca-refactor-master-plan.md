# Orca refactor master plan: production base first, then subtraction

Issue #644 · 2026-12-06 · Orca session `48bf06d4` continuation (controller) · baseline `10e3abf5`
(`test(control): use reachable landing and missing-data fixtures (#644 #649)`), local `main` after the first
retirement batch was fast-forwarded.

The operator's direction for this round: total optimum over local convenience, least technical debt, minimal human
intervention; **route A, base first, then subtraction**; production form is **single-machine, single-user,
self-hosted**. Preserve every supported behaviour while removing provably redundant code and tests; pursue
order-of-magnitude wins where work is history-proportional; a system that can be industrialised and deployed, not one
that merely works. All existing criteria may be rewritten where needed; paid real runs and local merges are allowed.

This document is the governing map for the next phase. It extends, and does not rewrite, the published
`2026-12-05-four-repository-master-design.md` (authority map, slice ladder, release gates),
its `2026-12-05-master-qualification-corrections.md`, and `2026-12-06-evidence-led-retirement-design.md` (deletion
doctrine). Where they are silent it decides; where it would change one of their decisions it appends a ruling below
(§9) instead of editing them (Rule 13).

## 1. Why the base comes first

The measured state (Appendix A, re-measured this session):

- Four independently deployed programs with no CI anywhere, no versioned release artifact, no upgrade/rollback tool,
  no health/metrics, and — for Orca — no writer of `dist/build-info.json` at all.
- The legacy round engine cannot be deleted for exactly one reason: **no immutable previous-deployment package exists
  to roll back to**. Every slice that removes code hits the same wall.
- The hot read path is quadratic: one 50-task group view cost **3,070 SQL executions / 514 ms** before this session's
  first slice (now 211 / 30 ms).
- Orca's import gate still shows **11 cycles / 253 files / 1,183 cyclic edges** — unchanged since the 2026-12-05
  baseline, i.e. the layered target has not started.

A "production system" here means: a person can install one build, upgrade it, roll it back, see whether it is healthy,
and recover its data — with evidence. None of that exists today, and every subtraction depends on it. So the base is a
prerequisite, not a parallel track.

## 2. Goals, non-goals, anti-goals

**Goals**

1. Every supported observable behaviour survives (commands, flows, history, permissions, receipts, recovery, human
   approval points).
2. A versioned, reproducible build artifact per program, with `build-info.json` (commit, build time, content hash),
   an upgrade path, and an exercised rollback to the immediately previous artifact. Orca first; the same shape then
   applies to ccloop/ccmem/SyncSkill.
3. A health surface a person (and an agent) can read: version, build identity, store schema, queue/backlog depth,
   last error, latency percentiles, peak RSS. Read-only, cheap, local.
4. A repeatable backup/restore drill for the Orca control store and the ccmem database, run against the packaged
   artifact, not a source checkout.
5. One CI-equivalent gate per program that runs on every change: typecheck, build, import/layer boundaries, the
   changed-part tests, and a small deterministic performance-guard set. "CI-equivalent" because the org uses no hosted
   CI; the gate must be one command with a machine-readable verdict.
6. Common-path work proportional to what is returned or changed, never to retained history. Verified by deterministic
   counters (SQL executions, JSON parses, bytes, process starts) in the routine gate, plus named bench runs for wall
   time.
7. Code and tests shrink where deletion is provable, recorded in the deletion ledger (existing `check:deletions`).
8. Each slice independently deployable, reversible, and its rollback artifact exercised on the target platform.

**Non-goals**

- No language migration. No shared database/broker/service mesh. No second kernel beside the old one.
- No deletion quota. "Halve the code" and "100×" are directions, measured per slice, never promised as an average.
- No ANN/vector-store change in ccmem. No multi-tenant or SaaS work: production form is single-machine single-user.

**Anti-goals**

- A release pipeline that only produces a tarball no one restores from.
- A health endpoint that reads the whole store to answer.
- Declaring a speedup from a different durability level, a warm core, or a source build.
- Deleting a compatibility path before its reader/writer matrix is proven (existing rule; unchanged).
- Optimising a path that is not on the measured hot list, at the cost of clarity.

## 3. Phase 0 — the production base (this round's first lane)

Each item is one release unit with its own criteria. Ordered so each unlocks the next.

### P0.1 Build identity and versioning

- Every Orca build writes `dist/build-info.json` = `{commit, dirty, builtAt, treeSha256, node, orcaVersion}`. ccloop
  already does this; Orca does not.
- `orca version --json` reports the package version plus the build identity; `orca status` compares the running
  service's build identity with the dist on disk (extends the existing `distFingerprint`, which today only hashes
  path/size/mtime and cannot name the commit).
- Versioning: `package.json` version is bumped by a release script; a tag points at a commit whose built
  `build-info.json` is archived. The version is not hand-edited in N places (the package is the single source; the web
  bundle and CLI read it).

### P0.2 The release artifact and its rollback

- `orca release build` produces an immutable artifact: the built `dist/`, the built `web/dist/`, `package.json`, the
  ccloop pin's `build-info.json`, and a manifest with hashes. Stored under a release directory keyed by commit + build
  time.
- `orca release install <artifact>` / `orca release rollback` switch the running service to a named artifact: take the
  service lock, stop the panel, repoint the service entry, start it, verify health and build identity. Rollback is the
  same operation against the previous artifact.
- The rollback artifact for a slice is the **exact artifact last deployed**, identified by build identity — this
  finally satisfies the existing rule the old-round deletion has been waiting on (§12 of the master design:
  "a source checkout is not a rollback").
- Criteria: install a built artifact, upgrade to a second, roll back to the first, each proving the running build
  identity and a restored read; a database schema migration between them is exercised forward and refused backward by
  name.

### P0.3 Health, metrics and observability

- A machine-readable health payload (behind the existing socket, one request): process uptime, build identity,
  store schema version, event-loop lag p50/p95, RSS (current + peak), control-store size and free pages, queue depths
  (scheduler wakes, outbox, pending usage), last N errors by class. Read-only and bounded — no full-store scan.
- `orca status` and `orca doctor` consume it; the panel's own status line shows the same facts.
- A tiny rolling metrics file (append-only, bounded) for the panel process: request latency percentiles per route
  class, SQL executions per request class, RSS samples. Enough to detect a regression without a metrics server.
- Criteria: the health request's own SQL execution count is bounded (e.g. ≤ 20) and does not grow with history; a slow
  event loop is visible; the metrics file rolls over at a fixed size.

### P0.4 Backup and restore

- `orca store backup` = a consistent snapshot (`VACUUM INTO` under the service lock or a read transaction) written to a
  named, timestamped file with an integrity check; `orca store restore <file>` refuses to overwrite a store with newer
  committed work without an explicit flag, and reconciles against Git/ccloop for acknowledged external effects.
- A restore drill criterion runs against the packaged artifact: write, snapshot, damage the live store, restore, prove
  the acknowledged rows are back and the derived rows rebuilt.
- ccmem gets the same shape (`.backup` already exists ad hoc; promote it to a command with the same guarantees).

### P0.5 The one-command gate

- `npm run gate` (and the equivalents in the other three repos) = typecheck, build, import/layer check, changed-part
  tests, deletion-ledger check, deterministic performance guards, and a final `build-info.json` write. One command, one
  machine-readable verdict, non-zero exit on any failure, nothing filtered.
- The performance guards are deterministic counters (SQL executions and JSON parses for the named read workloads, from
  the existing `controlReadCounters` fixture), not wall-clock thresholds, so they are stable under load. Wall-clock
  benches stay outside the routine gate.
- Criteria: the gate fails when a guard regresses (proven by a mutation that re-introduces a quadratic read), and
  passes on a clean tree.

## 4. Phase 1 — read path (existing #646–#648 ladder, now gated)

This session already landed the first piece: a request-scoped memo (§5.1). The remaining ladder is the published one,
unchanged in substance:

1. Open-membership accelerator (opt-in, replacement-only) — #646a.
2. Batched open read — #646b.
3. Exact terminal facets and damage diagnostics — #646c.
4. Scoped history cursor — #646d.
5. Web default switch (Web only; `/summary` and `/groups` keep V1) — #646e.
6. Compact CLI over one round trip — #648.
7. Bounded, measured materialisation only for a proven hotspot — #647/#650.

Each is now expected to carry its deterministic counter guard in the Phase 0 gate.

## 5. Phase 2 — one execution lifecycle (#649)

The production path (`webDispatch` → `executionDriver` → flow children) stays. Convergence moves live callers onto
shared primitives one at a time. The legacy round (`scheduler/run.ts`, `ControlService.run/runProfiled`,
`makeControlledExecution`) is retired **once P0.2 exists**, with the already-frozen caller inventory and a rollback to
the previous artifact exercised first. The six SIGKILL interleavings, D3 and late acceptance move to the new boot path
before deletion.

### 5.1 Landed this session (read scope)

A synchronous Orca read now derives one group's authority, plan, proposal and canonical records **once per request**
instead of once per task (`src/control/readScope.ts`). Measured on one 50-task group: 3,070 → 211 SQL executions,
514 → 30 ms; the scaling probe shows linear growth (5/10/25/50 tasks → 7/9/17/30 ms). A write inside a scoped read
drops the scope first, so no memo can hide a mutation. Criteria in `tests/control/readScope.test.ts`; a mutation that
disables memo reuse turns three of them red.

The same scope also memoizes the raw and decoded group body per request, so the summary read's per-group pass reads
each `groups` row once instead of twice. `readScope` is a dependency-free leaf (it names the store structurally), so it
adds no edge to the import graph — an earlier version imported the `ControlStore` type and the import gate caught the
`readScope -> store -> readScope` cycle; that is why the check exists.

### 5.2 Base slices landed this session (P0.1–P0.5)

- **P0.1 build identity** — `npm run build` writes `dist/build-info.json` (`{schema, commit, dirty, version,
  treeSha256, files, builtAt, node}`); `orca version` and the `service-code` status check name it; a dist without one
  keeps exactly its old bytes. `scripts/write-build-info.mjs`.
- **P0.2 release artifact and rollback** — `orca release build|list|current|verify|use`. An artifact is the built
  backend, the built panel, the package and a file-hash manifest, copied to `<panel>/releases/<commit>-<builtAt>/`;
  `use` points the deploy slot at a verified artifact and keeps the displaced one as `previous`, so a rollback is
  `use previous` plus a panel restart. This is the "exact build last deployed" the legacy-round deletion has been waiting
  on. `src/service/release.ts`. Outstanding: `use` does not yet rewrite the service entry, so a restart still runs the
  checkout's `dist`; wiring that is the next step and it needs a real deployed artifact to qualify.
- **P0.3 bounded health** — `/api/control/health` returns process facts (pid, uptime, RSS, heap, event-loop lag),
  build identity, store PRAGMAs and fixed-size queue counters. Measured 6 SQL at 2 archived groups and 6 at 40:
  history-independent. Readable via `orca control get health`. `src/panel/panelHealth.ts`, `src/panel/loopLag.ts`.
- **P0.4 store backup and restore** — `orca store backup|restore|list`. A snapshot is `VACUUM INTO` (a bare copy loses
  WAL-committed pages, per the WAL drill), integrity-checked, with a manifest of the bytes' hash and the store's own
  markers. Restore refuses while a panel holds the store, refuses to lose newer committed work without `--force`, and
  moves the replaced store aside. `src/control/storeSnapshot.ts`.
- **P0.5 one-command gate** — `npm run gate` = import boundary check + deletion ledger + changed-part tests +
  `scripts/check-read-budgets.mts`. The budget guard measures SQL executions and JSON parses for a group detail read, a
  summary read and the health read, and fails when a read grows with task count or archived history rather than with
  what it returns. Measured: detail 106 → 241 SQL for 4x tasks (linear), health 6 → 6 for 2 → 40 archived groups.

## 6. Phase 3 — storage and the other three programs

Unchanged from the published design, re-ordered behind the base:

- Orca store: WAL+NORMAL with WAL+FULL as the equal-durability control and DELETE+FULL as fallback; the durable-write
  class and "isolate and pause" recovery. P0.4's backup/restore is its prerequisite drill.
- ccloop: compatible readers first, event log + snapshot, cursor seeks the range; then prove refusal semantics and old
  writer revocation. Needs its own P0.1/P0.2 (it already has `build-info.json`).
- ccmem: durable intake, single daemon writer, accepted ≠ committed, drain/revert; needs the same build identity and a
  backup command (P0.4).
- SyncSkill: bounded real-CLI probe, batched control, per-operation hash reuse; no receiver/deployed change.

## 7. Phase 4 — test architecture and deletion

Target the three layers from the published design (pure rules / state-transaction-crash / entry coverage), plus the
fixed overheads this session measured: 326 test files call `mkdtemp`, 973 of 1,454 are under 150 lines, and
`relocateUserData` snapshots `~/.orca` in every file's setup and teardown. Deletions stay evidence-led (deletion
ledger): retired behaviour leaves with its implementation and a caller inventory; supported behaviour needs a
mutation-plus-survivor proof. No file-count or percentage target.

## 8. Success criteria (each an executable check)

- **Base**: install → upgrade → roll back the packaged artifact, each proving build identity and a served read;
  backup → damage → restore proving acknowledged rows return; the health request's SQL count bounded and
  history-independent; `npm run gate` green on a clean tree and red on a re-introduced quadratic read.
- **Read path**: the named read workloads' SQL executions and JSON parses are bounded and history-independent; a
  write-storm walk completes a history page.
- **Execution**: legacy round retired only after its recovery matrix passes on the new boot and rollback is exercised.
- **Performance**: each claim carries command, commit, runtime, load, and p50/p95; 100× is claimed only where the
  measured hot path is history-proportional today.

## 9. Rulings added by this document

1. **Production form** is single-machine, single-user, self-hosted. Multi-tenant, SaaS and cross-machine consistency
   are out of scope and must not shape the architecture.
2. **Base first.** The release artifact + rollback (P0.2) is the blocker for every code-removal slice, including the
   legacy round. A slice that needs a rollback artifact waits for P0.2 rather than shipping on a source checkout.
3. **Deterministic guards in the gate.** Routine CI counts SQL executions, JSON parses, bytes and process starts for
   the named workloads; wall-clock budgets live in dedicated bench runs. This turns the published "deterministic
   counters belong in the routine gate" from prose into the default gate.
4. **Request-scoped read memo** is the accepted mechanism for repeated authority derivation inside one synchronous
   read (existing #647 "materialise the smallest validated fact" is about persisted facts; this is in-memory and
   per-request, and does not duplicate invalidation dependencies). It is a deletion-free optimisation: no cached state
   survives a request.

## 10. What is left to the builder

- The exact artifact directory layout and the service-entry switch mechanics per OS manager (launchd/systemd/detached).
- The concrete health payload schema and which fields are stable API versus diagnostic.
- The list of named bench workloads for each program and their frozen fixtures.
- The metrics file rotation bounds and sampling cadence.

## Appendix A — measurements at this baseline

Re-measured this session at `10e3abf5` unless noted. Commands named per row.

```
Orca runtime 109,130 lines src + 29,749 web/src; tests 176,908 (root) + 39,815 (web) = 1,454 files
  control 59,783 lines; largest: webProtocol 3,518 · webService 2,992 · executionDriver 2,918 · controlViews 2,848
  import gate: 11 cycles / 253 files / largest 197 / 1,183 cyclic edges (baseline, unchanged since 12-05)
  tracked lines by bucket: runtime 139,466 · tests 218,294 · fixtures 6,946 · tools 7,591
  no CI in any of the four repos; no Orca writer of dist/build-info.json; tags v0.1.0/v0.1.1 only
ccloop runtime 25,489 / tests 59,319; ccmem 29,899 / 47,605; SyncSkill 17,477 / 32,909

Group detail read, one group (buildControlPollFixture + installControlReadCounters):
  before: 50 tasks -> 3,070 SQL, 514 ms; scaling 5/10/25/50 -> 18/35/173/515 ms (quadratic)
  after:  50 tasks ->   211 SQL,  30 ms; scaling 5/10/25/50 -> 7/9/17/30 ms (linear)
  summary read, 8 live + 16 archived groups (20 tasks): 907 -> 659 SQL

Poll benchmark at 10e3abf5 (tests/bench/controlPollPerformance.ts, warmup 5 / samples 15, load ~6):
  full-reset p50 1,295 ms · one-group-detail 551 ms · all-live-detail 36,619 ms · mixed-pump 9,220 ms
  empty-incremental 0.13 ms · archived-only-pump 5.2 ms · replenish 88.6 ms
  (complete JSON: /private/tmp/orca-baseline-20261206c/out/result.json)
```

Test counts use the repository's own runner output, not a hand count.
## Measured correction (2026-12-08, session `fe168f21`) — the `all-live-detail` row is a bench, not a path

The line above reads `all-live-detail 36,619 ms` and has been quoted twice as if it were a production cost. It is the
benchmark workload that calls `readControlGroup` for **every live group in one tick**
(`tests/bench/controlPollPerformance.ts`, the `all-live-detail` workload). The Web client reads detail for the selected
group only (`web/src/App.tsx`'s `fetchControlGroup` call sites all take one `groupId`), so no production caller fans out
that way. The one-group figure in the same run is 551 ms at that fixture's 50 tasks/group, and the routine gate's
`check-read-budgets` measures 15 tasks → 102 SQL / 60 → 237 (linear).

Consequence: the row stays in the file as a bench result, but it is **not** a target. If a batch caller ever appears,
the answer is one batched query (`#646b`), not a fact-set refactor. See the four-repository master design's §9.4 B'.
