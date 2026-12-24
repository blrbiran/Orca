import { budgetAmountSchema } from "./schema.js";
import type { ControlStore } from "./store.js";
import type { ArtifactRef, Amount, GroupInput, GroupView, RunView, WorkInput } from "./types.js";
import type { AgentSelection } from "./agentSelection.js";
import { ControlError } from "./errors.js";
import { writeGroupBody } from "./groupWrites.js";
import { recordProjectionChange } from "./projectionJournal.js";
import { readCanonicalRecord } from "./snapshot.js";
import { memoized, memoizedForRecords, parsedGroupBody } from "./readScope.js";
import { blockedRequirementCall, refuseClarifying } from "./requirementRecords.js";
import {
  amountProvenanceSchema,
  controlPlanSchema,
  profileBindingSchema,
  type ControlPlanV1,
} from "./webProtocol.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { amountSchema, idSchema, safeInteger } from "./schema.js";
import { taskContractSchema } from "../scheduler/planFile.js";
import { effectivePlanTask, workBodyOf } from "./taskAmendments.js";
import { z } from "zod";
export type GroupRecord = GroupView & GroupInput & {budgetVersion:number;reviewRemaining:Amount;proposal?:{work:WorkInput;commandId:string}};
export type WorkRecord = WorkInput & {retryGrantSourceRunId?:string;targetVersion:number;status:"ready"|"running"|"done"|"blocked"};
export function readGroup(store:ControlStore,id:string):GroupRecord {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(id);
  if (!row) throw new ControlError("group-not-found");
  return JSON.parse(String(row.body));
}
/**
 * Handoff delivery spec §5.2 N2 (controller decision), extended by the control run decisions final review (I1): while a
 * landing of the group is reconciling, nothing else moves `orca/<groupId>` -- not a sibling's landing (D), not an empty
 * result's ledger-only commit (E), not an approve's ledger commit -- or the paid reconciliation lands, and maybe pays, again.
 * `exceptRunId` leaves out the run that asks (step R: is another one reconciling?).
 */
export function groupHasReconcilingRun(store:ControlStore,groupId:string,exceptRunId=""):boolean {
  return store.db.prepare("SELECT body FROM runs WHERE group_id=? AND active=1 AND id<>?").all(groupId,exceptRunId)
    .some((row) => (JSON.parse(String(row.body)) as { state?: unknown }).state === "reconciling");
}
export function saveGroup(store:ControlStore,group:GroupRecord):void {
  writeGroupBody(store,group.groupId,JSON.stringify(group),{revision:group.revision,graphVersion:group.graphVersion});
}
export function readVersions(store:ControlStore,id:string):{commandRevision:number;projectionSeq:number} {
  const row=store.db.prepare("SELECT revision,projection_seq FROM groups WHERE id=?").get(id);
  if(!row)throw new ControlError("group-not-found");
  return {commandRevision:Number(row.revision),projectionSeq:Number(row.projection_seq)};
}
export function getGroup(store:ControlStore,id:string):GroupView {
  const g=readGroup(store,id);
  return {groupId:g.groupId,revision:g.revision,graphVersion:g.graphVersion,stopped:g.stopped,status:g.status,used:g.used,reserved:g.reserved,limit:g.limit};
}
export function readWork(store:ControlStore,groupId:string,id:string):WorkRecord {
  const row=store.db.prepare("SELECT body FROM work_items WHERE group_id=? AND id=?").get(groupId,id);
  if(!row) throw new ControlError("work-not-found");return JSON.parse(String(row.body));
}
export function saveWork(store:ControlStore,groupId:string,work:WorkRecord):void {
  // A live retry source belongs only to its retrying commitment. All parked/terminal writers clear it atomically.
  if (["held", "continuing", "done", "completed"].includes(work.status)
    || (work.retryGrantSourceRunId !== undefined && work.status === "blocked" && readBudgetProposal(store, groupId).allocations.some(a => a.ownerId === work.workItemId && a.state === "terminal"))) delete (work as WorkRecord & { retryGrantSourceRunId?: string }).retryGrantSourceRunId;
  const body=JSON.stringify(work);
  const changed=store.db.prepare("UPDATE work_items SET body=? WHERE group_id=? AND id=? AND body<>?").run(body,groupId,work.workItemId,body).changes;
  if(changed===0) {
    if(!store.db.prepare("SELECT id FROM work_items WHERE group_id=? AND id=?").get(groupId,work.workItemId))throw new ControlError("work-not-found");
    return;
  }
  recordProjectionChange(store,[groupId]);
}
export function allWork(store:ControlStore,groupId:string):WorkRecord[] {
  return store.db.prepare("SELECT body FROM work_items WHERE group_id=? ORDER BY id").all(groupId).map(r=>JSON.parse(String(r.body)));
}
/**
 * Agent selection (plan T7): the distinct frozen selections of a legacy group's task work items, in canonical order.
 * The legacy scheduler's group-level gates run before any claim exists, so they probe each of them.
 */
