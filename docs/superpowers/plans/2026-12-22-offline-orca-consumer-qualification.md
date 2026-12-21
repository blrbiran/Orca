# Offline Orca Consumer Qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A synthetic ccmem replay exercises the exact Orca production memory-consumer behavior without touching a running panel.

**Architecture:** Orca factors a shared consumer boundary and builds one bounded offline worker from it. ccmem uses existing real read projections and passes verified wire bytes to an explicit worker artifact in a separate offline command.

**Tech Stack:** TypeScript, Node.js, SQLite, esbuild, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-offline-orca-consumer-qualification-design.md` (disposition of independent review of the ccmem existing consumer-faithful replay design).

## Global Constraints

2026-12-22, Orca feedback continuation. No production ccloop wire/pin, memory default or host changes. No private corpus, hook freeze, historical replay modification, build/judge/report extension or persistent run directory in this milestone. No actual provider or running panel. Explicit evaluator path, one worker and one request in flight. Results contain ordered IDs, status and byte/token counts only. Preserve ranked and default subprocess error and exact byte-limit semantics. Verify using isolated fixtures, verify branch mutations in `git clone --local`, no unrelated worktree changes or pushes. Record all gate names and outcomes.

## Review Focus

A valid empty ranked answer is not unavailable; the exact ranked export cap counts LF at transport, but not at the encoder; boot/close/protocol failures are not empty; a readonly probe can need TEMP before query-only; input plus legacy outputs stay unchanged.

### Task 1: Build the Orca consumer worker

**Files:** `src/memory/bundle.ts`, new `src/memory/evalWorker.ts` (or beside the memory bundle, keep pure export boundary in bundle), `scripts/build-orca-memory-evaluator.mjs`, `package.json` only if adding a non-gating script is worthwhile (do not need a new dependency; verify esbuild availability), `tests/memory/bundle.test.ts`, new `tests/memory/evalWorker.test.ts`.

**Interface:** An explicit `node scripts/build-orca-memory-evaluator.mjs <absolute-new-output.mjs>` creates a standalone local artifact from current source, no publication. Worker boot writes `{schema:"orca-memory-evaluator-v1",revision:string}`. Requests/answers are newlines with bounded UTF-8: `{id:number,ranked:boolean,goal?:string,export:{kind:"stdout",base64:string}|{kind:"unavailable"}}` -> `{id:number,state:"delivered"|"none"|"error",ids:number[],tokens:number,bytes:number,reason?:string}`. IDs increase and match. Reject malformed framing/duplicate ID with nonzero exit, no content in diagnostic. Distinguish transport shape from consumer error; bounded by derived base64 enclosing the existing at-most-64 MiB default stdout and 512 KiB ranked stdout. Consumer must receive raw wire bytes, not reserialize JSON. Ordinary consumer entry and subprocess args stay byte-compatible. Use strict validation of `goal` and project wire as production actually does; no new claimed validation unshared with production. If the git tree cannot safely give a revision, require an explicit fail-closed build or record the identity accurately, not report a clean commit for changed code.

- [ ] Add isolated worker parity tests first: delivered project row while a pinned global is dropped, ranked empty and unsupported/malformed, unranked empty reason, real producer/worker 512 KiB with LF failure. Use existing synthetic CLI/fixture patterns; do not run installed ccmem. Observe baseline failures, capture logs.
- [ ] Share production transport-to-outcome and ranked goal validation; preserve default error code formatting and existing allow/refuse behavior. Implement worker/build with streamed bounded frames and exact run identity; no dependency installation outside the worktree and no dynamic imports from the installed product. Add a nondefault-budget test for `too-large` only if missing at producer boundary; no default impossibility fixture.
- [ ] Run `TMPDIR=/tmp ORCA_CCLOOP_BIN=<verified pin>/dist/cli.js ./node_modules/.bin/vitest run tests/memory/bundle.test.ts tests/memory/evalWorker.test.ts --maxWorkers=2`, and typecheck. Exercise the relevant mutation(s) in a committed clone; show both diff byte counts zero after restoration. Prepare product diff for review and commit with attribution. Report commands, exit status, counts and any unproved bounds.

### Task 2: Run the new isolated ccmem lane

**Files (ccmem checkout):** `scripts/analysis/eval-corpus.mjs` only for an explicit entry if useful, new `scripts/analysis/eval-corpus/orca-consumer.mjs`, existing frozen input staging helper(s), `scripts/lib/cmd/export.mjs`, `scripts/cli.mjs`, integration tests and `AGENTS.md` writer table. The ccmem worktree owns its product diff and verification; no use of production CLI/state.

**Interface:** Consumes Task 1's `orca-memory-evaluator-v1` and takes an explicit fixture bundle root and absolute evaluator. New stdout-only result explicitly versioned `ccmem-orca-consumer-replay-v1`, bound to frozen case/snapshot digest, observation time, ccmem revision and evaluator artifact identity. Historical outputs untouched, old CLI remains independent. Safe existing snapshot schema/exact verified input opens only one staged read-only connection; cold trigram capability probe before query-only. No corpus build, judgement or new default.

- [ ] Red tests: exact ranked encoder/transport limit (including LF), valid cold FTS/failed probe/empty, two repeated-project cases one default export, supplied worker failing/extra/mismatched frame/nonzero exit; old output and inputs unchanged. Capture failure, using synthetic data and artifact only.
- [ ] Factor shared CLI ranked encoder and query decoding without altering legacy output; use snapshot/worker isolation with the explicit path, current ccmem read-only selectors, exact wire and streamed verification. Do not call `openDb` live. Validate process exit before releasing a complete result. Keep scratch isolated, content and child stderr out of errors, and failure explicit.
- [ ] Run new/adjacent integration tests once with the actual Orca worker built from the reviewed Task 1 as well as existing true CLI pairing, then each repository's affected/default gate as required. Record warnings/skips, mutations and compatibility limits. Review and commit the ccmem diff separately.
