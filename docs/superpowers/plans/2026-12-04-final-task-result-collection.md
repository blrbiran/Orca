# Final Task Result Collection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retain genuine final results through a transient local read timeout and remove the fixed-sleep acceptance window before repinning #273.

**Architecture:** One bounded flush drain shares its timeout and retry per run, keeps ownership fencing and joins the global queue. A test-owned fake provider shim gives the paired criteria a deterministic live interval.

**Tech Stack:** TypeScript, Vitest, existing SQLite-backed Orca test harness and exact fake ccloop build.

**Spec:** `docs/superpowers/specs/2026-12-03-final-task-result-collection-design.md`, including Independent Review Resolution.

## Global Constraints

- Per-RPC timeout remains 1000 ms; total flush including queue wait remains 67000 ms; retry once only for `task-result-rpc-timeout` or `control-peer-timeout`.
- No wire/schema/business retry change or synthesis of result evidence; global concurrency stays two.
- Temp HOME/cache, synthetic provider only; no actual panel restart; fault injections in a disposable local clone. Existing behavior assertions remain, fixture timing rewrite is authorized this session.

## Review Focus

- New run identity on an old flush, drain/stop while retry waits, concurrent flush joins, dirty job replacing a timeout, and cleanup doing its final asynchronous recheck — respectively covered by first task tests.
- Handoff accepted by Orca but not yet delivered to ccloop — distinguish in paired criteria if touching that fixture.

### Task 1: Preserve optional evidence on a brief timeout

**Files:** Modify `src/control/taskResultCollector.ts`; test in `tests/control/taskResultCollector.test.ts`. Keep `cleanupCommittedRun`'s consumer contract `Promise<() => void>`.

- [ ] Add cases in the retention queue suite. After a normal capture, publish final verified manifest; inject a first timeout and let two callers flush concurrently; assert exactly one extra call, available final observation and bytes retained before `cleanupCommittedRun` removes the source. Check both timeout codes, persistent timeout does not refill retry, ordinary dirty recovery needs no extra job, and mismatched owners/corrupt data are not retried. Extend the deterministic timer coverage to the retry wait; add cleanup-window registration/active-job recheck case. Observe red before code or via isolated named mutants for new branches.
- [ ] Add explicit last-job result (retryable only from timeout types), an in-flight flush record keyed by run, and guard original authority at enqueue/start and deadline. Keep retry in the scheduler queue, drain dirty jobs first; preserve owner-safe diagnostics and no expiry extension. Return a synchronous final assertion that checks owner and no pending job, including initially absent registration.
- [ ] Run `TMPDIR=/tmp ./node_modules/.bin/vitest run tests/control/taskResultCollector.test.ts` with isolated HOME/cache and record code and intentional fault red(s). Commit task.

### Task 2: Make the exact pin observation deterministic

**Files:** `tests/control/taskResultPaired.test.ts` and a test-only shim under `tests/control/fixtures/` if necessary.

- [ ] Make a private gate for the fake verifier using the temporary agents table; preserve `--version`, phase dispatch and fake stdin/argv. Before assertions, prove the provider is held. Release after observing real in-progress capture, no terminal/candidate, and actual saved bytes; then preserve final passed and call-list assertions. Bound teardown. Only change handoff fixture if a durable `collecting` signal is available; not at the expense of that existing criterion.
- [ ] Verify old and new pins with `TMPDIR=/tmp ORCA_CCLOOP_BIN=<exact-build>/dist/cli.js ./node_modules/.bin/vitest run tests/control/taskResultPaired.test.ts` under isolated HOME/cache. Test premise mutation: releasing verify before observation must make the test fail at the gate or terminal expectation, not fake success. Commit task.

### Task 3: Gate, repin, and integrate

- [ ] Review Task 1 and Task 2; run `npm test -- --base <previous-main>` for the implementation, no full release gate.
- [ ] Node 22/npm 10: `node scripts/pin-ccloop.mjs <full-3c880e8>` and `./node_modules/.bin/vitest run tests/scripts/pinCcloop.test.ts`; commit the pin only.
- [ ] Run `npm test -- --base <previous-main> -- --maxWorkers=3` with exact new ccloop and fully isolated fixtures. Record files, skips and exit. A failed-file repeat is not a gate. FF-only when clean and permitted; no panel restart as verification.