export function workAgents(store:ControlStore,groupId:string):AgentSelection[] {
 const byBytes=new Map<string,AgentSelection>();
 for(const work of allWork(store,groupId))if(work.kind==="task")byBytes.set(canonicalBytes(work.agent).toString("utf8"),work.agent);
 return [...byBytes.keys()].sort().map(key=>byBytes.get(key)!);
}
export function getRun(store:ControlStore,id:string):RunView {
  const row=store.db.prepare("SELECT body FROM runs WHERE id=?").get(id);
  if(!row) throw new ControlError("run-not-found");
  const r=JSON.parse(String(row.body));
  return {runId:r.runId,generation:r.generation,executionId:r.executionId,state:r.state,checkpointId:r.checkpointId,recoverable:r.recoverable};
}

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const profileSetSchema = z.object({
  estimator: profileBindingSchema.nullable(), worker: profileBindingSchema, handoff: profileBindingSchema, goalReview: profileBindingSchema,
}).strict();
const groupAuthoritySchema = z.object({
  groupId: idSchema,
  graphVersion: safeInteger.positive(),
  planHash: hashSchema,
  plan: z.object({
    repoId: idSchema, planId: idSchema, planHash: hashSchema,
    goal: z.string().min(1), successConditions: z.array(z.string().min(1)),
  }).strict(),
  proposal: z.object({
    state: z.enum(["editable", "confirmed"]), proposalVersion: safeInteger.positive(), planHash: hashSchema,
    budgetMode: z.enum(["strict", "soft"]).nullable(), contextPolicy: z.object({ handoffAtContextTokens: safeInteger.positive().nullable() }).strict(),
    profiles: profileSetSchema.nullable(), executionSnapshotHash: hashSchema.nullable(),
  }).strict(),
  ledger: z.object({ groupLimit: budgetAmountSchema }).passthrough(),
}).passthrough();

function recoveryBlocked(): never { throw new ControlError("recovery-blocked"); }

function parseJson(body: unknown): unknown {
  try { return JSON.parse(String(body)); }
  catch { return recoveryBlocked(); }
}

function readGroupAuthority(store: ControlStore, groupId: string): z.infer<typeof groupAuthoritySchema> {
  return memoized(store, "authorities", groupId, () => {
    const raw = memoized(store, "groupBodies", groupId, () => {
      const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
      if (!row) throw new ControlError("group-not-found");
      return String(row.body);
    });
    const body = parsedGroupBody(store, groupId, () => parseJson(raw));
    // N1 spec §4.1 (DR6): a clarifying group has no plan, proposal or work items; every reader of them refuses by name.
    if ((body as { status?: unknown } | null)?.status === "clarifying") throw new ControlError("requirement-not-split", blockedRequirementCall(store, groupId));
    const parsed = groupAuthoritySchema.safeParse(body);
    if (!parsed.success || parsed.data.groupId !== groupId || parsed.data.plan.planHash !== parsed.data.planHash
      || parsed.data.proposal.planHash !== parsed.data.planHash) return recoveryBlocked();
    return parsed.data;
  });
}

/**
 * `plan.tasks` holds the archived plan's tasks and, after them in taskId order, any task appended to the confirmed group
 * (tester follow-up G spec §3.4, groupTaskAppend.ts); `canonicalJson` and `planHash` stay the archived plan's own, so
 * every estimate and hash made from it still reads. `appendedTaskIds` names the appended ones (absent: none).
 */
export interface ArchivedPlanAuthority { groupId: string; graphVersion: number; planHash: string; canonicalJson: string; plan: ControlPlanV1; appendedTaskIds?: string[] }

