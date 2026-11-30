# Control Store Inventory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This document authorizes no implementation or commit by itself.

**Goal:** Give a person a useful, explicitly read-only inventory of the running panel's control database without opening another control-store connection or reclaiming data.

**Architecture:** A dedicated `orca store-inventory` command asks a production Unix control socket route to inventory the panel's existing eligible DELETE-mode connection. A startup eligibility token, admission and journal checks precede a bounded, synchronous deferred read transaction; SQLite-derived measurements use one snapshot and filesystem stats are separately timed. Delivery is blocked on a validated cross-process trace and fail-closed platform support.

**Tech Stack:** TypeScript, Node.js `node:sqlite` (project floor Node 22.13.1), Express, Vitest, Unix control socket, platform filesystem/VFS tracing.

**Spec:** `docs/superpowers/specs/2026-11-29-control-store-retention-design.md`, especially Correction and Reviews 1–3; later sections supersede earlier conflicting wording.

**Attribution:** Claude, worktree `agent-a553bae1e5c5537b6`, 2026-11-30; based on `53db955a9dd1f6da6830a8ee584b1b5cdfb10574` plus its uncommitted #560 spec corrections in this worktree. The spec and this plan travel together to review; neither is committed here.

## Global Constraints

- Do not implement row deletion, reclaimable estimates, backup, migration, checkpoint, vacuum, journal recovery, or changes to `status --disk`.
- All test stores and socket paths use isolated temporary directories, never a real `~/.orca` or production socket; mutation/fault injection runs only in `git clone --local` copies per Rule 15.
- Trace actual client and panel processes, transient filesystem operations and SQLite VFS writes. If a platform/backend cannot prove coverage, the feature is unavailable there; do not turn a skipped test or unchanged final bytes into a passing trace.
- Existing control connection only; startup must confirm actual DELETE mode and successful initialization/recovery and capture database device/inode and service ownership. Unsupported/WAL/uncertain state fails closed before the request makes any call on that control-store handle.
- Refuse if `lstat(control.sqlite-journal)` returns anything except `ENOENT`; token invalidation follows write, commit, rollback, journal cleanup or I/O uncertainty. External writers bypassing Orca's service lock are excluded.
- Use `BEGIN DEFERRED`; mark transaction owned only after success, then set busy timeout 250 ms and restore its old value on all owned exits. The 250 ms is not a wall-clock deadline; the five-second fixture target is not a hard deadline.
- A first read fixes the SQLite snapshot. Before any table count or dbstat scan, reject databases exceeding 65,536 pages; dbstat has a separate 16,384-row limit, with at most one extra row read to detect overflow.
- Read counts of `commands`, `outbox`, `checkpoints`, `requirement_drafts`, `execution_snapshots`, `activity`, `acceptance_suite_baselines`, and `acceptance_failure_baselines`; separate SQLite metrics, dbstat table/index attribution and timestamped logical file/sidecar sizes.
- The socket client header is attribution, not authentication. Refuse MCP and dispatched-run requests at CLI and socket; no Web route. Socket authentication can read the separate accounts database before eligibility checks.
- Preserve all historical published spec text. No commit or push is part of this planning request; implementation commits require subsequent user authorization.
- Run verification without filtering its output. Each new branch must be mutation-checked red in a local clone; `npm test` is the patch-set gate, not `test:full` or `verify`.

## Review Focus

1. Existing socket authentication may touch accounts SQLite: Task 3 asserts accounts reads are allowed while the control handle remains untouched until journal eligibility succeeds.
2. A failed panel write may leave a hot journal after startup: Task 2 injects rollback/finalization failures and requires token invalidation before the next inventory.
3. A SQLite read can create and remove sidecars too quickly for before/after checks: Task 1 injects transient writes in both processes and requires the tracer to catch each.
4. A DELETE-mode writer cannot commit between the snapshot's first and second reads: Task 4 tests BUSY before reader release, successful retry afterwards, and a mixed-pair mutation.
5. A small-page database can exceed the independent dbstat row budget: Task 4 verifies the 16,385th row stops traversal and returns unavailable without partial byte totals.

## File Map

