# ccmem Owned Lock Release Implementation Plan

> **For agentic workers:** Use superpowers:test-driven-development in an isolated ccmem checkout. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A stale admin stop and a displaced daemon cannot delete or consume under a successor’s lock.

**Architecture:** Use one read of the singleton and its epoch to identify the acquisition. A single conditional writer releases only that acquisition. Keep admission and production hook writes outside this patch.

**Tech Stack:** Node, SQLite, node:test, ccmem’s isolated test runner.

**Spec:** Orca `docs/superpowers/specs/2026-12-04-ccmem-durable-intake-design.md`, Correction — ownership before intake. Orca session `4d9a89f2`, 2026-12-05.

## Global Constraints

No schema migration. No production daemon, credential, plist or database operations. Keep status JSON, heartbeat reporting, launchd and wrapper job semantics. Use `TMPDIR=/tmp env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY -u CCMEM_CLAUDE_P_COMMAND sh scripts/run-tests.sh …` with temporary HOME and data root created by that runner. Existing criterion updates need a neighboring `Ruling:` citing this session’s permission and the retained intent. Before integration, consider ccmem’s automatic code-change restart when its process points at the shared checkout.

## Review Focus

- A foreign or reused PID matching a fresh row must never recover its credential by PID equality. Legitimate re-entry must present the original acquisition.
- The stop target and conditional release must be the same observation. Matching only the PID, or reading the epoch after the signal, does not prove this.
- A legacy NULL epoch is distinct from a missing row. An orphan epoch is deliberately left alone if the conditional release finds no row. It grants no consumption, and the next real acquisition replaces it.
- Heartbeats are mutable; the credential is fixed. Freshness in the consumer is strict `< 60_000` ms. The test must cover a live matching row and one whose identity changes while the epoch KV remains.
- Process identity and DB identity are separate. Reuse the checked unmanaged stop path. A confirmed absent process enters conditional cleanup without a second signal. Probe errors other than ESRCH remain refusals. SQL fencing cannot provide an OS process handle across the final check-to-signal window.

### Task 1: Bind lock writes and consumption to one acquisition

**Files:** ccmem `scripts/daemon/{lock,owned-write,main}.mjs`, `tests/integration/{daemon-ownership-epoch,daemon-sigterm-window}.test.mjs`.

**Interfaces:** `readDaemonLock(db)` gets `{holder_pid, hostname, acquired_at, heartbeat_at, alive, epoch}` in one SQL read, or undefined. `acquireDaemonLock(db, credential?)` preserves result flags and `epoch` and returns a `credential` containing the immutable identity. The daemon passes `credential` to `refreshHeartbeat` and `releaseDaemonLock`. `consumeOwnedWrite(db, { root, credential }, work)` verifies it before the synchronous callback and preserves `{epoch, result}`. `releaseObservedDaemonLock(db, credential)` returns `released`, `absent`, or `changed` in one immediate transaction for Task 2; epoch may be null for a legacy observed row only.

- [ ] Add focused tests for a same-PID fresh acquisition without credentials being refused and explicit matching re-entry; a non-matching credential must not re-enter. Cover legacy or missing row, unchanged epoch with wrong lock identity, expired lease and current lease with SQL effect and rollback. Reuse the existing tests proving single-transaction acquisition and conditional SQL renewal/release. Capture RED at the behavior boundary before production edits.
- [ ] Implement the joined lock read, strict stale threshold, guarded renew and release, and early SIGTERM guard. Keep the existing acquisition starter in place. Use the existing transaction helper for consumer and release so check, effect and epoch deletion share the transaction with their relevant writes. A failed release by the daemon reports lost ownership. Unknown SQL failure propagates. No new writable table.
- [ ] Run the existing ownership and SIGTERM window suites plus new cases. Observe stale owner, missing lock and pre-acquisition early cleanup regressions in a local clone. Require named criterion failures and prove clone restoration.

### Task 2: Reconcile unmanaged stop without stopping a successor

**Files:** ccmem `scripts/lib/admin/daemon.mjs`, `tests/integration/admin-daemon-command.test.mjs` (or a separate adjacent file if fixture isolation needs it).

**Interfaces:** `stopDaemon` uses `readDaemonLock` with `loadDaemonStatus` from the same lock row, without leaking the credential into the status object. A known absent current PID or `ESRCH` from the signal calls `releaseObservedDaemonLock`; `released` and `absent` return `stopped`, `changed` returns `refused` and names the ownership change. A first read without a row returns `not_running`. `restart` respects the existing stop refusal branch before replacement/start.

- [ ] In private data-root and fake launchAgent directories, use real SQLite connections. At the signal boundary for A, acquire B from the second connection, then return ESRCH. Assert stop refuses and B’s row and epoch survive byte-for-byte. Verify restart stops at phase `stop`. Add a confirmed-absent, legacy-no-epoch control that removes the matching observed row, and a positive same-owner epoch cleanup control. Hold signal probes under the test harness; no real signals to unknown PIDs. Run RED first.
- [ ] Use a dedicated unmanaged probe which distinguishes ESRCH from unavailable identity. Preserve the existing foreign-host and wrong-process refusals. Condition deletion on the originally observed lock, never on a second observation's identity. Preserve the previous wait behavior after a successful signal and leave launchd and wrapper paths as job operations.
- [ ] Re-run node:test targeting the ownership, admin, lifecycle, status and SIGTERM fixtures, and the bare isolated `npm test`. Apply clone mutations which omit the lock-row condition, check only the stale PID, or leave the epoch behind, and require named witness failures. Check new daemon binaries through the existing isolated detached/SIGTERM fixtures and fake launchd as a separate command-path check. Record installed-old-binary and live launchd coverage as still unqualified.
- [ ] Independent code review before integration. Only afterward consider a separate design and plan for durable `recordWriteHistory` admission. This patch does not qualify intake, mixed-version writer takeover or actual launchd publication.