export function readArchivedPlan(store: ControlStore, groupId: string, canonicalRecords?: ReadonlyMap<string, string>): ArchivedPlanAuthority {
  if (canonicalRecords !== undefined) return memoizedForRecords(store, "plans", canonicalRecords, groupId, () => readArchivedPlanUncached(store, groupId, canonicalRecords));
  return memoized(store, "plans", groupId, () => readArchivedPlanUncached(store, groupId));
}

/** One task's entry with its amendments (effectivePlanTask), for a reader outside the confirmed execution; undefined when the plan has no such task. */
export function effectivePlanTaskOf(store: ControlStore, groupId: string, taskId: string): ReturnType<typeof effectivePlanTask> | undefined {
  const archived = readArchivedPlan(store, groupId).plan.tasks.find((entry) => entry.taskId === taskId);
  return archived === undefined ? undefined : effectivePlanTask(store, groupId, archived, workBodyOf(store, groupId, taskId));
}

function readArchivedPlanUncached(store: ControlStore, groupId: string, canonicalRecords?: ReadonlyMap<string, string>): ArchivedPlanAuthority {
  // A supplied request-local batch is complete authority: absence refuses, never falls back to per-task SQL.
  const record = (hash: string): string => readCanonicalRecord(store, hash, canonicalRecords);
  const group = readGroupAuthority(store, groupId);
  const planHash = group.planHash;
  const canonicalJson = record(planHash);
  try {
    const plan = controlPlanSchema.parse(JSON.parse(canonicalJson));
    if (canonicalBytes(plan).toString("utf8") !== canonicalJson || sha256Canonical(plan) !== planHash
      || plan.repoId !== group.plan.repoId || plan.planId !== group.plan.planId || plan.goal !== group.plan.goal
      || canonicalBytes(plan.successConditions).compare(canonicalBytes(group.plan.successConditions)) !== 0) return recoveryBlocked();
    for (const task of plan.tasks) {
      const contract = taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson));
      if (contract.objective.taskId !== task.taskId
        || canonicalBytes(contract).toString("utf8") !== task.originalContractCanonicalJson
        || sha256Canonical(contract) !== task.originalContractHash) return recoveryBlocked();
      if (record(task.originalContractHash) !== task.originalContractCanonicalJson) return recoveryBlocked();
    }
    // Tester follow-up G spec §3.4: tasks appended to the confirmed group, each checked as an archived task is.
    const appended = appendedTasksOf(group);
    if (appended.length === 0) return { groupId, graphVersion: group.graphVersion, planHash, canonicalJson, plan };
    const known = new Set(plan.tasks.map((task) => task.taskId));
    for (const task of appended) {
      const contract = taskContractSchema.parse(JSON.parse(task.originalContractCanonicalJson));
      if (known.has(task.taskId) || contract.objective.taskId !== task.taskId
        || canonicalBytes(contract).toString("utf8") !== task.originalContractCanonicalJson
        || sha256Canonical(contract) !== task.originalContractHash
        || record(task.originalContractHash) !== task.originalContractCanonicalJson) return recoveryBlocked();
      known.add(task.taskId);
    }
    const tasks = [...plan.tasks, ...appended].sort((left, right) => (left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0));
    return { groupId, graphVersion: group.graphVersion, planHash, canonicalJson, plan: { ...plan, tasks }, appendedTaskIds: appended.map((task) => task.taskId) };
  } catch (error) {
    if (error instanceof ControlError && error.code === "recovery-blocked") throw error;
    return recoveryBlocked();
  }
}

const appendedTaskSchema = z.object({
  taskId: idSchema, dependencyTaskIds: z.array(idSchema), targetVersion: safeInteger.positive(),
  originalContractHash: hashSchema, originalContractCanonicalJson: z.string().min(1),
}).strict();
/** The group body's appended tasks (groupTaskAppend.ts); a list that does not parse blocks by name. */
function appendedTasksOf(group: unknown): Array<z.infer<typeof appendedTaskSchema>> {
  const value = (group as { appendedTasks?: unknown }).appendedTasks;
  if (value === undefined) return [];
  const parsed = z.array(appendedTaskSchema).safeParse(value);
  return parsed.success ? parsed.data : recoveryBlocked();
}

