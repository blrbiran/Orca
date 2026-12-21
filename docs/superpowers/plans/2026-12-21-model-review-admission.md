# Model Review Admission Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Bind one source and preference owner to a model-review attempt and report why its admission waited or failed.

**Architecture:** The system-debug open command freezes the confirmed source's profile bindings, budget mode, context policy, and ordered selection inputs on the review mark. The normal selection resolver and confirmation transaction spend that authority. The review check and group summary expose its lifecycle.

**Tech Stack:** TypeScript, SQLite, Vitest, local Git and a synthetic peer.

**Spec:** `docs/superpowers/specs/2026-12-21-check-evidence-and-automated-review-design.md` D3, session `cccf6387`, base `053913eaf`.

## Global constraints

- Preserve existing findings writeback and non-review confirmation. Keep old marks readable.
- Use the existing resolution policy and peer. Use no live provider or panel in fixtures.

## Review focus

- Different source or preference owner on restart would change a pending review. Assert a new service uses the original plan, context policy and pinned selection.
- A transient resolve failure would look like a permanent refusal. Assert the same draft stays running, reports its actual slot and peer code, and confirms after recovery.
- A rejected explicit selection would silently fall back. Assert the named refusal persists with the original watermark and zero work runs.
- A missing or permanently rejected reconcile choice would prevent a confirmed worker from taking over. Assert deterministic fallback through the real selection path.
- A settled draft would still look open for human confirmation. Assert terminal projection, transactional command refusal, and preserved ordinary limited and correction-debug behavior.

### Task 1 — Bind the source and resolve its selection

- [x] Add local fixtures in `tests/control/modelReviewE2E.test.ts` with distinct confirmed worker and reconcile agents, explicit review/default precedence, and a changed source or preferences on a service restart.
- [x] Observe failing selection and admission assertions with Vitest.
- [x] Bind choice inputs in `src/control/modelReview/run.ts` and a backward-compatible `review.admission` in `systemDebugMark.ts`, `systemDebug.ts` and `webProtocol.ts`. Use `resolveSelection` for operator preferences. Resolve the bound candidate for both review slots through `agentFreeze.ts`. Inherit a known confirmed worker only if reconcile is unusable.
- [x] In `webService.ts`, use that prepared resolution in the ordinary confirmation transaction with the frozen profile bindings. Revalidate the bound slots and reject moved authority.

### Task 2 — Publish admission outcome and close the draft path

- [x] Add refusal, transient, previously settled draft and expiry fixtures. Keep the existing ordinary limited and correction-debug tests.
- [x] Observe the missing slot detail and incorrect draft projection before implementation.
- [x] Preserve named confirmation errors and transient detail on the check. Leave the watermark alone. Permit automatic fallback only on a definitive rejected inherited reconcile selection.
- [x] Protect system-owned confirmation inside the existing authority transaction. In `autoConfirm.ts`, `panel/controlViews.ts` and `panel/controlOverview.ts`, derive manual ownership and terminal projection from the persisted mark. Automatic archival requires no recorded admission or run.
- [x] Apply the independent review findings. Keep review delivery fixed in `integrationCommands.ts` and confirmation, enforce the deadline again in `webDispatch.ts`, and honor elapsed-time retry even in an OR clause. Treat empty review preferences as absent. Keep the successful findings view, remove the refused draft's Close action, and verify correction debug still has a confirm step.
- [x] Run focused model-review, system-debug, auto-confirm and confirmation suites, and `npm run typecheck`. Review the named staged paths before committing. The controller runs the affected gate and integration.

Pre-existing findings publication and its check-range ownership races are separate from this admission change.
