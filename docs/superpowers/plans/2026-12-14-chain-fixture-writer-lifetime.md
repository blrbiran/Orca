# Chain Fixture Writer Lifetime Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Establish that the chain fixture cannot remove a path while an admitted handler or its subprocess can still write it.

**Architecture:** A fixture-owned admission barrier joins HTTP handling and transfers actual child handles. Private pre-spawn reservations and positive completion proofs cover distinct writer lifetimes; absent proof preserves roots.

**Tech Stack:** Node 22, Express, POSIX subprocesses, Git, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-chain-fixture-writer-lifetime-design.md` including independent review disposition. Session `0a258309`, base `chore(checkpoint): orca-dev-bf2df192, level 559295 of 1000000 (T1 330000, T2 450000, band 2)`.

## Global Constraints

No production change to detach or timeout semantics; use the exact S14 pin, fake agent and private roots; no new production service, no real Git provider, no external process signaling. Do not land any partial teardown that still permits unsafe removal. Scope the affected gate; preserve existing handoff and #679/#680 outcomes.

## Review Focus

C8 has two listeners, the stop route writes too, and a timed-out handler can still spawn. Failed spawn, lost parent and destroyed stderr are distinct outcomes. Preserve the file root and independently reachable fake/gate roots if the proof fails. Keep final Git commit and CLI argv as actual product witnesses.

### Task 1: Qualify the owned lifecycle before changing teardown

**Files:** `tests/panel/chainsApi.test.ts`, `tests/helpers/chainRepo.ts`, `tests/helpers/fakeClaude.ts`, `tests/setup/scopeTmpdir.ts`; if required a narrowly scoped optional observer in `src/panel/chains.ts` threaded through actual panel assembly; inspect `src/chain/gateCheck.ts`, `src/chain/run.ts`, `src/chain/record.ts` and `src/chain/launch/claudeCode.ts` before choosing the private writer instrumentation.

**Interfaces:** Admission observer provides `admit(): (() => void) | null` with exactly one release and `seal(): Promise<void>`; in the test adapter `observeChild(child: ChildProcess): void` captures actual settlement before any await. Owned writer scope supplies `reserve`/`complete` for qualified fixture paths and returns either drained or named unproved. Closing admission and removing roots are separate operations; all dependent cleanup consumes the drained result.

- [ ] Inventory and positively observe real child launches: wrapper/CLI, injected prefilter success/timeout, fake agent with Git and final record. Verify no fixture maintenance writer is untracked. Use red tests for reserve-before-spawn, admitted-late write, rejected future admission, and detached writer outliving its wrapper. Record the exit or store marker from each actual writer before enabling removal. If the probe cannot establish a portable closed scope, record the counterexample and stop the product/test integration; do not substitute PID polling.
- [ ] Implement the case scope and allocate its preservation before first writer. A stop request joins the same scope as start. Run callbacks LIFO and aggregate independent failures, skipping protected removals if any completion is unproved. Exercise file-level teardown in a real subprocess, assert preservation, then explicitly release only the fixture process and root the test owns. C4 retains the PID response assertion, not the authority to signal its process group.
- [ ] Run `node_modules/.bin/vitest run tests/panel/chainsApi.test.ts --maxWorkers=1 --reporter=dot` with Node 22 and exact S14. Clone mutations separately bypass admission, drain, descendant completion, and preservation; witness named failures with zero restored diffs. Run affected tests for the frozen candidate and actual merge. Close no criterion without its positive process/root witness.
