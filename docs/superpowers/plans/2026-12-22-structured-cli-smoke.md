# Structured CLI Smoke Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An explicitly confirmed required Node stdout check can observe a product entry without waiving how other checks use the file.

**Architecture:** Compile a typed authoring check to an ordinary command; bind its exact own role in the accepted Orca plan; expose the role through one canonical owner-aware resolver used by baseline protection and acceptance. Gate the additive archive shape behind a new store version and prove explicit recovery with the old artifact.

**Tech Stack:** TypeScript, Zod, SQLite, POSIX shell/Node.js, Vitest, pinned ccloop.

**Spec:** `docs/superpowers/specs/2026-12-22-structured-cli-smoke-design.md` (including independent review disposition).

## Global Constraints

Orca feedback continuation 2026-12-22. No ccloop wire, pin, provider, ACL, historical approval byte or test weakening by heuristic. Real Git mode and actual command verdict, command order and assertion evidence. One repository only; unsupported sources fail loudly. Person confirmation using current authenticated path, not model or schedule provenance. No release use in production. Exact v30 recovery evidence prerequisite to merge the complete feature.

## Review Focus

Authority cannot come from a raw lookalike command, a replaced loop, another task owning the same command, or an unsupported save/schedule. Nonzero with the correct output and extra LF can't pass. A shell compiler must preserve literal characters without executing option/setup text. Old plan bytes and reader need explicit verified recovery, not inference.

### Task 1: Compile and qualify exact stdout checks without enabling new input

**Files:** new leaf `src/control/cliStdoutCheck.ts`, tests `tests/control/cliStdoutCheck.test.ts` and isolated real Node fixture.

**Interface:** `nodeStdoutCheckSchema`, `type NodeStdoutCheck`, `compileNodeStdoutCheck(check: NodeStdoutCheck): string`. Descriptor `{kind:"node-stdout-v1", entry:string, argv:string[], stdout:string}`. Bounded well-formed UTF-8 data, root-relative Node file, array argv, exact raw-byte stdout, exit code zero. Keep separate compiler and execution argument validation in the same leaf. No task field or archive write in this tranche. Generated ordinary command invokes a fixed assertion wrapper (inline trusted source, literal encoded data with no caller code in the wrapper); private isolated subprocess and bounded stdout; preserves timeout, signals and existing process-group cleanup. Generic, sanitized assertion failure, no product stdout/stderr as fake reporter evidence. Never grant a broader Bash permission for this check.

- [ ] Write RED real Node/git tests for literal argument text, exact UTF-8, empty, multiline, extra LF, wrong bytes, nonzero with correct stdout, overlarge output and missing/nonregular entry. Only authorize product observation where current applicable base/tip objects are regular Git files; runtime path still validated after setup. Test deterministic command reproduction.
- [ ] Write the minimal compiler and actual wrapper to pass. Exercise the check through the pinned ccloop controller in a synthetic fixture, confirm actual required check execution despite no generated permissive agent Bash rule. Check failed determination in both same logical check across trees and an intentionally different output tree. Do not introduce `passed-relative` for a structured mismatch.
- [ ] Focused Vitest and lock-pinned checks, mutations in clone, independent code review. Keep candidate branch only; a compiler test is not #764 delivered.

### Task 2: Bind in ordinary plan workflow and consume once

**Files:** `src/scheduler/planFile.ts`, `src/control/{requirementSplit,planImport,webProtocol,executionSnapshot,autoConfirm,webService}.ts`, plan library and schedule codecs or explicit V1 refusals; `src/control/{criteriaProtection,executionDriver,driverLanding,acceptAttemptDriver,groupAcceptance,deliveredAcceptance,acceptanceTestChanges}.ts` and appropriate tests.

**Interface:** authoring/compiled occurrence map only in Orca plan, normalized alongside the exact ordered checks. `readConfirmedTaskExecution` canonical loader returns any confirmed structured check by exact occurrence and repo. Downstream consumers use the single resolver as proof and preserve discovery of independent defining roles before dedup. Keep `TaskContract.verification.requiredChecks` ordinary strings. Current effective loop or replan cannot accidentally reuse a superseded role. Reconfirm any lossless plan/schedule reinstall; otherwise explicit rejection.

- [ ] RED isolated import and model-produced ordinary split task preview, confirm person/agent/internal, canon byte stability when absent, stale loop/plan, wrong owner, raw lookalike, duplicate check from distinct owners with positive setup/npm/preload/test; D, C restart, accept-attempt, group and delivered paths get their actual checks. Assert no unrelated sign-off changed.
- [ ] Wire preview, ordinary single-repo authored plan and split input, confirmation and archived-plan reader; style confirmation and normal human action once. Pass owner roles before execution dedup and perform tree checks on actual comparisons. Include known required-check authority without changing unrelated policies.
- [ ] Review and run affected/paired gate. Keep unactivated on candidate until Task 3 proves the fence.

### Task 3: Old-reader fence and compatibility gate

**Files:** `src/control/migrations.ts`, release/snapshot tests, smoke and handoff fixtures.

- [ ] RED using actual exact v30 artifact and a known compatible v30 database, new schema-marked store refused before pointer or store changes; explicit v30 pre-upgrade snapshot restored and old artifact reopens it, old plan/approval bytes unchanged. Include v29/current's direct upgrade path if the candidate supports it; preserve release/read-only refusal semantics. Use only synthetic users/roots and frozen artifacts.
- [ ] Add documented schema fence (version 31 if 30 remains latest at execution). Use existing backup/restore machinery; qualify explicit target and recovery—not background production activation. Integrate only after complete both-tree checks, settings, product review and actual parent/current gates.