- Create `tests/helpers/controlInventoryTrace.ts` and `tests/panel/controlInventoryTrace.test.ts`: trace backend capability, event attribution and positive/negative trace controls; any OS-specific companion lives under `tests/helpers/` and is invoked explicitly.
- Modify `src/control/store.ts` and `src/control/admissionGate.ts` only where necessary to expose a clean-connection eligibility lifecycle and transaction ownership to the inventory. Preserve existing write semantics.
- Create `src/control/storeInventory.ts` and `tests/control/storeInventory.test.ts`: eligibility, transaction, limits, report and failures.
- Modify `src/panel/controlSocket.ts` and, where the existing dependency wiring requires it, `src/panel/controlAssembly.ts` / `src/panel/server.ts`: production socket-only route and gate dependencies.
- Modify `src/commands/domains/meta.ts`; create `src/commands/local/storeInventory.ts` and `tests/commands/storeInventory.test.ts`: command registration, socket client, human/JSON output and MCP/dispatched refusals.
- Create `tests/panel/controlInventorySocket.test.ts`: actual bound Unix socket, Web/MCP isolation, authorization, lifecycle and end-to-end trace fixtures.
- Use existing `tests/control/store.test.ts`, `tests/control/admissionGate.test.ts`, `tests/panel/controlSocket.test.ts` and `tests/panel/controlSocketGate.test.ts` for patterns; extend only when their existing harness is the proper owner.

### Task 1: Prove a usable trace before feature work

**Files:** Create `tests/helpers/controlInventoryTrace.ts`, `tests/panel/controlInventoryTrace.test.ts`; optional platform-specific helper under `tests/helpers/`.

**Interfaces:** Produce `traceInventoryProcesses(input: { clientPid: number; panelPid: number; watchedPaths: readonly string[]; run: () => Promise<void> }): Promise<TraceResult>`; `TraceResult` distinguishes `{ supported: true; events: TraceEvent[] }` from `{ supported: false; reason: string }`. Each event identifies process, canonical path and operation (`create`, write-capable open, `write`, `truncate`, `rename`, `unlink`, or VFS write). An operation with unresolved attribution is not a clean trace.

- [ ] Write tests `sees transient client writes`, `sees transient panel writes`, `sees control VFS writes`, and `reports unsupported when either process or VFS coverage is absent`. Each child creates/writes/unlinks a watched sidecar within its traced window; assert the event occurs even when before/after directory listings are equal. Separately exercise actual SQLite through an instrumented VFS or an OS tracing method demonstrated to capture its writes, and assert observed process/path/operation. Use a no-write pair as the negative control.
- [ ] Run `npx vitest run tests/panel/controlInventoryTrace.test.ts`; expect failure because the trace helper is absent. Capture complete output.
- [ ] Implement the backend and capability detection. Explicitly verify coverage of both child processes and all required operation kinds on the target OS/SQLite/VFS; failure or missing privileges returns `supported: false`. Never silently substitute polling or file hashes for event tracing. The production feature must remain disabled for an unsupported backend/platform until this gate is demonstrated there.
- [ ] Run `npx vitest run tests/panel/controlInventoryTrace.test.ts`; expect all positive and negative controls to pass. In a `git clone --local` copy, remove client event collection, panel event collection, VFS capture, and transient-create capture one at a time; run the same command after each mutation and observe a nonzero exit. Keep the disposable clone isolated; any later deletion requires the user's explicit approval under the applicable data-safety rules.
- [ ] Record supported OS, SQLite/VFS version, tracer and privilege requirements in the eventual test output. If no backend can prove the required coverage, stop implementation and report the blocked platform; do not ship a nominally read-only command there.

### Task 2: Track connection eligibility and uncertainty

**Files:** Modify `src/control/store.ts`; create `src/control/storeInventory.ts`, `tests/control/storeInventory.test.ts`; extend `tests/control/store.test.ts` as appropriate.

**Interfaces:** Produce `InventoryEligibility` with `eligible` / `unsupported` states and captured device/inode; expose `invalidateInventoryEligibility(reason: string): void` and `checkInventoryEligibility(): { ok: true } | { ok: false; reason: string }` on the owned control store. Produce `checkInventoryFiles(stateDir: string, expected: { dev: number; ino: number }): { ok: true } | { ok: false; reason: string }` with `lstat` journal refusal.