export function readArchivedContract(store: ControlStore, groupId: string, taskId: string): {
  groupId: string; taskId: string; contractHash: string; canonicalJson: string; contract: z.infer<typeof taskContractSchema>;
} {
  const archivedPlan = readArchivedPlan(store, groupId);
  const archived = archivedPlan.plan.tasks.find(candidate => candidate.taskId === taskId);
  if (!archived) return recoveryBlocked();
  // Loop plans spec §5.1 (C5): the single-task reader answers the task's contract as amended, when it was.
  const task = effectivePlanTask(store, groupId, archived, workBodyOf(store, groupId, taskId));
  const canonicalJson = readCanonicalRecord(store, task.originalContractHash);
  try {
    const contract = taskContractSchema.parse(JSON.parse(canonicalJson));
    if (contract.objective.taskId !== taskId || canonicalJson !== task.originalContractCanonicalJson
      || sha256Canonical(contract) !== task.originalContractHash) return recoveryBlocked();
    return { groupId, taskId, contractHash: task.originalContractHash, canonicalJson, contract };
  } catch (error) {
    if (error instanceof ControlError && error.code === "recovery-blocked") throw error;
    return recoveryBlocked();
  }
}

const proposalAllocationSchema = z.object({
  ownerKind: z.enum(["task", "goal-review", "reserve"]), ownerId: z.string().min(1),
  bucket: z.enum(["work", "handoff", "review", "reserve"]),
  state: z.enum(["draft-encumbered", "confirmed", "active", "held", "continuing", "retrying", "terminal", "unknown"]),
  amount: budgetAmountSchema, fieldProvenance: amountProvenanceSchema,
}).strict();
const budgetProposalRecordSchema = z.object({
  proposalVersion: safeInteger.positive(), state: z.enum(["editable", "confirmed"]), planHash: hashSchema,
  groupLimit: budgetAmountSchema, explicitUnallocatedReserve: budgetAmountSchema,
  allocations: z.array(proposalAllocationSchema), budgetMode: z.enum(["strict", "soft"]).nullable(),
  contextPolicy: z.object({ handoffAtContextTokens: safeInteger.positive().nullable() }).strict(),
  profiles: profileSetSchema.nullable(), executionSnapshotHash: hashSchema.nullable(),
}).strict().superRefine((value, ctx) => {
  for (let index = 1; index < value.allocations.length; index += 1) {
    const previous = value.allocations[index - 1], current = value.allocations[index];
    const left = `${previous.ownerKind}\0${previous.ownerId}\0${previous.bucket}`;
    const right = `${current.ownerKind}\0${current.ownerId}\0${current.bucket}`;
    if (left >= right) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["allocations", index], message: "allocation-order-invalid" });
  }
});

export type BudgetProposalRecord = z.infer<typeof budgetProposalRecordSchema>;

export function readBudgetProposal(store: ControlStore, groupId: string, canonicalRecords?: ReadonlyMap<string, string>): BudgetProposalRecord {
  if (canonicalRecords !== undefined) return memoizedForRecords(store, "proposals", canonicalRecords, groupId, () => readBudgetProposalUncached(store, groupId, canonicalRecords));
  return memoized(store, "proposals", groupId, () => readBudgetProposalUncached(store, groupId));
}

