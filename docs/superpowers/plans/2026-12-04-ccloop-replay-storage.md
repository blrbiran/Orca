# ccloop Replay Storage Qualification Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Choose a storage candidate before enabling a writer or changing the pin.

**Architecture:** Compare the current file ledger against equivalent append-file and per-run SQLite sketches at a matched durability boundary. Run isolated readers and writer/fence probes; keep fixtures and benchmark mechanics out of shipping run writers.

**Tech Stack:** Node.js, filesystem and `node:sqlite` on macOS/Linux, ccloop test fixtures, Orca strict consumer.

**Spec:** `docs/superpowers/specs/2026-12-04-ccloop-replay-storage-design.md`, first two compatibility steps. Orca session `8f752ce6`, 2026-12-04.

## Global Constraints

No production run directory, model call, format selection, release, or repin. Old pin uses its exact build. Use the supported deployment PATH/Node and filesystem; missing platform coverage is not green. JSON without a sync proof is only a speed reference, not a durability comparison. Never compare a live DB/sidecar copy to a stable evidence export.

## Review Focus

- Missing or unsupported `node:sqlite` must not affect legacy CLI startup.
- Validate old-writer revocation after credential read and same-generation settlement by the rightful successor.
- Incomplete tail, missing staged evidence and seal mismatches must not become terminal.
- Allowance-park evidence `H-1` remains distinct from saved-result evidence through `H`.
- `afterSeq=0` returns retained full evidence; unknown usage is not zero and duplicate observations never allocate again.

### Task 1: Freeze inputs and establish the equal-durability comparison

- [ ] Create temporary repeatable data with 10,000 observations. Independently validate full list and suffix ten, cumulative totals, known zero, null, duplicate and conflict. Run baseline exact CLI `control collect` at cursors 0 and 9990 (correct payload field names from the observed pin). Persist original output, command, node/build/OS and timings; disclose ignored syncing in the current production reference.
- [ ] Build thin isolated candidate collectors for file append with synced commit watermark and SQLite WAL/FULL, preserving the same wire transcript consumed by Orca. Test range/cursor behavior from fresh processes before benchmarking (old pin rejects versioned fixture in every tested mutating path). Run identical count/byte/elapsed/CPU/RSS measurements at both cursors and with several append batches. Freeze observed workload and runtime budget before comparison.
- [ ] Run paired process barriers: acquire stale credential, complete takeover/revocation, resume old writer, confirm its writes have zero effect; kill new writer before and after commit, restart and re-append same observation. Compare exact bytes, state/usage cuts and stop proof from both kinds of continuation evidence. Test selected DB/no DB, wrong inode, linked paths, and lost blob/corrupt tail fail-closed.
- [ ] Report candidate viability and untested conditions. Follow with separate reviewed implementation plans for compatible consumers, fencing and producer enablement; do not ship a writer from this qualification plan.