- [ ] Write tests `captures actual DELETE only after clean startup`, `rejects WAL and absent token`, `rejects changed identity or lost owner`, `rejects any journal or non-ENOENT lstat`, and `invalidates after failed rollback/finalization`. Assert all refusal paths perform zero inventory calls on the control SQLite handle. Cover empty journal and dangling journal symlink. A valid token authentication may read accounts SQLite separately.
- [ ] Run `npx vitest run tests/control/storeInventory.test.ts tests/control/store.test.ts`; expect new tests to fail. Establish fixtures for real hot rollback journal in a subprocess, prove it is hot, and test that the existing read-only startup schema probe refuses it without binding the socket. Explicitly recover a separate fixture copy outside the monitored window before testing eligible startup. Test offline CLI zero-control-open behavior after the command exists in Task 3.
- [ ] Implement eligibility after successful startup, actual returned journal mode and recovery/migration completion; preserve the existing probe behavior. Connect every known write/commit/rollback and journal cleanup error to invalidation; if a failure's cleanliness is uncertain, invalidate. Do not revalidate from absence of a journal alone.
- [ ] Run the two test files again and expect pass; in local-clone mutations remove invalidation, ignore actual mode, or move a control SQLite call before `lstat`, and observe each named test fail. If an uninstrumentable SQLite/VFS error path prevents proving invalidation, mark this feature unsupported and stop.

### Task 3: Wire the actual socket and restricted command

**Files:** Modify `src/panel/controlSocket.ts`, `src/panel/controlAssembly.ts` / `src/panel/server.ts` where needed, `src/commands/domains/meta.ts`; create `src/commands/local/storeInventory.ts`, `tests/panel/controlInventorySocket.test.ts`, `tests/commands/storeInventory.test.ts`.

**Interfaces:** Produce `GET /api/control/store/inventory` on the production Unix socket only. Register `orca store-inventory [--json]`; use `requestOverSocket({ method: "GET", path: "store/inventory", ... })`. The handler delegates to Task 4's `readStoreInventory`; the CLI returns an explicit nonzero error for unavailable panel, unsupported state and refusals.

- [ ] Test using a real bound Unix socket with an injected deterministic inventory service: CLI returns the service result, absent/draining panel is refused without opening a database, malformed/stale person token retains existing refusal, and MCP (`mcp` and `mcp:<name>`) plus dispatched-run requests are refused both at CLI and socket. Check the Web app returns 404 and ordinary `status` remains unchanged. With Task 2's eligibility fixture, capture control-handle calls to prove journal/token checks precede them even when accounts authentication occurs. Wire the real Task 4 service once it exists; until then the injected service is test-only.
- [ ] Run `npx vitest run tests/panel/controlInventorySocket.test.ts tests/commands/storeInventory.test.ts`; expect failure because route and command do not exist.
- [ ] Register the route directly on the socket app, not the shared Web read routes; pass the panel's actual store and admission gate. Enter the gate before checking eligibility, hold it through transaction cleanup and release on all paths. Reject once draining starts; a previously admitted request delays drain completion. Treat client headers as attribution and socket mode as an existing local boundary, not as proof of identity.
- [ ] Run the two files; expect pass. In separate local-clone mutations register the Web route, omit either MCP/dispatched refusal, or omit admission; observe each test fail. Execute Task 1 tracing around the entire real CLI-to-panel request, with a supported backend, after Task 4 supplies the report.

### Task 4: Read one snapshot with explicit budgets

**Files:** Modify `src/control/storeInventory.ts`, `tests/control/storeInventory.test.ts`, `tests/panel/controlInventorySocket.test.ts`.

**Interfaces:** Produce `readStoreInventory(store: ControlStore): InventoryResult`, where success carries schema `orca-control-store-inventory-v1`, eight named counts, `pageSize`, `pageCount`, `freelistCount`, actual `autoVacuum`, dbstat `{ status: "available"; tables: ... } | { status: "unavailable"; reason: string }`, and separately timed logical-byte observations for the database and `-journal`, `-wal`, `-shm`; failures carry an explicit code and no partial counts for page-limit refusal. Report no reclaimable-byte field.

