# Final Required Check Command Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the failed required check of the current run's final attempt when its verification evidence is admitted.

**Architecture:** Store a display-only command with the collector's admitted verification observation. The synchronous group summary uses the run's terminal attempt and full identity to read the command. CLI and board render the same optional field.

**Tech Stack:** TypeScript, SQLite, Zod, Vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-01-final-required-check-command-design.md` (including independent review corrections). Session `a166a5aa`, 2026-12-01.

## Global Constraints

Keep the command display-only and cap it at 512 UTF-8 bytes. Reuse collector admission and the projection journal. Support records without the new optional field. Preserve the existing recovery actions and ccloop pin.

## Review Focus

- A later attempt is known before its evidence is committed. Isolate these projection updates in the collector test.
- The immediately previous failed command differs. Check exact attempt selection before and after admission.
- Same-attempt verification receipts can supersede each other. Check the last revision before reading its summary.
- Imported runs can lack summary fields or final-attempt identity. Keep the display empty in both cases.
- Commands can contain line separators, controls, and multibyte text. Verify bounded one-line rendering and separate action labels.

### Task 1: Collect, project, and render the command

**Files:** `src/control/taskResultProtocol.ts` parses verification once. `src/control/taskResultCollector.ts` and `src/control/taskResultStore.ts` persist and read the summary. `src/panel/controlViews.ts` and `src/control/webProtocol.ts` project it. `src/commands/domains/reads.ts` and `web/src/{BoardView.tsx,controlTypes.ts,locales/en.ts,locales/zh.ts}` render it.

- [ ] Add an ordinary verification fixture to `tests/control/taskResultCollector.test.ts`. Before final admission, assert `expect(firstFailure).not.toHaveProperty('failingCommand')`; once admitted, assert `expect(firstFailure?.failingCommand).toBe('npm test')` and that the second save advances the projection. Supersede the terminal evidence with a newer unavailable verification and assert the field disappears. Check a safely normalized, bounded Unicode command.
- [ ] Add CLI and Web cases to `tests/commands/groupBrief.test.ts` and `web/tests/boardFailureNext.test.tsx`. Expect `Failed check: npm test` on its own CLI line and the check as plain text separate from copyable next commands on the board.
- [ ] Run root `TMPDIR=/tmp ./node_modules/.bin/vitest run tests/control/taskResultCollector.test.ts tests/commands/groupBrief.test.ts` and Web `../node_modules/.bin/vitest run tests/boardFailureNext.test.tsx`. Confirm the new visible field assertions fail.
- [ ] Add `taskResultVerificationFacts(manifest: TaskResultManifestV1, bytes: Buffer | null): { verification: TaskResultVerification; failingCommand?: string }` with the existing `taskResultVerification` as a status-only wrapper. Persist the optional field on `TaskResultObservation`. Add `readFinalRequiredCheck(store: ControlStore, identity: TaskResultIdentityV1, attempt: number): string | undefined`. Require an available row, latest exact-attempt observation and matching identities. Add optional `card.firstFailure.failingCommand` and render a labelled text line.
- [ ] Repeat focused commands, run `TMPDIR=/tmp npm test`, verify final diff and commit. Check omission arms against the intended decision changes in a disposable local clone per Rule 15.
