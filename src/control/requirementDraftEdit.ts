import type { AdmissionGate } from "./admissionGate.js";
import { applyWebCommand, preflightWebCommand } from "./commandLedger.js";
import { requirementDraftHash } from "./requirementDraftHash.js";
import { ControlError } from "./errors.js";
import { multiDirOf } from "./multiGroup.js";
import { evaluateSplit, type SplitEvaluation } from "./requirementCalls.js";
import { latestDraft, readDraft, readDrafts, readRequirementGroup, readRounds, writeDraft } from "./requirementRecords.js";
import type { DeliveryOrder, DraftBody, MultiSplitOutput, SplitOutput } from "./requirementSchemas.js";
import { deliveryOrderInForce, type SplitPlanFile } from "./requirementSplit.js";
import type { SingleCallPrepareDeps, SingleCallRunRow } from "./singleCallPurposes.js";
import { impliedPathsOutsideTargets } from "./splitImpliedPaths.js";
import { parallelJudgement, type DeliveryKept, type ParallelCandidate } from "./splitParallel.js";
import { contains } from "../scheduler/pathTrie.js";
import { normalizeClaim } from "../scheduler/writeSet.js";
import { commandSuccess, readRunBody, readStopIntent } from "./stopIntent.js";
import type { ControlStore } from "./store.js";
import type { CommandLookupV1, RawAuthorityCommandV1 } from "./webProtocol.js";

export type RequirementDraftEditCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-draft-edit" }>;
type Result = CommandLookupV1["body"];
type Output = SplitOutput | MultiSplitOutput;
type Edit = RequirementDraftEditCommand["payload"]["edit"];
export interface RequirementDraftEditDeps {
  store: ControlStore; admissionGate?: AdmissionGate;
  /** A multi-directory group's members are resolved as accept resolves them; absent, such a group's edit is refused. */
  resolveRepository?: (repoId: string) => string;
}

const invalid = (detail: string): never => { throw new ControlError("group-state-invalid", detail); };

/** The draft the edit names: the latest, awaiting review, with the hash the person read (as accept checks it). */
function reviewed(store: ControlStore, groupId: string, payload: RequirementDraftEditCommand["payload"]): DraftBody & { output: Output; plan: Record<string, unknown> } {
  const group = readRequirementGroup(store, groupId);
  // Tester #379: after accept no state takes a draft edit again (no reopen: accept froze and exported the document and
  // imported the tasks), so the refusal names the accepted draft rather than a state to wait for.
  if (group.requirement.acceptedDraftNo !== null) throw new ControlError("requirement-already-accepted", `draft-edits-closed:${group.requirement.acceptedDraftNo}`);
  if (group.status !== "clarifying") invalid("not-clarifying");
  if (group.stopped || readStopIntent(store, groupId) !== null) throw new ControlError("group-stopped");
  const draft = latestDraft(store, groupId);
  if (draft === null || draft.draftNo !== payload.draftNo || draft.state !== "awaiting-review" || draft.output === null || draft.plan === null) return invalid("draft-not-awaiting-review");
  if (requirementDraftHash(draft.plan, draft.output) !== payload.draftHash) throw new ControlError("plan-version-conflict", "draft-hash");
  return draft as DraftBody & { output: Output; plan: Record<string, unknown> };
}

/**
 * Tester follow-up K (Rule 5: code edits, from code's own hints only): the split with the selected parallel candidates'
 * dependsOn edges dropped (#384: each is a declared edge whose pair a broad write-set overlap already orders; a pair the
 * author's task words justify is no candidate), one target path narrowed (#335) or dropped (#380), or with one listed
 * implied path added to the task's targets (#265) -- in a multi split, to the task's write in the directory the path's
 * first writer lists it in (a new write there when it has none). Returns the edited output and the line the superseded
 * draft keeps as its feedback.
 * Handoff open item (session f2558b8e; #548/#617/#501): `order` is the requirement's stated Delivery order. An
 * overlap-ordered edge the delivery checks need (parallelJudgement) is no candidate: `--pair` on it is refused naming the
 * reasons the re-validation would give, and `--all` leaves it, returning it as `kept`.
 */
