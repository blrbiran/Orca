# Test dedup report p2-control-flow

commit `38ef993eadbb3e43cf610e1262fe54d55d944dd2`, scope tests, k_min 3, M 12, runs under load: 86

Universe: 1165 files, 66769 atoms; red 44, flaky 6, partially blind 176, skipped 6.

## unique (9)

- `tests/control/driverSettleRecovery.test.ts` — a mutant only this file kills (witness m7)
- `tests/control/autoRetryAttemptFloor.test.ts` — a mutant only this file kills (witness m2)
- `tests/control/knownZeroSettlement.test.ts` — a mutant only this file kills (witness m9)
- `tests/control/appendReserveConservation.test.ts` — a mutant only this file kills (witness m1)
- `tests/control/retryExhaustedDimension.test.ts` — a mutant only this file kills (witness m8)
- `tests/control/clarifyOverviewWithoutStructure.test.ts` — a mutant only this file kills (witness m6)
- `tests/control/tokenPolicyStop.test.ts` — a mutant only this file kills (witness m9)
- `tests/control/finiteRetryGolden.test.ts` — a mutant only this file kills (witness m2)
- `tests/control/retryTaskRunMoved.test.ts` — a mutant only this file kills (witness m7)

## redundant (2)

- `tests/control/groupTaskAppend.test.ts` — 4 kills, each also killed elsewhere survivors: tests/control/groupAllowancePaths.test.ts, tests/control/requirementReviewCommands.test.ts, tests/control/unarchiveNoStart.test.ts, tests/panel/taskNoteOldReviewRun.test.ts
- `tests/control/runViewState.test.ts` — 4 kills, each also killed elsewhere survivors: tests/panel/deliveryChoiceRead.test.ts, tests/panel/taskNoteOldReviewRun.test.ts

## inconclusive (4)

- `tests/flow/wechatFlowE2E.test.ts` — 2 kills, fewer than k_min 3
- `tests/control/ladderStuckContinuation.test.ts` — 1 kills, fewer than k_min 3
- `tests/flow/flowChildManaged.test.ts` — case(s) with no kill: -204866449_0_1, -204866449_0_2
- `tests/control/runBodyWritersReadable.test.ts` — case(s) with no kill: -701999856_0_2

## not-reached (83)

