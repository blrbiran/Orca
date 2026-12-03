# Idea signature fidelity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show when the agreed requirement loses a quoted JS/TS signature and require explicit acceptance for a comparable change.

**Architecture:** A pure signature matcher supplies the server's accept guard and the draft read projections. The CLI and Web use those projections to explain the decision and offer overrides. New clarify frames preserve the original signature by default.

**Tech Stack:** TypeScript, Zod, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-03-idea-code-shape-fidelity-design.md`, Review resolution (`1ecb451c`). Plan by Claude Opus 5.5, Orca session `74135111`, 2026-12-03.

## Global Constraints

- Keep the accepted document and draft hashes stable. The override belongs to the group record.
- Use the existing affected-test gate and isolated test data. Run mutations in a local clone under `/private/tmp`.
- Mark rewritten criteria with the session's approved `// Ruling:` comment.

## Review Focus

- Nested TypeScript types and defaults preserve the real parameter count (Task 1).
- Calls with literals or no arguments cannot become blocking evidence (Task 1).
- A blocked draft preserves the existing group body and can be retried with all acknowledgements (Tasks 2 and 3).
- Closing and superseded rounds cannot be chosen as a revision target (Task 3).
- A refreshed Web view requires confirmation of its own draft hash (Task 4).

### Task 1 — Compare quoted signatures

Files: `src/control/ideaCodeShapes.ts`, `tests/control/ideaCodeShapes.test.ts`.

- [ ] Write the regression and must-accept cases in the review-resolution table. Run `npx vitest run tests/control/ideaCodeShapes.test.ts` and confirm red.
- [ ] Implement `compareIdeaCodeShapes(idea: string, agreed: { statement: string; acceptanceCriteria: readonly { id: string; text: string }[] }): IdeaShapeFinding[]`. Each finding has `kind` (`changed`, `mixed`, `unstated`, `not-mentioned`, `statement-only`, or `limit`), `key`, `expected`, and `found`, with criterion IDs on the found quotes. `changed` is the blocking kind.
- [ ] Run the same tests to green, then run the table's matcher mutations individually.

### Task 2 — Server and projections

Files: `requirementCommands.ts`, `requirementRecords.ts`, `requirementResplit.ts`, `webProtocol.ts`, `errors.ts` under `src/control`, plus `src/panel/controlViews.ts` and `tests/control/requirementIdeaShapes.test.ts`.

- [ ] Add tests for the changed object signature and the original omission, actor and draft on override, and the resplit record lifetime. Run the new test file and confirm red.
- [ ] Run `compareIdeaCodeShapes` on the active-chain result before freezing or importing. Add `despiteIdeaChanges?: true` to the accept payload. Use `requirement-idea-shapes-changed` (422) and optional `acceptedIdeaShapes` with `{ draftNo, acceptedAt, acceptedBy, entries }`. Put pending `ideaShapes` in the requirement projection and brief summary only while the latest draft awaits review. Add `fullSuiteUnset` to the current draft projection when applicable.
- [ ] Run the control tests to green and the guard, record and resplit mutations to red.

### Task 3 — CLI views, retry and revise

Files: `src/commands/domains/work.ts`, `reads.ts`, `tests/commands/requirementIdeaShapes.test.ts` and generated CLI docs.

- [ ] Add tests for show and brief, all three accept flags with `--as-person`, and revision guidance from the last answered active-chain round with questions. Assert that `next` contains runnable commands without placeholders. Run the tests and confirm red.
- [ ] Adapt the accept row's `hint` and `next`, using the pinned view and shell quoting. Show any affected round IDs in the hint. Render the findings in both CLI read paths. Regenerate with `npm run gen:cli-docs`.
- [ ] Confirm the CLI and drift tests pass. Run the missing flag and renderer mutations.

### Task 4 — Web review and clarify prompt

Files: `web/src/RequirementsPanel.tsx`, `controlTypes.ts`, `locales/{en,zh}.ts`, `web/tests/requirementConflicts.test.tsx`, and the prompt files and fixtures in review finding 9.

- [ ] Add Web cases for a blocking finding and a warning-only one. Add live frame assertions for the exact rule and V6 head in both project modes. Confirm red before wiring.
- [ ] Reuse the existing confirmation dialog, add translated finding copy, and switch `clarifyHost.ts` to the V6 frames. Mark revised criteria and update the golden only for the new head and rule.
- [ ] Verify green and run the Web payload and two frame-selection mutations.

### Task 5 — Gate and commit

- [ ] Run `TMPDIR=/tmp ORCA_TEST_ALLOW_LIVE_PANEL=1 ORCA_CCLOOP_BIN=/private/tmp/claude-ccloop-pin-c79d3f0/dist/cli.js npm test`, preserving and reading the full output. Run the build.
- [ ] Check the diff and commit the plan and implementation on `design/640-idea-signature-fidelity`. Keep the branch local.