export function editedSplit(output: Output, edit: Edit, order: DeliveryOrder | null = null): { output: Output; note: string; kept?: DeliveryKept[] } {
  const copy = structuredClone(output) as Output;
  const tasks = copy.tasks as Array<Output["tasks"][number]>;
  if (edit.kind === "apply-parallel-candidates") {
    const { candidates, kept } = parallelJudgement(output, order);
    const named = edit.all === true ? undefined : (edit.pairs ?? []).map((pair) => kept.find((k) => k.before === pair.before && k.after === pair.after)).find((k) => k !== undefined);
    if (named !== undefined) return invalid(`draft-edit-delivery-edge:${named.before}:${named.after}:${named.reasons.join("; ")}`);
    if (candidates.length === 0) return invalid(kept.length === 0 ? "draft-edit-no-parallel-candidates" : `draft-edit-no-parallel-candidates:delivery-kept:${kept.length}`);
    const selected = selectedPairs(edit, candidates);
    for (const task of tasks) task.dependsOn = task.dependsOn.filter((before) => !selected.some((pair) => pair.after === task.taskId && pair.before === before));
    const note = `person edit: dropped dependsOn ${selected.map((pair) => `${pair.before} -> ${pair.after}`).join(", ")} (parallel candidates)`;
    if (edit.all !== true || kept.length === 0) return { output: copy, note };
    return { output: copy, kept, note: `${note}; kept ${kept.length} the delivery checks need: ${kept.map((k) => `${k.before} -> ${k.after} (${k.reasons.join(", ")})`).join(", ")}` };
  }
  if (edit.kind === "narrow-target-path") return narrowedSplit(copy, edit);
  if (edit.kind === "drop-target-path") return droppedSplit(copy, edit);
  const entry = impliedPathsOutsideTargets(output).find((hint) => hint.taskId === edit.taskId && hint.path === edit.path);
  if (entry === undefined) return invalid(`draft-edit-not-an-implied-path:${edit.taskId}:${edit.path}`);
  const task = tasks.find((candidate) => candidate.taskId === edit.taskId)!;
  if ("writes" in task) {
    const writer = (tasks as MultiSplitOutput["tasks"]).find((candidate) => candidate.taskId === entry.writers[0])!;
    const dir = writer.writes.find((write) => write.targetPaths.some((path) => path.replace(/\/+$/, "") === entry.path || path === entry.path))?.dir ?? writer.writes[0]!.dir;
    const own = task.writes.find((write) => write.dir === dir);
    if (own === undefined) task.writes.push({ dir, targetPaths: [entry.path], checks: [] });
    else own.targetPaths.push(entry.path);
  } else task.targetPaths.push(entry.path);
  return { output: copy, note: `person edit: added ${entry.path} to ${edit.taskId}'s target paths (implied path)` };
}

/**
 * Tester #384: the candidate pairs an apply-parallel edit names. Dropping every candidate at once -- the old behaviour --
 * turned a live policy draft's semantic edges into layer 0, so a person selects pairs (`--pair T1:T2`, repeatable) or
 * asks for the whole list on purpose (`--all`). Naming nothing selects nothing and is refused; so is a pair the draft
 * does not list, or both forms at once.
 */
function selectedPairs(edit: Extract<Edit, { kind: "apply-parallel-candidates" }>, candidates: readonly ParallelCandidate[]): ParallelCandidate[] {
  if (edit.all === true) {
    if (edit.pairs !== undefined) return invalid("draft-edit-pairs-and-all");
    return [...candidates];
  }
  const named = edit.pairs ?? [];
  if (named.length === 0) return invalid("draft-edit-no-pairs-selected");
  const out: ParallelCandidate[] = [];
  for (const pair of named) {
    const found = candidates.find((candidate) => candidate.before === pair.before && candidate.after === pair.after);
    if (found === undefined) return invalid(`draft-edit-not-a-parallel-candidate:${pair.before}:${pair.after}`);
    if (!out.some((seen) => seen.before === found.before && seen.after === found.after)) out.push(found);
  }
  return out;
}

/**
 * Tester #335: one claim of a task replaced, in place, by paths inside it (each contained in the claim, compared as
 * write sets compare: pathTrie.contains on normalized claims). Never a wider or a different path, so the edit can only
 * remove overlap; the split is re-validated afterwards (a check that still reads outside, an implied path, a real
 * overlap that still orders the pair). In a multi split, the write that declares the claim.
 */
function narrowedSplit(copy: Output, edit: Extract<Edit, { kind: "narrow-target-path" }>): { output: Output; note: string } {
  const task = (copy.tasks as Array<Output["tasks"][number]>).find((candidate) => candidate.taskId === edit.taskId);
  const writes: Array<{ targetPaths: string[] }> = task === undefined ? [] : "writes" in task ? task.writes : [task];
  const write = writes.find((candidate) => candidate.targetPaths.includes(edit.path));
  if (write === undefined) return invalid(`draft-edit-not-a-target-path:${edit.taskId}:${edit.path}`);
  const outer = normalizeClaim(edit.path).normalized;
  const wider = edit.to.find((path) => path === edit.path || !contains(outer, normalizeClaim(path).normalized));
  if (wider !== undefined) return invalid(`draft-edit-not-narrower:${edit.taskId}:${edit.path}:${wider}`);
  const at = write.targetPaths.indexOf(edit.path);
  write.targetPaths.splice(at, 1, ...edit.to.filter((path) => !write.targetPaths.includes(path)));
  return { output: copy, note: `person edit: narrowed ${edit.taskId}'s target path ${edit.path} to ${edit.to.join(", ")}` };
}

/**
 * Tester #380: one target path of a task removed -- a sibling's module the split put in the task's claim, which makes the
 * two write sets intersect and so orders the pair (#268). Never the task's last path (the schema's minItems 1; in a multi
 * split, the declaring write's last path); the split is re-validated afterwards, so an overlap that remains still orders
 * the pair. In a multi split, the write that declares the path.
 */
