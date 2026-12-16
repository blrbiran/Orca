# Immutable Correction Source and Intent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify a single Git object and a durable send-before-acknowledgment boundary in an offline correction rehearsal.

**Architecture:** Keep all rehearsal paths under `tests/memory`; reuse the production renderer and Git reading primitives without changing either writer. Use private Git and independent producer/receiver SQLite files; drive a child producer using explicit barriers and a fresh process on restart.

**Tech Stack:** Vitest, Node 22+ `node:sqlite`, Git, injected synthetic receiver.

**Spec:** `docs/superpowers/specs/2026-12-16-correction-source-and-intent-design.md` including independent review disposition.

## Global Constraints

Session `125039`; synthetic only; no production write authority, migration, actual deployment, ccloop pin or wire changes. Do not start either production daemon. Isolate direct process invocations with temporary cwd, environment allowlist and known fixture executable. Separate fixture guarantees from real CLI guarantees. Only call a real ccmem CLI once the isolated route and applicable authorization are verified; otherwise label `fixture receiver`.

## Review Focus

- A moving ref or Git replace object must not mix versions (Task 1).
- A matching row with duplicate ID and only one valid closing row must not pass (Task 1).
- A sender crash is verified after an independent SQLite commit but before a matching receipt (Task 2).
- Different bytes encoding identical JSON, wrong destination and stale receipts must refuse (Task 2).
- Direct withdrawal without ever collecting upsert acknowledgment must retire only the target; no stale resend (Task 2).

### Task 1: Fixed Git evidence

**Files:** `tests/memory/correctionSourceIntent.test.ts`, `tests/memory/fixedCorrectionEvidence.ts`.

- [ ] Add a real temporary Git repository with A closing and deciding, then B changing the original and dropping the closing row. Demonstrate mixed A+B using the old exporter after a ref move, and add an oracle requiring OID A and A's actual rendered text after move, and open at B on a fresh observe. Add duplicates and missing/unreadable. Use a deterministic callback after resolve (set `GIT_NO_REPLACE_OBJECTS=1` throughout Git subprocesses or pass the equivalent Git option, and verify with a replacement commit).
- [ ] Run `npm test -- tests/memory/correctionSourceIntent.test.ts --maxWorkers=1`, see the intended behavior fail before implementation.
- [ ] Implement `observeCorrectionSource` in the test fixture to return `closed` with OID plus exact rendered evidence, or `open`/`unresolved`/`unreadable`/`ambiguous` without a payload. Read one tree and count candidate decision IDs before verifying row contents. Route all Git work through allowlisted environment.
- [ ] See focused green; remove use of fixed OID in an isolated clone, observe the target assertion fail, record restoration.

### Task 2: Separate pending and receipt

**Files:** `tests/memory/correctionSourceIntent.test.ts`, `tests/memory/fixtures/correctionIntentPeer.mjs`.

- [ ] In a first arm prove existing v1's no-record withdrawal skip. In two positive arms use a real child producer registered before invocation. A receiver must see committed pending before its own commit; block acknowledgment with a pipe/message barrier, read both databases from independent connections, kill only producer and await exit. In one arm retry identically in a new process (read actual bytes and unchanged receiver identity), in the other withdraw directly and prove old retries do not send. Include same semantic JSON with different bytes, different destination and old receipt negative and same-project unaffected-memory positive control.
- [ ] Run focused red. Implement private SQLite persisted `{id, sequence, destination, verb, sha256, bytes, state}` and current-operation/receipt compare. Capture exact receiver payload from the young process and process after restart. No producer transaction may span receiver call. Do not expose a concurrent-production protocol.
- [ ] Run focused green with `npm test -- tests/memory/correctionSourceIntent.test.ts tests/memory/correctionExport.test.ts tests/control/ledgerAtRef.test.ts --maxWorkers=2`; report skips including optional ccmem. Mutate send-before-commit, reconstructing bytes and stale send guard in independent clone witnesses. Record result of actual verified receiver separately from fixture receiver.
- [ ] Review candidate and use normal affected gate referenced to pre-patch commit; after local fast-forward repeat against actual main. Report any gap rather than claiming qualification from partial evidence.