- `tests/control/impliedPathHint.test.ts` — 
- `tests/control/blockedRunTaskStatus.test.ts` — 
- `tests/control/dirRequirementSplit.test.ts` — 
- `tests/control/noAutoEstimate.test.ts` — 
- `tests/flow/runBudget.test.ts` — 
- `tests/flow/unattendedSkips.test.ts` — 
- `tests/control/failureCauseRecord.test.ts` — 
- `tests/flow/vaultExcludes.test.ts` — 
- `tests/control/controlPollBenchmark.test.ts` — 
- `tests/control/loopPlanImport.test.ts` — 
- `tests/control/acceptNoStatedOrder.test.ts` — 
- `tests/flow/copyBackLock.test.ts` — 
- `tests/control/schema9.test.ts` — 
- `tests/control/liveCeilingLedger.test.ts` — 
- `tests/flow/planHoldsNewStartsOnly.test.ts` — 
- `tests/control/estimateRepairSettle.test.ts` — 
- `tests/control/singleCallFailureCause.test.ts` — 
- `tests/control/usageQuery.test.ts` — 
- `tests/flow/restartMidExecution.test.ts` — 
- `tests/control/abandonLowerBound.test.ts` — 
- `tests/control/groupMembershipExit.test.ts` — 
- `tests/control/fundedAllowance.test.ts` — 
- `tests/control/modelUnavailable.test.ts` — 
- `tests/control/observedPathEvidence.test.ts` — 
- `tests/control/intermittentChecksContract.test.ts` — 
- `tests/flow/runViewSurfaces.test.ts` — 
- `tests/control/setTaskLoopModel.test.ts` — 
- `tests/control/estimateSingleCallGate.test.ts` — 
- `tests/control/clarifyPromptGolden.test.ts` — 
- `tests/control/ccloopWorldLogLines.test.ts` — 
- `tests/control/splitPromptRules130135.test.ts` — 
- `tests/control/loopPlanView.test.ts` — 
- `tests/control/loopPlanSetup.test.ts` — 
- `tests/control/splitDocumentDeliverable.test.ts` — 
- `tests/control/setTaskLoopLabels.test.ts` — 
- `tests/control/executionPending.test.ts` — 
- `tests/control/legacyBindingEstimate.test.ts` — 
- `tests/flow/flowGroupVisibility.test.ts` — 
- `tests/flow/flowCommandReplay.test.ts` — 
- `tests/control/modelVersion.test.ts` — 
- `tests/control/setTaskLoopVersion.test.ts` — 
- `tests/control/profileBinding.test.ts` — 
- `tests/control/expectationModelDefault.test.ts` — 
- `tests/control/singleCallOutputCap.test.ts` — 
- `tests/flow/flowStartOperator.test.ts` — 
- `tests/control/runAgentView.test.ts` — 
- `tests/control/removedVerb.test.ts` — 
- `tests/control/commandClientLedger.test.ts` — 
- `tests/control/fullSuiteSetting.test.ts` — 
- `tests/control/outboxKinds.test.ts` — 
- `tests/control/archiveStagingLeak.test.ts` — 
- `tests/control/requirementOutputBound.test.ts` — 
- `tests/control/clarifyPreexistingFailure.test.ts` — 
- `tests/control/runViewLiveCeiling.test.ts` — 
- `tests/control/loopPlanViewFields.test.ts` — 
- `tests/control/targetVersion.test.ts` — 
- `tests/control/runViewGrant.test.ts` — 
- `tests/flow/wechatBuiltin.test.ts` — 
- `tests/control/deliveryOrderDropped.test.ts` — 
- `tests/flow/runViewLastError.test.ts` — 
- `tests/control/estimatorSoftExecution.test.ts` — 
- `tests/control/agentPlanPanelMerge.test.ts` — 
- `tests/control/verifyTopUp.test.ts` — 
- `tests/control/dirGroupEdges.test.ts` — 
- `tests/control/assertCapabilitiesStrict.test.ts` — 
- `tests/control/loopPlanV2Derived.test.ts` — 
- `tests/control/contextUnreported.test.ts` — 
- `tests/control/splitCheckOwnership.test.ts` — 
- `tests/control/recordPruneRegistry.test.ts` — 
- `tests/control/flaggedDecisions.test.ts` — 
- `tests/control/loopPlanDocumentChecks.test.ts` — 
- `tests/control/capabilitySchema.test.ts` — 
- `tests/control/deliveryChoice.test.ts` — 
- `tests/control/estimateSchema.test.ts` — 
- `tests/control/requirementManifestsType.test.ts` — 
- `tests/control/verbSchemas.test.ts` — 
- `tests/control/errorClassification.test.ts` — 
- `tests/control/clarifyChain.test.ts` — 
- `tests/control/offPlanContract.test.ts` — 
- `tests/control/estimateInstructionAge.test.ts` — 
- `tests/control/rawUsageAccept.test.ts` — 
- `tests/control/scheduleAccess.test.ts` — 
- `tests/control/ompAgentPort.test.ts` — 

## Commands

- `npm run test:dedup -- coverage --scope tests --candidate-scope tests/control tests/flow --out /private/tmp/claude-501/s/957305457100/scratchpad/r8/p2cov --run-timeout-ms 14400000`
- `npm run test:dedup -- evidence --out /private/tmp/claude-501/s/957305457100/scratchpad/r8/p2cov --id p2-control-flow --budget-minutes 300`

## Amendment (2026-12-09, round eight)

After replay exit 1, two `unique` verdicts were amended to `inconclusive` (a survivor control run hit the candidate-derived 60 s wall cap; fixed in tool `281cab57`): `tests/control/knownZeroSettlement.test.ts` (m9), `tests/control/appendReserveConservation.test.ts` (m1). report.json carries `amended` on each and `amendments`; the verdict counts above are the pre-amendment ones.
