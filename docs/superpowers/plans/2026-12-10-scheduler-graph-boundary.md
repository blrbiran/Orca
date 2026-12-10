# Scheduler Graph Boundary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the graph's dependency on the plan reader and make the existing graph criterion eligible for unchanged-input reuse.

**Architecture:** The graph owns a task-dependency shape, the plan loader consumes it, and graph tests no longer require plan-loader types or dummy paths. Existing graph behavior and the cache policy are unchanged.

**Tech Stack:** TypeScript, Vitest, project import and affected-test gates.

**Spec:** `docs/superpowers/specs/2026-12-10-scheduler-graph-boundary-design.md` (including independent review disposition).

## Global Constraints

No cache-key, algorithm, wire, or persisted-state change. Preserve existing assertions and error/order contracts. Mutate only in a `git clone --local` copy. Run affected, not full, gates.

## Review Focus

- Legacy full plan callers still typecheck; plan parser cycle refusal remains covered by the scheduler tests.
- No loss of qualified claims when removing dummy plan fields; real requirement split criterion stays green.
- Absent, cyclic and disjoint dependencies, and ledger decisions keep the existing graph assertions.
- A source back-edge and a test-only type import each independently fail their own check.
- Reuse is reported only if the real gate records it on an unchanged input key.

### Task 1: Cut the dependency at the value inputs

Files: `src/scheduler/{graph,planFile}.ts`, `src/control/{graph,executionSnapshot,splitParallel}.ts`, `tests/{scheduler/graph,control/requirementSplit,scripts/testResultsCache}.test.ts`, `imports-baseline.json`.

- [ ] Add a criterion in `testResultsCache.test.ts` calling the real closure and eligibility functions on `tests/scheduler/graph.test.ts`, with computed-read and known-flake options. Assert `reason` is `null`. Run `./node_modules/.bin/vitest run tests/scripts/testResultsCache.test.ts -t 'graph-only criterion'`; expect the pre-existing spawn veto, not an import error.
- [ ] Define `TaskDependencies { taskId: string; dependsOn: string[] }` in `graph.ts`. Accept `readonly TaskDependencies[]` in `detectCycle` and `{ tasks: readonly TaskDependencies[] }` in `buildGraph`; leave internal algorithms unchanged. Both parser task types extend `TaskDependencies`. Eliminate obsolete placeholders and the plan cast at the named call sites. The graph fixture supplies only that shape. Change no existing assertion.
- [ ] Rerun the cache criterion, graph and affected tests. Generate the import baseline with `node scripts/check-imports.mjs --write`; confirm subtracting exactly the three review-named edges and no boundary or Web growth. `node scripts/check-imports.mjs` must exit 0.
- [ ] Show the diff and commit on the candidate. In a private clone of that commit restore the source type back-edge (imports gate red), then separately only the test type import (cache eligibility red). Measure actual reuse on an unchanged affected invocation in a normal clone only if the gate records entry identity. Preserve the unmodified candidate and report deferred files.