- [ ] Test `BEGIN` failure and pre-existing transaction leave the original transaction and timeout untouched; after successful `BEGIN DEFERRED`, assert timeout becomes 250 ms and restores after success, query error and budget refusal. Inject restore/rollback failure, assert explicit error, invalidated eligibility and released admission. Assert page limit is checked before `COUNT`/dbstat and no `COUNT` occurs for 65,537 pages.
- [ ] Test snapshot locking with two fixture connections and barriers: reader begins/reads A; writer updates A and B and commit returns `SQLITE_BUSY`; reader reads B (old pair), ends transaction; writer retries commit successfully and a later inventory sees the new pair. A mutation that ends the reader transaction after A must allow writer commit and expose the forbidden mixed pair.
- [ ] Test all eight counts against direct fixture SQL; 16,385 dbstat rows consumed at most produces explicit unavailable and no partial per-table totals. For supported dbstat, list and sum each table b-tree and associated index `pgsize`, state overflow coverage and report internal/unattributed pages separately. Check dbstat unavailable, file absent/stat failure, unknown schema and corrupt/busy input. Measure file logical bytes and timestamps separately from the SQL snapshot; distinguish `pageCount * pageSize`, `freelistCount * pageSize`, and actual returned filesystem space. Test NONE, FULL and INCREMENTAL reports without assuming any one mode in production.
- [ ] Run `npx vitest run tests/control/storeInventory.test.ts tests/panel/controlInventorySocket.test.ts`; expect failure for unimplemented inventory.
- [ ] Implement eligibility check, owned `BEGIN DEFERRED`, timeout lifecycle, single-snapshot reads and bounded streaming dbstat exactly in that order. The first SQL read fixes the snapshot; no async yield while owned. If a metric cannot be shown to share the snapshot on the supported backend, label it a separately timed observation or unavailable. File stats remain separate observations. Do not materialize dbstat before applying the row cap.
- [ ] Run both test files; expect pass. In a local clone mutate each branch independently: page check after `COUNT`, full dbstat materialization, timeout before BEGIN, ownership before successful BEGIN, failure to restore timeout, and ending reader transaction after A. Observe the corresponding tests fail. Run the supported cross-process trace with an ordinary no-write inventory and require zero request-attributable watched writes; inject a client and a panel transient write separately and require both mutations to fail the gate.

### Task 5: Patch-set verification and handoff

**Files:** All files above; no other repository or user-data paths.

**Interfaces:** No new interface; the task verifies the assembled command and reports platform support.

- [ ] Run `git diff --check`, then `npm test`, retaining complete output. Record the actual test files selected, skipped/deferred tests, typecheck and exit status exactly as printed. If any required trace platform lacks coverage, report it as unsupported and do not claim that platform passed.
- [ ] In isolated fixtures run the real CLI against a real socket for the eligible DELETE case, absent panel, WAL with and without sidecars, genuine hot journal, lock contention, corrupt database and oversized scan. Include a supported trace result for the eligible request and proof that refusal paths made no control SQLite calls.
- [ ] Present the exact diff and independent review request to the coordinator. Include trace backend coverage and privileges, untested platforms, limitations of cooperative locking, measured fixture runtime with command and commit, and any blocked work. Do not commit or deploy without later explicit authorization.

## Open Decisions / Blockers

- The OS-level tracer or instrumented VFS that can observe **both processes and SQLite writes** on each supported platform is not yet established. Task 1 decides by evidence; no proven tracer means no first-phase release on that platform.
- The engineering mechanism that reliably invalidates the token on every relevant SQLite cleanup failure is not established by the current store interface. Task 2 must prove it or fail closed; startup's `PRAGMA journal_mode=DELETE` is not sufficient.
- The 5-second target and scan budgets are design values, not measured performance. Report observed values only with their measurement command and commit; do not infer or promise completion time.
- The 250 ms busy-handler change and restoration on the shared connection must be verified on the project's Node/SQLite version, including failure paths. No interruption API or hard timeout is assumed.

## Task 1 feasibility — blocked on current host

2026-11-30 · Claude, worktree `agent-a553bae1e5c5537b6` · observed at commit `53db955a9dd1f6da6830a8ee584b1b5cdfb10574` with this plan and the #560 spec uncommitted. No production store, service or socket was accessed.

- `id -u && uname -srm` reported UID `501` and `Darwin 25.6.0 arm64`.
- `/usr/sbin/dtrace -n 'BEGIN { trace(1); exit(0); }'` exited 1: `DTrace requires additional privileges` (and reported system integrity protection is on).
- `/usr/bin/fs_usage -w -f filesystem 999999` exited 1: `'fs_usage' must be run as root...`.
- `node --version` reported `v22.23.4`. Inspecting `Object.keys(require("node:sqlite"))` and `Object.getOwnPropertyNames(require("node:sqlite").DatabaseSync.prototype)` exposed no VFS registration interface. This does not prove that a separately implemented native tracer or VFS is impossible; no such backend has been established here.

**Result: blocked.** The basic system tracer probes did not start, so no two-process transient-write or SQLite/VFS positive/negative control was run and Task 1 is not complete. Final-byte comparison or polling cannot establish the required coverage. The platform remains unsupported under this plan until a backend is demonstrated without unapproved extra privileges; Tasks 2–5 were not started.
