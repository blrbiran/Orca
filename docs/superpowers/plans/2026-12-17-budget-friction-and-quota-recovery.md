# Budget Friction and Quota Recovery Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans and superpowers:test-driven-development. Verify the reviewed slice before integration.

**Goal:** Keep recoverable work and remove steps that do not require an operator decision.

**Architecture:** Use existing committed checkpoint identity, rest observations, and acceptance records. Separate decision guidance from authority. No provider inventory, estimator policy, schema migration, or repin.

**Tech Stack:** TypeScript, SQLite, Vitest, Node 22.23.4.

**Spec:** `docs/superpowers/specs/2026-12-17-budget-friction-and-quota-recovery-design.md`, including the independent review disposition.

## Global Constraints

Retain explicitly authorized finite limits, pinned installations, prior task outcomes, exact S14, and person-only approvals. Use only private fixtures. Preserve the distinct explicit quota-wait behavior until it can be qualified. Use affected rather than full verification, isolated clones for fault mutations, and record skipped or deferred checks.

## Review Focus and Tasks

1. `tests/control/ceilingContinuationSettle.test.ts`: at an actual committed group and pause stop, issue `continue-task` with the current run and checkpoint. Expect a specific actionable refusal and no continuation claim; a mismatched wait or damaged archived body must not yield that advice. Preserve existing successful resumes. After witnessing red, in `continuation.ts` use the committed reader for the owned ceiling path and reuse `ceilingStopWait`; do not authorize the direct continuation. In `checkpoints.ts` expose `{ checkpoint, checkpointBytes, checkpointHash }` from an existing committed reader to `resumeBundle.ts`. Only add byte-passing changes where a real replay/reader criterion catches reserialization. Keep legacy held-path admission and tests.
2. `tests/control/quotaFailover.test.ts`: assert a valid five-day future observation produces a five-day rest; an expired or impossible absolute date falls back to the usual backoff. Verify old code red then change `quotaRest.ts`, preserving supported time-only and no-hint behavior. No new scheduler writer; positive tests for existing fallback and probes remain. Payment and explicit wait/probe convergence are follow-ups.
3. `tests/commands/groupShowAcceptance.test.ts`, `tests/commands/groupShowDelivery.test.ts`: expect full 40-character commit and 64-character digest from the pending record; preserve fallback if the record is incomplete. In `groupProblemAnswers.ts` implement `acceptanceTestChangeAnswers(groupId, evidence?)`; use it in `controlViews.ts` and `verbs.ts`. Keep the note placeholder and person requirement. Verify tip versus delivered commit and transaction stale refusal.
4. `tests/control/preexistingFailure.test.ts` and the brief formatter tests: unverified-only agent reports are retained as informational; verified/confirmed checks and deliberate group answers are unchanged. Change only response interpretation in `preexistingFailureWaiting` and the CLI guidance if that can retain the existing wire shape and command authority. No reviewer logic change. Defer if it cannot be proved without changing that boundary.
5. Run named reds and greens, attach isolated mutation and affected gate evidence, request independent product review, then follow the main fast-forward and post-merge qualification rules where permitted. Report held slices separately, not as delivered.
