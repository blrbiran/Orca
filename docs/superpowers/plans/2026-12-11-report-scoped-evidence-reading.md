# Report-scoped Evidence Reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development. Run each task's criteria before advancing.

**Goal:** Reduce cold ccloop launches during ordinary Flow evidence reads while preserving the original scope, item checks and accepted archive prefix.

**Architecture:** Bind an ordinary `collectInto` report and its ordered refs at collection time. Keep the unary reader as the control and fallback. Qualify a short-lived ccloop process that reads the bound list one item at a time and never receives another ordinal until Orca archives the previous response.

**Tech Stack:** TypeScript, Node subprocess I/O, Vitest, exact ccloop pin, private fixtures.

**Spec:** `docs/superpowers/specs/2026-12-11-report-scoped-evidence-reading-design.md`, with the independent review disposition controlling.

## Global Constraints

- Scope only ordinary `collectInto` evidence. Task-result manifests, recovery capsules and settlement/cleanup proofs keep their own reader authorities and qualification gates.
- Keep `collect` live and preserve all current ledger, path, usage, proof, archive and settlement checks. Keep duplicate refs and their validations in order. No speculative read or retry of an in-flight item.
- Retain the original 16 MiB limits on raw evidence and legacy encoded response separately and the 24 MiB Orca unary limits. Use a fixed framing overhead allowance. First item uses the original deadline including startup, later items each use the original budget.
- One exact release, one, two through eight members per optional child, one in-flight ordinal. Keep older peers compatible and leave the scoped process path opt-in until qualification. No new `features` field.
- Use repository-local rules, private roots and `git clone --local` for mutations. Exact pin qualification uses the source build's canonical path, never a packaged install lacking test fixtures. Neither the design nor its tests change the live release.

## Review Focus

1. Two reports include the same content address. A late read still uses the original envelope, even after the other report completes.
2. Earlier archive writes remain visible when either peer read or archive admission for a later ordinal fails. No subsequent ordinal is requested.
3. A file path or source identity changes between reads. Verify the same per-item refusal as cold unary. An oversized aggregate of individually valid replies still advances one frame at a time.
4. First spawn or handshake stalls, a frame is fragmented, a child exits late, or Orca drains. Observe request deadlines, cancellation and actual process exit without rewriting an accepted result.
5. Old/new peers pair, local capacity is exhausted, or a verified release changes. Only known unsupported/disabled/clean pre-request fallback uses the original same-scope unary. Invalid frames and identity mismatch refuse.

## Task 1: Bind ordinary unary evidence to the report

**Files:** Orca `src/control/{executionDriver,executionPort,ccloopPort,profiles}.ts`, `tests/control/ccloopPort.test.ts` and the caller's Flow E2E fixture.

**Produces:** optional `ExecutionPort.collectWithEvidence(input: StartEnvelope, afterSeq: number): Promise<{ report: ExecutionReport; readEvidence(ref: ArtifactRef): Promise<Buffer> }>`; `readEvidence` belongs to that result and accepts only refs identified by the report. Keep the existing `collect` and `readEvidence` for other callers. `profiles.ownPort` carries the optional operation through.

- [ ] Add the real ccloop-port fixture that collects reports A and B on one port, both advertising the same `(artifactId, hash)` at different source roots. Require the first reader, used after B, to send A's full `StartEnvelope`, and refuse a ref absent from A. The fixture should expose the envelope the peer observed, independently of which bytes were returned. Assert one `collect` per scope and one read per requested member, including repeats.
- [ ] Run `./node_modules/.bin/vitest run tests/control/ccloopPort.test.ts --maxWorkers=1`. Show the wrong-envelope behavior through the existing port in the new criterion's old arm, then use it to verify the scoped path.
- [ ] Factor the existing read validation once in the ccloop adapter. On successful collect, capture the parsed report's exact refs and original envelope before the reader leaves the adapter. No mutable ref→envelope map lookup on the scoped path. Switch `collectInto` only; keep its ordered hash/write loop and compatibility for test ports that expose only unary operations.
- [ ] Delete the new envelope binding in a clone and check the first criterion goes red. Run the port test plus `tests/flow/flowRunE2E.test.ts` with the exact pin and fake providers; imports and `npm test` exit 0. Check that ordinary unary still sends the same on-wire request and that mixed scope or missing scope never chooses another report's envelope. Commit this independently before implementing transport.

## Task 2: Qualify bounded, ordered reads in ccloop

**Files:** ccloop `src/cli.ts`, `src/control/command.ts`, a versioned report-reader module next to the existing control handlers, and a new real-child criterion under `tests/control/`.

**Consumes:** the ordinary `read-evidence` request and response handlers. **Produces:** a separate `control evidence-reader-capability` probe and `control evidence-reader` stdin/stdout session, protocol 1. Before EOF-based unary stdin handling, open one envelope and ordered ref list (2–8). Each `read` takes an ordinal, and sends that member's unary-equivalent response or named failure. `close` ends the negotiated session. The frame discriminator, ordinal and response payload/error are strict. No alternate envelope, new member, duplicate request or out-of-order ordinal.

- [ ] Add tests on the previous build or an intentionally inert entry showing absence of support. Pin exact response parity with unary for bad paths, digest, symlink, source removed/replaced between ordinals, and equivalent raw/encoded caps. Require a correct first result before a refused second and no evidence file read for an unsent third request. Include split multibyte input and malformed/oversized frames.
- [ ] Reuse the existing per-request validation and serialization at each ordinal. Keep the reader code out of the legacy feature response and preserve the old CLI branches. Frame bounds apply before allocation and the unary byte boundary applies before wrapping. Restore no permissions at handshake.
- [ ] Run the new real CLI tests against the newly built dist, ccloop import/type/build checks and its affected gate. Qualify old Orca against the new binary, with unary compatibility. Mutate per-item validation, byte cap and ordinal ordering in a clone. Hold activation off.

## Task 3: Pair Orca, exercise failure boundaries and measure

**Files:** Orca `src/control/ccloopPort.ts`, a paired transport module, lifecycle assembly and the port/Flow tests. Update release notes only once behavior is observed.

**Consumes:** Task 1's bound reader and Task 2's versioned capability/session. **Produces:** a scoped reader chosen inside `collectWithEvidence` under an opt-in, exact verified release, `2…8` refs and available local capacity. At this stage extend the scoped result with `close(): Promise<void>` and await it in the caller's `finally`, preserving the first failure as the outcome if close also fails. Remainders of one member use unary. The chosen reader routes only the fixed next ordinal. Do not let its selection influence `collect` itself.

- [ ] Add tests where the second peer response fails and where the second archive write refuses. Require only the first item archived, no third request and no usage/settlement/projection advance. Independently test first-item budget includes handshake; later item deadline, partial frame, cancellation, full capacity, unsupported peer, unexpected error and immutable-release mismatch. A clean pre-item fallback must use Task 1's same original envelope. On repin drain, no new scoped child starts and every owned one exits.
- [ ] Add bounded frame parsing, opt-in selection, separate capability caching only for the verified executable identity, and reader registration at shutdown/release boundaries. Reuse the existing archive call in the same loop. Commit after red→green and clone mutations. Pair with the exact peer build, including old-peer fallback and rollback using the real package resolution path.
- [ ] Run both repos' affected gates and the paired Flow fixture. Count launches and bytes at each bracket, compare finished phases/output and ordered refusal prefix. Record idle, runnable, waiting and burst wall quantiles, process CPU, RSS, queue depth and freshness on equivalent workloads. Do not switch runtime defaults until the measured cost and lifecycle witnesses justify it.
