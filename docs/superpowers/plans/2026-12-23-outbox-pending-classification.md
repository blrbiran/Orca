# Outbox pending classification implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Health counts only pending QUEUE rows; record pruning ignores known RECORD rows with `delivered=0` while preserving conservative unknown-kind protection.

**Architecture:** Keep `outboxKinds.ts` as the only queue/record registry. Derive exact SQL predicates once in a focused leaf so health and record pruning agree. Do not backfill rows or add a schema fence.

**Tech Stack:** TypeScript, SQLite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-outbox-pending-classification-design.md` including its independent review disposition.

## Global Constraints

- Work on the isolated task branch; do not rewrite old history or change unrelated kinds.
- No schema marker increase or row rewrite.
- Unknown kinds remain excluded from the queue status and conservatively protect named records in prune.
- No claim of production latency from synthetic SQL.

## Review Focus

- A legacy RECORD row with `delivered=0` must not hide pending work or block a candidate.
- An unknown undelivered row must retain the old conservative reference block.
- Health schema keeps its three fields and existing queue independence.
- A stale pending snapshot must not override the replan inside the prune transaction.

### Task 1: One classification and complete regression coverage

**Files:**
- Modify: `src/control/outboxKinds.ts`, `src/control/recordPrune.ts:120-151`, `src/panel/panelHealth.ts:88-95`.
- Test: `tests/control/outboxKinds.test.ts`, `tests/control/recordPrune.test.ts`, `tests/panel/panelHealth.test.ts`.

**Interfaces:**
- Consumes: existing `OUTBOX_QUEUE_KINDS` and `OUTBOX_RECORD_KINDS`.
- Produces: same health response and prune plan types. Do not introduce a new wire field or database column.

- [ ] **Step 1: Add failing tests.** In `recordPrune.test.ts`, change the issue #560 fixture to use an existing undelivered QUEUE (for example `projection`) where it tests a real blocking reference; add a separate RECORD `estimate-claim` fixture that permits pruning and a separate unknown kind fixture with an ID or body naming an eligible run that blocks. Keep the existing intra-pass race fixture but use a QUEUE so its safety is retained. In `panelHealth.test.ts`, insert QUEUE, RECORD and unknown rows with delivered 0/1 and assert the health count includes only pending QUEUE.
- [ ] **Step 2: Run focused files with `TMPDIR=/tmp npm test -- --base <branch-base> -- tests/control/recordPrune.test.ts tests/panel/panelHealth.test.ts tests/control/outboxKinds.test.ts`** and capture the command, output, and nonzero exit. The new assertions should fail because RECORD still blocks and health still counts records.
- [ ] **Step 3: Implement one shared SQL predicate on `OUTBOX_QUEUE_KINDS` and one exclusion on `OUTBOX_RECORD_KINDS`.** Health filters `delivered=0` to the queue kinds; prune retains undelivered rows whose kind is not a known record (queue and unknown). Bind list values rather than interpolating kind names. Keep existing ID/body reference matching, skip reasons, and in-transaction replan. Update the comment that claims every outbox `delivered=0` row is read.
- [ ] **Step 4: Re-run the same focused files and build.** The tests must pass. Show a focused mutation or equivalent genuine regression proof for the changed classification: remove the RECORD exclusion or include RECORD in health and see an owning test fail. Do not edit the primary worktree for mutation if the project requires a clone.
- [ ] **Step 5: Run the repository-required Orca affected gate** and capture output to a log. If only load flakes occur, rerun only failed files and report them as reruns. Then run the project-independent review or the review skill if required by repository policy. Do not put a speculative performance index in this correctness patch; if the exact revised query merits one, write a separate measured follow-up first.
- [ ] **Step 6: Commit only product/test changes.** Plan/spec documents are separate commits if required by project policy. Record the commit topic and verification location, then fast-forward the task branch to `main` locally after the gate passes and clean up only the task's own branch/worktree.
