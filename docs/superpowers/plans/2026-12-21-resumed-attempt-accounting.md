# Resumed attempt accounting implementation plan

> **For agentic workers:** Use superpowers:executing-plans in the assigned isolated worktree. Record tests before the implementation and take the accounting cutover in one commit.

**Goal.** A continuation of a previously charged work attempt gets its ccloop slot and spends group budget only for new attempts.

**Architecture.** Keep ccloop's per-run grant, cumulative usage and remainder unchanged. Persist a controller accounting version with new funded claims. The claimant and the group ledger share one work-attempt projection, and the driver checks the frozen predecessor before dispatch.

**Tech stack.** TypeScript, SQLite, Vitest; fixture driver and in-memory store.

**Spec.** `docs/superpowers/specs/2026-12-21-resumed-attempt-accounting-design.md`, including the independent review disposition. Session `cccf6387`, base `053913eaf`, D1–D2 of #762.

## Constraints

- Project only work attempts. Tokens, active time, sessions and handoff are booked in their original units.
- Preserve allowance validation and group reservation semantics for unversioned rows. Preserve execution artifacts and settlement receipts in provider units.
- Use a committed, same-task ceiling continuation with confirmed observed attempts. Follow that exact source in A2. A plan boundary starts a fresh attempt. A re-armed source may cross only rows proved never started.
- Leave stored historical balances and archives intact. A legacy duplicate settlement can consume real available headroom until an authorized limit change. Correction requires a separate evidence-backed recovery design.
- D3 owns mixed-cap allocation order, hypothetical evaluation and UI advice. Feed projected renewed work to the existing group non-token check.

## Evidence and implementation steps

- [ ] In `tests/control/ceilingContinuationSettle.test.ts`, use tight 1/1 and 3/3 fixtures and retain the envelope checks. At provider counts 0/1/2/3 expect group `(used, held)` `(1,2)/(1,2)/(2,1)/(3,0)` for 3/3. Replay an event and verify the same balance. Break to detect: raw reservation, raw delta, or adjusting the raw remainder without considering the observed count.
- [ ] Exercise an actual second ceiling stop and re-claim, proved no-start, and uncertain usage. Assert group attempts, sessions and reserve after release, plus a successful ordinary limit edit. Exercise a proved next-attempt boundary or a missing predecessor and require full attempt headroom. Break to detect: credit from mere zero usage or from a later stop that did not observe an attempt, release of a sibling's reservation, or using the group's remaining attempt count as the provider grant.
- [ ] Retain an unversioned funded run and validate its original allowance and raw hold. Assert A2 binds a new projected claim to the predecessor even when a mutable work pointer changes. Break to detect: using the current pointer for dispatch or applying a new reader to an old allowance.
- [ ] Run the focused tests against `053913eaf` and capture behavioral red. Correct any fixture failures before writing production code.
- [ ] Put `groupWorkAttempts` and projected reservation conversion in `src/control/runAttemptAccounting.ts`, a leaf consumed by admission and ledger writers. Compute group reservation from the already-read raw grant, cumulative and remaining. Preserve raw remainder zero produced by known-zero settlement. In `fundedAllowance.ts` distinguish the task's actual inherited usage from the pending continuation slot, return the frozen source with the internal claim allowance and omit it from the allowance record. Reconstruct new allowance reads with bounded prior observations and retain the old lineage rule for unversioned allowance reads.
- [ ] Update `budget.ts` and `webDispatch.ts` claim and no-start paths. Have `executionDriver.ts` bind A2 to the persisted predecessor, failing before a work launch when authority no longer agrees. Add the version to the strict persisted run schema in `panel/controlViews.ts` without changing the ccloop protocol or the panel output schema. `continuation.ts` and `retryTask.ts` distinguish the slot from actual inheritance when checking an upcoming continuation; `usagePause.ts` reads only inherited token use and needs no change. The caller-driven execution bridge cannot pin a resume envelope to the checkpoint and refuses a projected continuation rather than providing an unproved credit.
- [ ] Cut over all reservation and charge sites together. `usage.ts` projects work before and after an observation. `budget.ts`, `webDispatch.ts`, `stopIntent.ts`, `retryTask.ts`, `terminalRunClosure.ts`, `acceptAttempt.ts` and `savedResultRecovery.ts` release the amount owned by the run. `settleUnknownUsage.ts` projects booked use and release separately, leaving token ceiling and floor rules intact. `webService.ts` conservation compares group commitments in group units. Single-call-only paths and the token-only spend-cap reader retain their existing accounting.
- [ ] Run the touched fixture suites plus typecheck. Mutate the projection or ownership guard in a `git clone --local` copy and record the named failures. Review the staged diff and commit the plan and full cutover together. The coordinator owns independent code review and the integrated affected gate.

## Self-review

The steps cover claim, dispatch, observed and forced usage, every run-reserve path in the design disposition, conservation, history and no-start recovery. Raw settlement receipts and unversioned lineage are deliberately validated under their original semantics. The plan leaves joint cap behavior to D3 and defers legacy balance repair under the reviewed D2 limit.

## Readiness review follow-up (2026-12-21)

- Before the first projected writer, advance the control store to schema 30. The 29→30 transaction updates only the schema marker; there is no old row conversion. The existing release guard refuses `release use` for a schema-29 artifact over an opened schema-30 store before snapshot, pointer or restart. A deliberate rollback restores the saved schema-29 store while the panel is stopped, then switches to the older artifact; it sets aside work since that snapshot. Exercise a preserved v29 active run in migration and the real release-use rejection against a v29 manifest.
- Build the real old no-start shape by letting the unversioned run settle as restartable with terminal task allocations, retaining its raw non-token commitment. At claim only, transfer precisely that old run's non-token hold to the renewed projected reservation; grant no credit for a merely similar row. Verify the live pointer, inactive no-start proof, old allowance and existing checkpoint; before and after `(used, held)` are `(1,3)` and `(1,2)` under a three-attempt task, then an ordinary limit edit conserves. Keep token ceilings and settled historical usage separate.
- For ordinary retry and its preview, use the current run's actual task lineage, the same rule as fresh admission. The fixture has a schema-29 resumed run with known zero; the old allowance still decodes its original inherited attempts of zero, but the fresh retry inherits the predecessor's one actual attempt and cannot re-use a one-attempt task grant. Do not change saved-result recovery's separate verified authority.
