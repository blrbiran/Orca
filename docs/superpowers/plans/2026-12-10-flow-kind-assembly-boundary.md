# Flow Kind Assembly Boundary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retire the ten-file Flow kind component without changing Flow behavior.

**Architecture:** The registry is independent of concrete kinds. Panel and fixture composition supply a registry to the kernel; no kind assembly occurs underneath it.

**Tech Stack:** TypeScript, Vitest, TypeScript-resolved import gate.

**Spec:** `docs/superpowers/specs/2026-12-10-flow-kind-assembly-boundary-design.md`, including the independent review disposition.

## Global Constraints

- Preserve ordinal registration and kind version, definition fingerprints, flow state, recovery behavior, and test assertions.
- No dependencies, wire/schema changes, or unrelated SCC changes. The baseline and Web type reach only shrink.
- All fault injection in local clones, isolated data roots, exact ccloop pin for opt-in integration. Show diff before commit. No full gate outside release / explicit request.

## Review Focus

- A custom registry still replaces the builtin registry: existing `askWriteTo` and `unattendedSkills` cases.
- A restarted runtime still resolves kind/version: existing `restartMidExecution`.
- A panel-assembled ordinary step still resolves the builtins: existing `flowRunE2E` and `roleLessWorkStep`.
- A back-edge without a cycle still refuses: import-gate fixture.
- A type-only import into the assembly must not trigger the direct value tripwire: same fixture.

### Task 1: Split assembly and remove the 22 SCC edges

**Files:** New `src/flow/childContract.ts`, `src/flow/kinds/assembly.ts`; modify `src/{flow/{kernelBase,childPort,kinds/{registry,work}},panel/flowAssembly}.ts`, `tests/flow/fixtures/flowWorld.ts`, four factory-import test files named in the spec, `scripts/check-imports.mjs`, `tests/scripts/checkImports.test.ts`, `imports-baseline.json`.

**Interfaces:** `builtinKinds(): KindRegistry`, `FlowDeps.registry: KindRegistry`, unchanged `FlowChild{Open,Status,StopState,Resume,Port}` from `childContract.ts`, unchanged `createKindRegistry()` from `kinds/registry.ts`.

- [ ] In `checkImports.test.ts` add an acyclic fixture importing `type Kind` from `flow/kinds/assembly` and assert gate exit 0. Replace its import with a value import and assert exit 1 and exactly `flow-kernel-imports-assembly src/flow/kernelBase.ts -> src/flow/kinds/assembly.ts` in `addedBoundaries`.
- [ ] Run the named fixture and observe exit 1 at the value-edge assertion. In a separate clone run the import gate with expected baseline formed by subtracting exactly the 22 edges, assert exit 1 and every removed edge in `addedEdges`.
- [ ] Add `LAYER_RULES` entry `flow-kernel-imports-assembly` for the two file paths. Move the entire child contract and builtin factory, cut back-edges, wire the two constructors, and adjust factory imports. No caller/order changes except registry construction at assembly.
- [ ] Run the fixture (pass), actual import gate against the reduced baseline (pass), then regenerate and compare the baseline (only 22 original edges gone; 20→19 SCCs, 109→99 files; no Web or layered growth). Run `TMPDIR=/tmp ORCA_CCLOOP_BIN=<canonical pin-built dist/cli.js> npm test -- --base main` and report deferred/skipped tests.
- [ ] In the local clone reintroduce `kernelBase -> kinds/assembly` and see the actual import gate fail. Independently remove the added `LAYER_RULES` entry and see the new criterion fail. Obtain code review; show diff and commit. If main integration is available through the current session's workspace policy, fast-forward and run the affected and dependency gates on main as well.
