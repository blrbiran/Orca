import type { z } from "zod";
import { taskContractSchema } from "../scheduler/planFile.js";
import { recordActivity } from "./activity.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { isDirGroup } from "./dirGroup.js";
import { ControlError } from "./errors.js";
import { deriveContract, offPlanEntryOf, readConfirmedTaskExecution, replaceTaskInSnapshot } from "./executionSnapshot.js";
import { isMultiGroup } from "./multiGroup.js";
import { observedPathAmendmentSchema, taskCommandsAmendmentSchema, type ObservedPathAmendment, type TaskCommandsAmendment } from "./observedPathAmendment.js";
import { recordProjectionChange } from "./projectionJournal.js";
import { readArchivedPlan, readBudgetProposal } from "./queries.js";
import { amountSchema } from "./schema.js";
import { readCanonicalRecord, writeCanonicalRecord } from "./snapshot.js";
import type { ControlStore } from "./store.js";
import { effectivePlanTask, workBodyOf, type ArchivedPlanTask } from "./taskAmendments.js";
import { replaceTaskCommands, type TaskCommands } from "./taskCommands.js";
import { readWebGroup, saveWebAuthority } from "./webGroup.js";
import { executionSnapshotSchema } from "./webProtocol.js";

type TaskContract = z.infer<typeof taskContractSchema>;
type Linked = "groupId" | "taskId" | "version" | "previousAmendmentHash" | "previousOriginalContractHash" | "nextOriginalContractHash" | "previousDerivedContractHash" | "nextDerivedContractHash";
type AmendmentBody = Omit<ObservedPathAmendment, Linked> | Omit<TaskCommandsAmendment, Linked>;

/**
 * The one writer of a chain record (observedPathAmendment.ts), inside its command's transaction: the changed contract is
 * derived with the task's own allocations and frozen siblings, the snapshot is re-issued with it, and the task is read back
 * as every later reader will read it.
 */
export function commitContractAmendment(store: ControlStore, groupId: string,
  before: { task: ArchivedPlanTask; derivedContractHash: string; work: Record<string, any> }, changed: TaskContract, body: AmendmentBody, workFields: Record<string, unknown> = {}):
  { originalContractHash: string; derivedContractHash: string; executionSnapshotHash: string } {
  const { task, work } = before, taskId = task.taskId, proposal = readBudgetProposal(store, groupId);
  const originalJson = canonicalBytes(changed).toString("utf8"), originalHash = sha256Canonical(changed);
  const snapshot = executionSnapshotSchema.parse(JSON.parse(readCanonicalRecord(store, proposal.executionSnapshotHash!)));
  const workAllocation = snapshot.allocations.find(a => a.ownerKind === "task" && a.ownerId === taskId && a.bucket === "work");
  const handoffAllocation = snapshot.allocations.find(a => a.ownerKind === "task" && a.ownerId === taskId && a.bucket === "handoff");
  if (workAllocation === undefined || handoffAllocation === undefined) throw new ControlError("recovery-blocked", "observed-path-allocations");
  // Off-plan writes spec W2: the task keeps its frozen siblings (replaceTaskInSnapshot below copies its entry as it is).
  const derived = deriveContract({ ...task, originalContractHash: originalHash, originalContractCanonicalJson: originalJson,
    work: workAllocation.amount, handoff: amountSchema.parse(handoffAllocation.amount) }, proposal.proposalVersion, offPlanEntryOf(snapshot, taskId));
  const frozenSkill = snapshot.skills?.find(entry => entry.taskId === taskId);
  const rebuilt = replaceTaskInSnapshot(snapshot, taskId, derived.derivedContractHash,
    { work: workAllocation, handoff: handoffAllocation }, frozenSkill === undefined ? null : { profile: frozenSkill.profile, names: [...frozenSkill.names] });
  const version = (work.observedPathsVersion ?? 0) + 1;
  if (!Number.isSafeInteger(version)) throw new ControlError("numeric-overflow");
  const schema = body.schema === "orca-observed-path-amendment-v1" ? observedPathAmendmentSchema : taskCommandsAmendmentSchema;
  const record = schema.parse({ ...body, groupId, taskId, version, previousAmendmentHash: work.observedPathAmendmentHash ?? null,
    previousOriginalContractHash: task.originalContractHash, nextOriginalContractHash: originalHash,
    previousDerivedContractHash: before.derivedContractHash, nextDerivedContractHash: derived.derivedContractHash });
  const recordHash = sha256Canonical(record);
  writeCanonicalRecord(store, groupId, originalHash, originalJson);
  writeCanonicalRecord(store, groupId, derived.derivedContractHash, derived.canonicalJson);
  writeCanonicalRecord(store, groupId, recordHash, canonicalBytes(record).toString("utf8"));
  writeCanonicalRecord(store, groupId, rebuilt.snapshotHash, rebuilt.canonicalJson);
  Object.assign(work, workFields, { originalContractHash: originalHash, contract: { ...work.contract, contentAddressedHash: originalHash },
    derivedContractHash: derived.derivedContractHash, observedPathsVersion: version, observedPathAmendmentHash: recordHash, planChanged: true });
  store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=?").run(JSON.stringify(work), groupId, taskId);
  proposal.executionSnapshotHash = rebuilt.snapshotHash;
  saveWebAuthority(store, readWebGroup(store, groupId), proposal);
  recordProjectionChange(store, [groupId]);
  readConfirmedTaskExecution(store, groupId, taskId);
  return { originalContractHash: originalHash, derivedContractHash: derived.derivedContractHash, executionSnapshotHash: rebuilt.snapshotHash };
}

