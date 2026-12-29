# Orphan Reclaim Reference Observation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Scan an unchanged reachable artifact once across compatible orphan planning rounds without changing observable reclaim behavior.

**Architecture:** Separate file observations from per-round holder and batch facts. The observer shares immutable key coverage and ordered matches; current round indexes interpret those facts. Preserve fresh final admission and measure before widening the execution change.

**Tech Stack:** Node.js, TypeScript, SQLite, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-29-orphan-reference-observation-design.md`

## Global Constraints

Keep existing plan token, reason order, manual/auto policy, mutation authority and failure handling. In-memory only. Avoid reading irrelevant contents; no cross-process persistent cache. Use isolated state and the exact ccloop pin. No real data destruction.

## Review Focus

A new key can already occur in unchanged bytes; coverage must include it before reuse. Same-size replacement with restored mtime must not hide a reference. A token naming both an artifact and group must have both interpretations. A second round can promote a previously retired artifact to a retained reader. Incomplete evidence and partial effect gates remain fail-closed.

### Task 1: One observation for both matches and across rounds

**Files:** `src/control/artifactReclaim.ts`, `src/control/orphanGc.ts`; if needed, extract the scan/identity code to `src/control/artifactContentScan.ts`. Tests: `tests/control/orphanReclaim.test.ts`, `tests/control/orphanAuto.test.ts`, `tests/commands/gcOrphans.test.ts`, focused observer test.

**Interfaces:** A planning-local `createOrphanContentObserver(stateDir)` supplies a round lookup over artifact ids, row hashes, and the union of current artifact/group keys. Round lookups expose `contentOf(id): ContentScan` returning matched keys in scanner order; the artifact walk and group holder walk interpret those same keys against their current indexes. Scope and compatible coverage are established once per round. Keep any optional coverage/measurement seam internal, not on the command wire.

- [ ] Add a multi-round preview witness in which a retained artifact keeps a group, its retained evidence then names another group, an independent group stays reclaimable, and output is stable. Observe the same successful artifact content read more than once on baseline. Add observer cases for same-size rewrite, unsafe path, newly required key and ordered collision. Use actual bytes and existing scanners rather than substituting expected results for the product logic.
- [ ] Capture a failing scan count and retain baseline output including token on the same fixture and clock. Run `node node_modules/vitest/vitest.mjs run tests/control/orphanReclaim.test.ts tests/control/orphanAuto.test.ts tests/commands/gcOrphans.test.ts --maxWorkers=2` with redirects.
- [ ] Implement one lazy observation with no-follow regular file and before/after identity checks; no cross-round negative caching. A view whose required keys are covered filters the prior keys; on growth keep a shared superset and re-observe only reached files whose entry lacks coverage. Do not copy the index per artifact. Preserve both current mappings and legacy reason ordering. Keep automatic batch facts gated on the existing automatic path, even when manual planning now has shared content matches.
- [ ] Reuse content observation through manual fixed-point, compatible automatic outlook, and automatic candidate planning. Use one shared round scan for manual final observation without using preview content to authorize deletion. Exercise grant of new group references, pinned missing bytes appearing without DB change, retained outbox roots and partial effects. Verify byte-equal output and that disabling union/cross-round reuse fails the focused witness in a local clone. Run the affected gate and the deferred files.

### Task 2: Verify the panel path and move only proven bottlenecks

**Files:** Same planning modules and `src/control/orphanAuto.ts`/`webService.ts` only if changes are justified; use an isolated panel fixture or a repeatable untracked-in-repo scratch probe.

- [ ] Probe a separate lightweight request repeatedly while the panel executes an eligible reclaim against a representative synthetic or complete copied store. Record baseline and candidate elapsed time, response delay and whether expected exports, files and rows were reclaimed. Break down content, SQLite work and final effects. Do not use the user's live store.
- [ ] If observed content work in the panel still causes material delays, move its observation (including tokenization) out of the critical path. If reused in final admission after file effects, validate present identity and scope there, and refuse changed or insufficient observations or do a safe bounded re-observation. Do not await in a synchronous mutation callback. Verify with a real request during both candidate inventory and final artifact work, and with the intervening-change cases above.
- [ ] Independently review affected scope. Verify `npm test -- --base <branch base>` with exact pin and all named deferrals. Keep separate verification of the integrated tree, and communicate scope/remaining bottlenecks rather than treating fixture time as live capacity.

### Task 2 correction: indexed matching before moving stages

**Files:** `src/control/artifactContentScan.ts`, `tests/control/artifactContentScan.test.ts`. Retain the existing public `keysIn` behavior as oracle for this cut.

- [ ] Add ordered comparison using a real observer, comparing both ASCII edge samples and deterministic Latin-1/generated samples to `keysIn`. Include literal expected order for `a-b-c` with `a`, `a-`, `a-b-c`, `b`, `b-c`; assert `A/B` or 265-character keys do not match. Witness skipped wholesale token enumeration by instrumenting the actual scan, not by adjusting timings in a test. Retain file-read count witnesses without equating regex call count to content reads.
- [ ] Replace orphan's content matcher with a trie keyed by ASCII code; store only keys allowed by the legacy scanner. `round` captures the coverage version, and uses the corresponding trie; new registered coverage increments once. Keep the previous coverage filter and no-follow identity checks. Use a stable index snapshot for scans that might outlive their round or use current coverage and label its real version.
- [ ] Verify no plan/result or approval drift on the same frozen path and deadline. Repeat the fixture twice; report whether worst health request remains over 250 ms above idle. Do not add an off-thread admission protocol solely to hit the fixture line; document any measured residual and establish its next verification boundary.
