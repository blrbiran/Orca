/**
 * S5 precondition (#644, C4 of the master design's §9.1 correction): the round execution port, as a leaf.
 *
 * `src/control/schedulerBridge.ts` read `RoundExecution` (and `Round`) from `scheduler/run.ts`, so deleting the legacy
 * round engine would have broken a production caller (`recovery.ts` → `collectControlled`/`disposeControlled`/
 * `confirmLanding`). The types move here first; `scheduler/run.ts` re-exports them for its own callers, and the bridge
 * imports this leaf. Type-only, and it imports only type-only leaves, so it adds no runtime edge.
 */
import type { Round } from "./roundPreview.js";
import type { PlanFile, PlanTask } from "./planFile.js";
import type { TaskRun, DisposeOptions, Disposal } from "./ccloopRunner.js";
import type { ApprovedReconcileBudget } from "./reconcile.js";


export interface RoundExecution {
  /**
   * #644 S5: this port has no production implementer since the round engine retired — `makeControlledExecution` was
   * its only one. It stays as a type because `control/schedulerBridge.ts` still imports it, and because the shape is
   * the contract a future caller of the port would have to meet; nothing constructs one in `src`.
   *
   * Consolidation step 3 (2026-10-01, Orca session be653b22, controller ruling C-5): "legacy" named the test
   * harness's round, which reconciled with no grant exactly as `runRound` did. That harness is gone (Task 10/S5).
   */
  mode: "legacy" | "controlled";
  preflight(round: Round): Promise<void>;
  execute(input: {plan: PlanFile; task: PlanTask; base: string; kind: "task" | "reconcile"}): Promise<TaskRun>;
  dispose(run: TaskRun, options: DisposeOptions): Promise<Disposal>;
  reconcileBudget(taskId: string): Promise<ApprovedReconcileBudget | undefined>;
  land(plan: PlanFile, runs: TaskRun[], incomingSha: string, perform: () => Promise<unknown>): Promise<unknown>;
}