/**
 * Spec 2026-12-25: a stopped task's commands, corrected by the exit that ends its run (retryTask.ts, acceptAttempt.ts), in
 * that command's transaction and after it checked the run. The caller owns the run's state; this owns the contract.
 */
export function applyTaskCommands(store: ControlStore, groupId: string, taskId: string, sourceRunId: string, commands: TaskCommands, commandId: string, actor: string): void {
  if (isDirGroup(store, groupId) || isMultiGroup(store, groupId)) throw new ControlError("task-commands-unsupported", "folder-or-multi-directory-group");
  const archived = readArchivedPlan(store, groupId).plan.tasks.find(entry => entry.taskId === taskId);
  const work = workBodyOf(store, groupId, taskId) as Record<string, any> | null;
  if (archived === undefined || work === null || work.currentRunId !== sourceRunId) throw new ControlError("recovery-blocked", "task-commands-source");
  const task = effectivePlanTask(store, groupId, archived, work), before = readConfirmedTaskExecution(store, groupId, taskId);
  const contract = JSON.parse(task.originalContractCanonicalJson) as TaskContract;
  let replaced: ReturnType<typeof replaceTaskCommands>;
  try { replaced = replaceTaskCommands(taskId, contract, task.loop, commands); }
  catch (error) { throw new ControlError("task-commands-invalid", error instanceof Error ? error.message : "commands-invalid"); }
  if (replaced === null) throw new ControlError("task-commands-unchanged", taskId);
  commitContractAmendment(store, groupId, { task, derivedContractHash: before.derivedContractHash, work }, replaced.contract,
    { sourceRunId, commandId, actor, schema: "orca-task-commands-amendment-v1", checks: commands.checks ?? null, setup: commands.setup ?? null });
  recordActivity(store, { groupId, taskId, runId: sourceRunId, kind: "task-commands-corrected", body: { commandId, actor,
    ...(commands.checks === undefined ? {} : { checks: { from: contract.verification.requiredChecks, to: replaced.contract.verification.requiredChecks } }),
    ...(commands.setup === undefined ? {} : { setup: { from: contract.context.setupCommands ?? [], to: replaced.contract.context.setupCommands ?? [] } }) } });
}