function readBudgetProposalUncached(store: ControlStore, groupId: string, canonicalRecords?: ReadonlyMap<string, string>): BudgetProposalRecord {
  const row = store.db.prepare("SELECT proposal_version,body FROM budget_proposals WHERE group_id=?").get(groupId);
  if (!row) {
    // N1 spec §4.1 (DR6): a clarifying group has no proposal row; it is refused by name, not as a broken store.
    refuseClarifying(store, groupId);
    throw new ControlError("recovery-blocked");
  }
  const group = readGroupAuthority(store, groupId);
  const archivedPlan = readArchivedPlan(store, groupId, canonicalRecords);
  const body = String(row.body);
  const parsed = budgetProposalRecordSchema.safeParse(parseJson(body));
  if (!parsed.success) throw new ControlError("recovery-blocked", parsed.error.issues[0]?.message);
  if (canonicalBytes(parsed.data).toString("utf8") !== body) throw new ControlError("recovery-blocked", "proposal-noncanonical");
  if (parsed.data.planHash !== group.planHash || parsed.data.proposalVersion !== Number(row.proposal_version)
    || parsed.data.proposalVersion !== group.proposal.proposalVersion || parsed.data.state !== group.proposal.state) {
    throw new ControlError("recovery-blocked", "proposal-identity");
  }
  const proposal = parsed.data;
  if (canonicalBytes(proposal.groupLimit).compare(canonicalBytes(group.ledger.groupLimit)) !== 0
    || proposal.budgetMode !== group.proposal.budgetMode
    || canonicalBytes(proposal.contextPolicy).compare(canonicalBytes(group.proposal.contextPolicy)) !== 0
    || canonicalBytes(proposal.profiles).compare(canonicalBytes(group.proposal.profiles)) !== 0
    || proposal.executionSnapshotHash !== group.proposal.executionSnapshotHash) return recoveryBlocked();
  const taskIds = new Set(archivedPlan.plan.tasks.map(task => task.taskId));
  const taskBuckets = new Set<string>();
  let reviewCount = 0, reserveCount = 0;
  for (const allocation of proposal.allocations) {
    if (allocation.ownerKind === "task") {
      if (!taskIds.has(allocation.ownerId) || !["work", "handoff"].includes(allocation.bucket)) return recoveryBlocked();
      taskBuckets.add(`${allocation.ownerId}\0${allocation.bucket}`);
    } else if (allocation.ownerKind === "goal-review") {
      reviewCount += 1;
      if (allocation.ownerId !== `${groupId}:goal-review` || allocation.bucket !== "review") return recoveryBlocked();
    } else {
      reserveCount += 1;
      if (allocation.ownerId !== `${groupId}:reserve` || allocation.bucket !== "reserve"
        || canonicalBytes(allocation.amount).compare(canonicalBytes(proposal.explicitUnallocatedReserve)) !== 0) return recoveryBlocked();
    }
  }
  if (reviewCount !== 1 || reserveCount !== 1
    || [...taskIds].some(taskId => !taskBuckets.has(`${taskId}\0work`) || !taskBuckets.has(`${taskId}\0handoff`))) return recoveryBlocked();
  const confirmed = proposal.state === "confirmed";
  if (confirmed !== (proposal.budgetMode !== null && proposal.profiles !== null && proposal.executionSnapshotHash !== null)) return recoveryBlocked();
  return proposal;
}

function artifactsForRuns(store:ControlStore,runIds:Set<string>):ArtifactRef[] {
 const refs=new Map<string,ArtifactRef>();
 const add=(ref:ArtifactRef|undefined|null)=>{if(ref)refs.set(ref.artifactId+":"+ref.hash,ref);};
 for(const row of store.db.prepare("SELECT run_id,body FROM checkpoints").all()) {
  if(!runIds.has(String(row.run_id)))continue;
  const c=JSON.parse(String(row.body));for(const ref of c.artifacts)add(ref);add(c.snapshot);add(c.stopProof?.source);
 }
 for(const row of store.db.prepare("SELECT run_id,body FROM usage_events").all())if(runIds.has(String(row.run_id)))add(JSON.parse(String(row.body)).source);
 for(const row of store.db.prepare("SELECT id,kind,body FROM outbox WHERE kind IN ('archive','report','acceptance')").all()) {
  const body=JSON.parse(String(row.body));
  const runId=body.runId??(row.kind==="report"?String(row.id).slice("report:".length):null);
  if(!runIds.has(runId))continue;
  for(const ref of body.artifacts??[])add(ref);add(body.snapshot);add(body.source);
 }
 return [...refs.values()].sort((a,b)=>a.artifactId.localeCompare(b.artifactId));
}
export function listGroupArtifacts(store:ControlStore,groupId:string):ArtifactRef[] {
 readGroup(store,groupId);
 return artifactsForRuns(store,new Set(store.db.prepare("SELECT id FROM runs WHERE group_id=?").all(groupId).map(r=>String(r.id))));
}
export function listTaskArtifacts(store:ControlStore,groupId:string,taskId:string):ArtifactRef[] {
 readGroup(store,groupId);
 return artifactsForRuns(store,new Set(store.db.prepare("SELECT id,body FROM runs WHERE group_id=?").all(groupId).filter(row=>JSON.parse(String(row.body)).taskId===taskId).map(row=>String(row.id))));
}