function droppedSplit(copy: Output, edit: Extract<Edit, { kind: "drop-target-path" }>): { output: Output; note: string } {
  const task = (copy.tasks as Array<Output["tasks"][number]>).find((candidate) => candidate.taskId === edit.taskId);
  const writes: Array<{ targetPaths: string[] }> = task === undefined ? [] : "writes" in task ? task.writes : [task];
  const write = writes.find((candidate) => candidate.targetPaths.includes(edit.path));
  if (write === undefined) return invalid(`draft-edit-not-a-target-path:${edit.taskId}:${edit.path}`);
  const kept = write.targetPaths.filter((path) => path !== edit.path);
  if (kept.length === 0) return invalid(`draft-edit-last-target-path:${edit.taskId}:${edit.path}`);
  write.targetPaths = kept;
  return { output: copy, note: `person edit: dropped ${edit.path} from ${edit.taskId}'s target paths` };
}

/**
 * The run whose overview the draft was judged against: the latest valid split call of this draft or, for a draft a
 * person's edit made (it has no call), of the draft it was edited from.
 */
function judgedRun(store: ControlStore, groupId: string, draftNo: number): SingleCallRunRow {
  for (const draft of readDrafts(store, groupId).filter((candidate) => candidate.draftNo <= draftNo).reverse()) {
    const call = [...draft.calls].reverse().find((candidate) => candidate.outcome === "valid");
    if (call !== undefined) return { ...readRunBody(store, call.runId), runId: call.runId, groupId } as unknown as SingleCallRunRow;
    if (draft.calls.length > 0) break;
  }
  throw new ControlError("recovery-blocked", "requirement-overview-missing");
}

/**
 * Tester follow-up K: a person's edit of a draft awaiting review. The edited split is re-validated exactly as a model's
 * split is (evaluateSplit: every hand-back check, the layers, and the implicit edges of intersecting write sets, which
 * accept turns into dependsOn -- #268), against the overview commit the draft was judged at. A valid result supersedes
 * the draft (rejected, the edit as its feedback) and becomes the next draft, awaiting review; an invalid one is refused
 * with its reasons and changes nothing. Never applied without this command.
 */
export async function applyRequirementDraftEdit(deps: RequirementDraftEditDeps, command: RequirementDraftEditCommand): Promise<Result> {
  const release = deps.admissionGate?.enter();
  try {
    const replay = preflightWebCommand<Result>(deps.store, command);
    if (replay) return replay.body;
    const id = command.target.groupId;
    let edited: ReturnType<typeof editedSplit>, evaluation: SplitEvaluation;
    try {
      const draft = reviewed(deps.store, id, command.payload);
      edited = editedSplit(draft.output, command.payload.edit, deliveryOrderInForce(readRounds(deps.store, id)));
      const stored = draft.plan as unknown as SplitPlanFile;
      const multi = multiDirOf(readRequirementGroup(deps.store, id)) !== null;
      if (multi && deps.resolveRepository === undefined) throw new ControlError("control-target-not-allowed");
      // The plan's own targetRepo, ccloopBin and runsDir: the edited plan differs from the reviewed one only by the edit.
      const evalDeps = { store: deps.store, resolveRepository: multi ? deps.resolveRepository! : () => stored.targetRepo, ccloopBin: stored.ccloopBin, roots: { runsRoot: stored.runsDir } };
      evaluation = await evaluateSplit(evalDeps as unknown as SingleCallPrepareDeps, judgedRun(deps.store, id, draft.draftNo), edited.output);
      if (!evaluation.ok) invalid(`draft-edit-invalid:${evaluation.reasons.join("; ")}`);
      // #379-381 review: an edit the re-validation undoes (a dropped path the task's goal names, which the split adds back
      // as a new file -- applyGoalPaths) leaves the reviewed draft's hash; it is refused as changing nothing rather than
      // written as a next draft that is the same split.
      if (evaluation.draftHash === command.payload.draftHash) throw new ControlError("no-op-command", "draft-edit-no-change");
    } catch (error) {
      return applyWebCommand<Result>(deps.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    }
    return applyWebCommand<Result>(deps.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: (context) => {
        // Checked again inside the transaction: the draft may have moved while the repository was read.
        const draft = reviewed(deps.store, id, command.payload);
        if (deps.store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1").get(id)) invalid("call-in-flight");
        writeDraft(deps.store, id, { ...readDraft(deps.store, id, draft.draftNo), state: "rejected", waiting: null, feedback: edited.note });
        writeDraft(deps.store, id, { draftNo: draft.draftNo + 1, state: "awaiting-review", autoRetry: 0, waiting: null, feedback: null, output: evaluation.output, plan: evaluation.plan as Record<string, unknown> | null,
          draftHash: evaluation.draftHash, reasons: evaluation.reasons, layers: evaluation.layers, implicitEdges: evaluation.implicitEdges, impliedPathsAdded: evaluation.impliedPathsAdded, reasonCode: null, calls: [] });
        return commandSuccess(context, { kind: "requirement-draft-edited", draftNo: draft.draftNo, nextDraftNo: draft.draftNo + 1, ...(edited.kept === undefined ? {} : { keptForDelivery: edited.kept }) });
      },
    }).body;
  } finally { release?.(); }
}
