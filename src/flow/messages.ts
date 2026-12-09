/**
 * Flow engine spec §8 (H15, P3; plan Task 11): the person's message stream. Every message is stored -- deduped by its
 * request id, a malformed one stored `rejected` with the reason -- and taken at a step boundary only: while any step of
 * the run is running nothing is consumed, so a message never interrupts a running step (R §3).
 *
 * - `feedback` on a step (or one of its executions) becomes the plan's `feedback` reason and the text of that step's
 *   revision prompt (rerun.ts plans the rest). Gaps spec §4: feedback on the run, or with an anchor, opens an intake
 *   (feedback/intake.ts) and is taken here only once the intake is `ready`, re-verified, with its location text.
 * - `edit` makes the person's value the step's new active output (by = the person): record fields over the active
 *   record, or files committed onto the active workspace output; the edited step is not re-run, later steps are planned.
 *   Gaps spec §9: an `edit` at a `round {stepKey, roundNo}` of a clarify step revises that round (kinds/clarify.ts); it
 *   makes no plan itself -- the revised step's consensus does.
 * - `command`: `stop`, `retry` (a failed step), `rewind` (rewind.ts), `repin {version}`; `pause`, `resume` and `note` are
 *   interventions taken mid-run (consumeInterventions, live transcript spec §10.5.1/§10.5.2). A command that does not hold
 *   at its boundary is stored `rejected` with the reason; `budget` is the human-only `flow-pool` verb's.
 * - Gaps spec §6: `skip`, `defer {effects?}` and `fill` on a step (marks.ts derives the marks from the applied ones). A
 *   skip/defer closes the step's open effect record (discarded by the person), follows its newest execution with a
 *   `skipped` one carrying `body.mark`, takes it out of a running plan that had not run it, and recomposes the flow head
 *   (the folder loses its output); `fill` makes a plan (trigger `fill`) with the step a candidate for reason `fill`.
 * - Gaps spec §8.3: `params {set: {<id>: value | null}}` on the run. Checked as at start when it arrives (an image read
 *   once and stored, params.ts; folder-relative values only; `null` unsets a param that is not required) and refused by
 *   name then; at its boundary the run's params and `params_sha256` move in one write and a plan is made (`params`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { z } from "zod";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, sha256Canonical } from "../control/canonicalJson.js";
import { writeCanonicalRecord } from "../control/snapshot.js";
import { ControlError } from "../control/errors.js";
import { operatorNoteSchema } from "../control/schema.js";
import { flowHandoffDeadline, type FlowStopMarker } from "../control/stopIntent.js";
import { ORCA_IDENTITY } from "../scheduler/gitExec.js";
import { outputHashOfCommit, outputHashOfRecord } from "./journal/fingerprint.js";
import { appendQueued, latestByStep, loadRun, recordOfExecution, stepOf, vaultOf, writeRecord, type FlowDeps } from "./kernelBase.js";
import { FlowRefusal } from "./refusal.js";
import type { ExecutionBody, FlowChildPort, FlowNoteIntent, FlowNoteStep, FlowPauseStep, LoadedRun, OperatorNoteEntry } from "./kinds/registry.js";
import { dropFromOpenPlan, makePlan } from "./rerun.js";
import { inFlowLane } from "./lane.js";
import { discardEffect } from "./effects.js";
import { holdableAfter, holdTargets, MARK_COMMANDS, MARKABLE_KINDS, marksOf } from "./marks.js";
import { applyRewind, EDIT_NO_LONGER_APPLIES, reapplyEdits, roundRevisionNoLongerApplies } from "./rewind.js";
import { reviseFlowRound, roundRevisionRefusal } from "./kinds/clarify.js";
import type { RevisionPayload } from "../control/clarifyChain.js";
import { hasAttachment } from "./feedback/attachments.js";
import { feedbackShapeRefusal, markPlanned, openIntake, takeReadyIntake, withdrawIntakes } from "./feedback/intake.js";
import {
  appendExecution, appendMessage, finishExecution, getEffect, getHead, getIntake, listExecutions, listMessages, setFlowRunParams, setFlowRunState, setFlowRunTemplate, setHead, setMessageState,
  updateFlowRunBody,
  type ExecutionRow, type MessageRow,
} from "./store.js";
import { applyParamsChange, paramsIdentity, resolveParamsChange, type ParamsChange } from "./params.js";
import { isInsidePath } from "./template/checklist.js";
import { loadBuiltin } from "./template/load.js";
import { changesBetween } from "./vault/copyBack.js";
import { vaultGit, type Vault } from "./vault/vault.js";

export type MessageTarget =
  | { kind: "run" }
  | { kind: "step"; stepKey: string }
  | { kind: "execution"; stepKey: string; seq: number }
  | { kind: "round"; stepKey: string; roundNo: number }
  | { kind: "effect"; recordId: string };
/**
 * `personAuthority` (gaps spec §6.3, Task 9 fix round): the control route established that a person with `flow-effect`'s
 * authority sent it (commandClient.ts). Recorded on a skip/defer/fill -- over anything the body says -- and required when
 * applying one that releases a held effect. Absent: no such authority.
 */
export interface FlowMessageInput { kind: "feedback" | "edit" | "command"; target: MessageTarget; body: Record<string, unknown>; by: string; via: string; requestId: string; personAuthority?: boolean; /** Live transcript spec §10.5.3: the routed principal may pause. */ pauseAuthority?: boolean }
/** Gaps spec §6.3: the reason a mark that would release a held external/irreversible effect without a person is rejected with. */
export const EFFECT_NEEDS_PERSON = "flow-effect-needs-person";
export interface AcceptResult { state: MessageRow["state"]; reason: string | null; seq: number; deduped: boolean }

/** Gaps spec §9: the body of an `edit` at a round, as `requirement-revise` carries it. */
const roundEditSchema = z.object({
  answers: z.array(z.union([
    z.object({ id: z.string().min(1), kind: z.literal("recommended") }).strict(),
    z.object({ id: z.string().min(1), kind: z.literal("text"), text: z.string().min(1) }).strict(),
  ])),
  glossaryDecisions: z.array(z.object({ id: z.string().min(1), accept: z.boolean() }).strict()),
  adrDecisions: z.array(z.object({ id: z.string().min(1), accept: z.boolean() }).strict()),
  reason: z.string().min(1).optional(), exclude: z.array(z.number().int().positive()).optional(),
}).strict();
/** The revision a stored round edit carries (checked when it arrived; a rewind's copy adds `reappliedFrom`). */
const revisionOf = (body: Record<string, unknown>, roundNo: number): RevisionPayload => {
  const { answers, glossaryDecisions, adrDecisions, reason, exclude } = body as z.infer<typeof roundEditSchema>;
  return { roundNo, answers, glossaryDecisions, adrDecisions, ...(reason === undefined ? {} : { reason }), ...(exclude === undefined ? {} : { exclude }) };
};

const COMMANDS = ["pause", "resume", "stop", "retry", "rewind", "repin", "skip", "defer", "fill", "params", "note"] as const;
/** Live transcript spec §10.5.1, §10.5.2: the commands taken mid-run by consumeInterventions, never at a boundary. */
const INTERVENTIONS: ReadonlySet<string> = new Set(["pause", "resume", "note"]);
const stepKeyOf = (target: MessageTarget): string | null => ("stepKey" in target ? target.stepKey : null);

/** Live transcript spec §10.5.2 (plan T5): a note's body; the schema's own bound is the note's 4096 UTF-8 bytes. */
const noteCommandSchema = z.object({ command: z.literal("note"), ...operatorNoteSchema.shape }).strict();
/**
 * Live transcript spec §10.5.2 (plan D9): the notes a boundary would deliver -- every `remaining-attempts` note plus
 * `next-attempt` notes not yet delivered to a continuation; a consumed note is done, whatever its scope.
 */
export function pendingNotes(entryNotes: OperatorNoteEntry[] | undefined): OperatorNoteEntry[] {
  return (entryNotes ?? []).filter((note) => note.consumedAt === undefined && (note.scope === "remaining-attempts" || note.deliveredTo === undefined));
}
/**
 * Live transcript spec §10.5.2 (plan D9): the joined text of the pending notes and, last, the note just accepted (its
 * seq is the newest). The scope is `remaining-attempts` when any joined note has it. An empty join is `{text: "",
 * scope: "next-attempt"}` -- one shape, never null.
 */
export function joinPendingNotes(notes: OperatorNoteEntry[], next?: { text: string; scope: OperatorNoteEntry["scope"] }): { text: string; scope: OperatorNoteEntry["scope"] } {
  const ordered = [...notes].sort((left, right) => left.seq - right.seq);
  return {
    text: [...ordered.map((note) => note.text), ...(next === undefined ? [] : [next.text])].join("\n"),
    scope: ordered.some((note) => note.scope === "remaining-attempts") || next?.scope === "remaining-attempts" ? "remaining-attempts" : "next-attempt",
  };
}
/** The wire field's bound is UTF-8 bytes, never JS string length (plan D9). */
export function noteBytes(text: string): number { return Buffer.byteLength(text, "utf8"); }

// #644 R9-6: moved here from kernel.ts, which imports them.
/**
 * The marker a pause placed on a step's child (live transcript spec §10.5.1, plan D4) -- or the note's, when the pause
 * took over the stop a note had already placed there.
 */
export const pauseMarker = (run: LoadedRun, step: FlowPauseStep): FlowStopMarker =>
  ({ flowRunId: run.row.id, stepKey: step.stepKey, seq: step.seq, reason: step.stop ?? "pause" });

/** D10: the notes this delivery settled, and the intent step it clears; the caller supplies the transaction. */
export function recordNoteDelivery(deps: FlowDeps, run: LoadedRun, execution: ExecutionRow, delivered: OperatorNoteEntry[], pendingRunId: string | null): void {
  const now = deps.now();
  if (delivered.length > 0) {
    const settled = new Set(delivered.map((note) => note.seq));
    const notes = ((execution.body as ExecutionBody).operatorNotes ?? []).map((note) => {
      if (!settled.has(note.seq) || note.scope !== "next-attempt") return note;
      // D10: a restartable child has no continuation to address the note to, so its next-attempt note is spent now.
      if (pendingRunId === null) return { ...note, consumedAt: new Date(now).toISOString() };
      return { ...note, deliveredTo: [...(note.deliveredTo ?? []), pendingRunId] };
    });
    finishExecution(deps.store, { flowRunId: run.row.id, stepKey: execution.stepKey, seq: execution.seq }, "running", "running", now, {
      body: { ...(execution.body as ExecutionBody), operatorNotes: notes },
    });
  }
  clearNoteStep(deps, run, execution.stepKey);
}

function clearNoteStep(deps: FlowDeps, run: LoadedRun, stepKey: string): void {
  updateFlowRunBody(deps.store, run.row.id, (current) => {
    const steps = (current.noteIntent as FlowNoteIntent | undefined)?.steps.filter((step) => step.stepKey !== stepKey) ?? [];
    if (steps.length === 0) {
      const { noteIntent: _done, ...rest } = current;
      return rest;
    }
    return { ...current, noteIntent: { steps } };
  });
}

/** True when the child has settled (landed or failed): it has no turn left for a stop, a resume or a note. */
export async function childSettled(children: FlowChildPort, childGroupId: string): Promise<boolean> {
  const status = await children.status(childGroupId);
  return status?.state === "landed" || status?.state === "failed";
}

/**
 * Live transcript spec §10.5.2: a note whose child settled before its boundary never reaches the agent. Its pending notes
 * are spent with the reason (`undelivered`, shown on the run view) and its intent step cleared, so the step settles as
 * any other; the caller supplies the transaction.
 */
export function dropUndeliveredNotes(deps: FlowDeps, run: LoadedRun, stepKey: string, execution: ExecutionRow | undefined, reason: string): void {
  const body = execution?.body as ExecutionBody | undefined;
  const pending = new Set(pendingNotes(body?.operatorNotes).map((note) => note.seq));
  if (execution !== undefined && pending.size > 0) {
    const at = new Date(deps.now()).toISOString();
    const notes = (body!.operatorNotes ?? []).map((note) => !pending.has(note.seq) ? note
      : { ...note, consumedAt: at, ...(note.deliveredTo === undefined ? { undelivered: reason } : {}) });
    finishExecution(deps.store, { flowRunId: run.row.id, stepKey, seq: execution.seq }, execution.state, execution.state, deps.now(), { body: { ...body!, operatorNotes: notes } });
  }
  clearNoteStep(deps, run, stepKey);
}

/** What can be told at once, before any boundary: the shape and that the target exists. */
function shapeRefusal(deps: FlowDeps, run: LoadedRun, input: FlowMessageInput): string | null {
  const { store, env } = deps;
  const target = input.target;
  // Gaps spec §9: a round takes only an edit (its revision); what the chain allows is checked again at the boundary.
  if (target.kind === "round") {
    if (input.kind !== "edit" || !run.template.steps.some((s) => s.id === target.stepKey)) return "flow-message-target-missing";
    const parsed = roundEditSchema.safeParse(input.body);
    if (!parsed.success) return `flow-message-invalid:${parsed.error.issues[0]?.path.join(".") || "body"}`;
    return roundRevisionRefusal(deps, run, target.stepKey, revisionOf(input.body, target.roundNo));
  }
  if (target.kind === "effect") {
    if (store.db.prepare("SELECT 1 FROM effect_records WHERE id=? AND flow_run_id=?").get(target.recordId, run.row.id) === undefined) return "flow-message-target-missing";
  }
  const stepKey = stepKeyOf(target);
  if (stepKey !== null && !run.template.steps.some((s) => s.id === stepKey)) return "flow-message-target-missing";
  if (target.kind === "execution" && !listExecutions(store, run.row.id).some((e) => e.stepKey === target.stepKey && e.seq === target.seq)) return "flow-message-target-missing";
  if (input.kind === "feedback") {
    if (typeof input.body.text !== "string" || input.body.text.trim() === "") return "flow-message-invalid:text";
    // Gaps spec §4.1, §4.8: run-level feedback opens an intake; anchors, attachments and a replacement are checked here.
    if (target.kind !== "run" && stepKey === null) return "flow-message-target-missing";
    const refusal = feedbackShapeRefusal(store, run.row.id, input.body, (id) => hasAttachment(env, id));
    if (refusal !== null) return refusal;
  }
  if (input.kind === "edit") {
    if (stepKey === null) return "flow-message-target-missing";
    const record = input.body.record, files = input.body.files;
    const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
    if ((record === undefined) === (files === undefined)) return "flow-message-invalid:edit needs record or files";
    if (record !== undefined && !isObject(record)) return "flow-message-invalid:record";
    if (files !== undefined && (!isObject(files) || Object.entries(files as object).some(([path, text]) => !isInsidePath(path) || typeof text !== "string"))) return "flow-message-invalid:files";
  }
  if (input.kind === "command") {
    const command = input.body.command;
    if (command === "budget") return "flow-command-budget:the pool is raised by flow-pool (human-only)";
    if (!COMMANDS.includes(command as never)) return `flow-command-unknown:${String(command)}`;
    if (command === "retry" && stepKey === null) return "flow-message-target-missing";
    if (command === "params") {
      if (target.kind !== "run") return "flow-message-target-missing";
      const set = input.body.set;
      if (Object.keys(input.body).some((key) => key !== "command" && key !== "set") || typeof set !== "object" || set === null || Array.isArray(set) || Object.keys(set).length === 0) return "flow-message-invalid:set";
    }
    // Live transcript spec §10.5.2 (plan D5): an unknown attempt timeout cannot make the deadline, so it refuses at accept.
    if (command === "pause" && run.row.state === "running") {
      for (const execution of listExecutions(store, run.row.id).filter((e) => e.state === "running" && e.kind === "work" && e.childGroupId !== null)) {
        const timeoutMs = deps.children?.attemptTimeoutMs(execution.childGroupId!) ?? null;
        if (timeoutMs === null || !(timeoutMs > 0)) return `flow-pause-timeout-unknown:${execution.stepKey}`;
      }
    }
    // Live transcript spec §10.5.2: a note is aimed at one step, and only a running work child can receive it.
    if (command === "note") {
      const parsed = noteCommandSchema.safeParse(input.body);
      if (!parsed.success) return `flow-message-invalid:${parsed.error.issues[0]?.path.join(".") || "body"}`;
      if (target.kind !== "step") return "flow-message-target-missing";
      const execution = listExecutions(store, run.row.id).find((e) => e.state === "running" && e.kind === "work" && e.stepKey === target.stepKey && e.childGroupId !== null);
      if (execution === undefined) return "flow-note-no-running-work";
      const covered = run.row.state === "paused" || run.body.pauseIntent?.steps.some((step) => step.stepKey === target.stepKey) === true;
      if (!covered) {
        const timeoutMs = deps.children?.attemptTimeoutMs(execution.childGroupId!) ?? null;
        if (timeoutMs === null || !(timeoutMs > 0)) return `flow-pause-timeout-unknown:${target.stepKey}`;
      }
      const joined = joinPendingNotes(pendingNotes((execution.body as ExecutionBody).operatorNotes), parsed.data);
      if (noteBytes(joined.text) > 4096) return "flow-note-too-large";
    }
    if (MARK_COMMANDS.has(String(command))) {
      if (stepKey === null) return "flow-message-target-missing";
      // Gaps spec §6.1: a clarify step takes consensus (or the run's `clarify: skip`), an ask step its answer or default.
      if (command !== "fill" && !MARKABLE_KINDS.has(run.template.steps.find((s) => s.id === stepKey)!.kind)) return `flow-step-not-skippable:${stepKey}`;
      const effects = input.body.effects;
      if (effects !== undefined) {
        if (command !== "defer" || typeof effects !== "object" || effects === null || Array.isArray(effects)) return "flow-message-invalid:effects";
        // §6.3: only the effect steps this defer would hold -- external/irreversible, after it, not its parallel sibling.
        const holdable = holdableAfter(run.template, stepKey);
        const bad = Object.entries(effects).find(([key, choice]) => !holdable.includes(key) || (choice !== "proceed" && choice !== "wait"));
        if (bad !== undefined) return `flow-message-invalid:effects:${bad[0]}`;
      }
    }
  }
  return null;
}

const isMark = (input: FlowMessageInput): boolean => input.kind === "command" && MARK_COMMANDS.has(String(input.body.command));

/**
 * Gaps spec §6.3 (Task 9 fix round, controller's ruling): a held external/irreversible effect is released only with person
 * authority -- a `defer` saying `proceed` for any step, and any skip/defer/fill that lifts a hold standing now (a skip
 * replacing the holding defer, a fill of it). Holds are counted whatever the effect step's own mark (fix round 2, N1:
 * marking the effect step first must not hide its hold). Checked here, when the mark is applied, from what the message
 * recorded; the socket tier is only the first gate. A mark that lifts no hold is open.
 */
function releaseRefusal(deps: FlowDeps, run: LoadedRun, message: MessageRow): FlowRefusal | null {
  const body = message.body as { personAuthority?: unknown; command?: unknown; effects?: unknown };
  if (body.personAuthority === true) return null;
  const messages = listMessages(deps.store, run.row.id).filter((m) => m.seq !== message.seq);
  const before = marksOf(messages);
  const after = marksOf([...messages, { ...message, state: "applied" }]);
  const heldAfter = holdTargets(run.template, after);
  const released = [...holdTargets(run.template, before)].filter((key) => !heldAfter.has(key));
  const proceed = body.command === "defer" && typeof body.effects === "object" && body.effects !== null
    ? Object.entries(body.effects).filter(([, choice]) => choice === "proceed").map(([key]) => key) : [];
  const steps = [...new Set([...proceed, ...released])];
  return steps.length === 0 ? null : new FlowRefusal(EFFECT_NEEDS_PERSON, steps.join(","));
}

/** §8.1: store the message, then take it if the run is at a boundary. */
export async function acceptMessage(deps: FlowDeps, flowRunId: string, input: FlowMessageInput): Promise<AcceptResult> {
  const run = loadRun(deps.store, flowRunId);
  let refusal = run.row.state === "stopped" ? "flow-run-stopped" : shapeRefusal(deps, run, input);
  // Gaps spec §8.3: a params change is checked now, as at start -- its images read once and stored -- and what it
  // resolved is kept with the message, so the boundary applies exactly what was checked.
  let resolved: ParamsChange | null = null;
  if (refusal === null && input.kind === "command" && input.body.command === "params") {
    try { resolved = resolveParamsChange(deps.env, run, input.body.set as Record<string, unknown>); }
    catch (error) { if (!(error instanceof FlowRefusal)) throw error; refusal = error.code; }
  }
  const at = deps.now();
  // Live transcript spec §10.5.3: the routed facts a pause, resume or note is judged by are recorded with it; other
  // commands keep only a mark's `personAuthority`.
  const command = input.kind === "command" ? input.body.command : undefined;
  const authority = command === "pause" ? { pauseAuthority: input.pauseAuthority === true }
    : command === "resume" || command === "note" ? { personAuthority: input.personAuthority === true } : {};
  const { row, deduped } = deps.store.transaction(() => {
    const appended = appendMessage(deps.store, {
      flowRunId, requestId: input.requestId, kind: input.kind, target: input.target.kind,
      body: { ...input.body, ...(resolved === null ? {} : { resolved }), ...(isMark(input) ? { personAuthority: input.personAuthority === true } : {}), ...authority, target: input.target },
      by: input.by, via: input.via, state: refusal === null ? "accepted" : "rejected", reason: refusal, at,
    });
    // Gaps spec §4.2: run-level or anchored feedback opens its intake with the message (and withdraws what it replaces).
    if (!appended.deduped && refusal === null) openIntake(deps.store, run, appended.row, at);
    return appended;
  });
  if (!deduped && refusal === null) {
    await inFlowLane(flowRunId, async () => {
      await consumeAtBoundary(deps, flowRunId);
      await deps.kernel.advanceRun(deps, flowRunId);
    });
  }
  const stored = listMessages(deps.store, flowRunId).find((m) => m.seq === row.seq)!;
  return { state: stored.state, reason: stored.reason, seq: stored.seq, deduped };
}

/**
 * Live transcript spec §10.5.1, §10.5.2: the mid-run lane. An accepted `pause`, `resume` or `note` is taken at any time,
 * in seq order, even while a step runs; every other command still waits for a boundary. Nothing here plans or recomposes.
 * True when anything was taken (applied or rejected).
 */
export async function consumeInterventions(deps: FlowDeps, flowRunId: string): Promise<boolean> {
  if (loadRun(deps.store, flowRunId).row.state === "stopped") return false;
  // Controller ruling (review 7753e97d, finding 7): a `stop` on a paused run is taken here too, at once.
  const paused = loadRun(deps.store, flowRunId).row.state === "paused";
  const pending = listMessages(deps.store, flowRunId).filter((m) => {
    if (m.state !== "accepted" || m.kind !== "command") return false;
    const command = String((m.body as { command?: unknown }).command);
    return INTERVENTIONS.has(command) || (paused && command === "stop");
  });
  for (const message of pending) {
    try {
      const run = loadRun(deps.store, flowRunId);
      if ((message.body as { command?: unknown }).command === "stop") {
        // A resume taken just before ran the run again: this stop waits for its boundary, as any stop of a running run.
        if (run.row.state !== "paused") continue;
        await deps.kernel.settlePausedForStop(deps, run);
        await applyCommand(deps, loadRun(deps.store, flowRunId), message, (message.body as { target: MessageTarget }).target);
      } else await applyIntervention(deps, run, message);
      deps.store.transaction(() => setMessageState(deps.store, flowRunId, message.seq, "accepted", "applied"));
    } catch (error) {
      if (!(error instanceof FlowRefusal)) throw error;
      deps.store.transaction(() => setMessageState(deps.store, flowRunId, message.seq, "accepted", "rejected", error.detail === "" ? error.code : `${error.code}:${error.detail}`));
    }
  }
  return pending.length > 0;
}

/** Live transcript spec §10.5.2 (plan D6): a step a note owes a boundary delivery; one already owing keeps its entry. */
const mergeNoteStep = (intent: FlowNoteIntent | undefined, step: FlowNoteStep): FlowNoteIntent =>
  intent === undefined ? { steps: [step] }
    : intent.steps.some((existing) => existing.stepKey === step.stepKey) ? intent : { steps: [...intent.steps, step] };

/**
 * §10.5.1 pause: record the intent, stop every running work child through the port and move the run to `paused`; the
 * execution stays `running`. With no running work child the run simply pauses. A failed stop is the run's error, not a
 * refusal of the pause: `settleStopIntents` retries it.
 *
 * §10.5.1 resume: only from `paused`, only with every child's stop complete (`resumable`); the batch resumes or the
 * message is rejected and the intent stays. Success clears the intent and moves the run back to `running`.
 */
async function applyIntervention(deps: FlowDeps, run: LoadedRun, message: MessageRow): Promise<void> {
  const body = message.body as { command?: unknown; pauseAuthority?: unknown; personAuthority?: unknown; text?: unknown; scope?: unknown; target?: unknown };
  if (body.command === "pause") {
    if (body.pauseAuthority !== true) throw new FlowRefusal("flow-command-needs-person", "pause");
    if (run.row.state !== "running") throw new FlowRefusal("flow-run-not-running", run.row.state);
    const running = listExecutions(deps.store, run.row.id).filter((e) => e.state === "running" && e.kind === "work" && e.childGroupId !== null);
    if (running.length === 0) {
      deps.store.transaction(() => setFlowRunState(deps.store, run.row.id, "running", "paused"));
      return;
    }
    const acceptedAt = new Date(deps.now()).toISOString();
    const noted = (run.body.noteIntent as FlowNoteIntent | undefined)?.steps ?? [];
    const steps: FlowPauseStep[] = running.map((execution) => {
      const timeoutMs = deps.children?.attemptTimeoutMs(execution.childGroupId!) ?? null;
      if (timeoutMs === null || !(timeoutMs > 0)) throw new FlowRefusal("flow-pause-timeout-unknown", execution.stepKey);
      // A note already stopping this child: the pause takes that stop over (one stop per child; the child refuses a
      // second), and its resume delivers the note.
      const note = noted.find((step) => step.stepKey === execution.stepKey && step.seq === execution.seq);
      if (note !== undefined) return { stepKey: note.stepKey, seq: note.seq, childGroupId: note.childGroupId, acceptedAt: note.acceptedAt, deadlineAt: note.deadlineAt, stop: "note" };
      return {
        stepKey: execution.stepKey, seq: execution.seq, childGroupId: execution.childGroupId!, acceptedAt,
        deadlineAt: flowHandoffDeadline(acceptedAt, timeoutMs),
      };
    });
    deps.store.transaction(() => {
      setFlowRunState(deps.store, run.row.id, "running", "paused");
      updateFlowRunBody(deps.store, run.row.id, (current) => {
        const { noteIntent, ...rest } = current as typeof current & { noteIntent?: FlowNoteIntent };
        const left = (noteIntent?.steps ?? []).filter((step) => !steps.some((paused) => paused.stop === "note" && paused.stepKey === step.stepKey));
        return { ...rest, ...(left.length === 0 ? {} : { noteIntent: { steps: left } }), pauseIntent: { messageSeq: message.seq, at: acceptedAt, steps } };
      });
    });
    // Idempotent per marker; outside the transaction because the port writes the child's own rows. `settleStopIntents`
    // retries a stop that failed, so the pause is not rejected for it.
    for (const step of steps) {
      try {
        deps.children!.stop(step.childGroupId, { acceptedAt: step.acceptedAt, deadlineAt: step.deadlineAt, flowStop: pauseMarker(run, step) });
      } catch (error) {
        if (!(error instanceof ControlError)) throw error;
        deps.kernel.recordRunError(deps, run.row.id, `flow-pause-stop-failed:${step.stepKey}:${error.code}`);
      }
    }
    return;
  }
  if (body.command === "note") {
    if (body.personAuthority !== true) throw new FlowRefusal("flow-command-needs-person", "note");
    const target = body.target as MessageTarget | undefined;
    if (target === undefined || target.kind !== "step") throw new FlowRefusal("flow-message-target-missing");
    const parsed = noteCommandSchema.safeParse({ command: "note", text: body.text, scope: body.scope });
    if (!parsed.success) throw new FlowRefusal(`flow-message-invalid:${parsed.error.issues[0]?.path.join(".") || "body"}`);
    const stepKey = target.stepKey;
    const execution = listExecutions(deps.store, run.row.id).find((e) => e.state === "running" && e.kind === "work" && e.stepKey === stepKey && e.childGroupId !== null);
    if (execution === undefined) throw new FlowRefusal("flow-note-no-running-work");
    // D9: two notes accepted at once each passed the shape check against the notes before them; the join is checked again here.
    if (noteBytes(joinPendingNotes(pendingNotes((execution.body as ExecutionBody).operatorNotes), parsed.data).text) > 4096) {
      throw new FlowRefusal("flow-note-too-large");
    }
    // A step a pause already covers records only: its pending stop's resume delivers the note (T6).
    const covered = run.row.state === "paused" || run.body.pauseIntent?.steps.some((step) => step.stepKey === stepKey) === true;
    const acceptedAt = new Date(deps.now()).toISOString();
    let deadlineAt: string | null = null;
    if (!covered) {
      const timeoutMs = deps.children?.attemptTimeoutMs(execution.childGroupId!) ?? null;
      if (timeoutMs === null || !(timeoutMs > 0)) throw new FlowRefusal("flow-pause-timeout-unknown", stepKey);
      deadlineAt = flowHandoffDeadline(acceptedAt, timeoutMs);
    }
    const notes = (execution.body as ExecutionBody).operatorNotes ?? [];
    deps.store.transaction(() => {
      finishExecution(deps.store, { flowRunId: run.row.id, stepKey, seq: execution.seq }, "running", "running", deps.now(), {
        body: { ...(execution.body as ExecutionBody), operatorNotes: [...notes, { seq: message.seq, by: message.by, at: acceptedAt, text: parsed.data.text, scope: parsed.data.scope }] },
      });
      if (!covered) updateFlowRunBody(deps.store, run.row.id, (current) => ({
        ...current,
        noteIntent: mergeNoteStep(current.noteIntent as FlowNoteIntent | undefined, { stepKey, seq: execution.seq, childGroupId: execution.childGroupId!, acceptedAt, deadlineAt: deadlineAt! }),
      }));
    });
    return;
  }
  if (body.command !== "resume") throw new FlowRefusal("flow-command-unknown", String(body.command));
  if (body.personAuthority !== true) throw new FlowRefusal("flow-command-needs-person", "resume");
  if (run.row.state !== "paused") throw new FlowRefusal("flow-run-not-paused", run.row.state);
  const intent = run.body.pauseIntent;
  if (intent === undefined) {
    deps.store.transaction(() => setFlowRunState(deps.store, run.row.id, "paused", "running"));
    return;
  }
  const children = deps.children;
  if (children === undefined) throw new FlowRefusal("flow-pause-stop-incomplete", "work-port-unavailable");
  // A child that settled (landed or failed) after the pause reached it has no turn to continue -- its run cannot be
  // resumed, ever. Its step leaves the batch, its notes are spent visibly, and settleRunning takes its result once the
  // run runs again; the stop it carries froze nothing.
  const live: FlowPauseStep[] = [];
  const settled: FlowPauseStep[] = [];
  for (const step of intent.steps) (await childSettled(children, step.childGroupId) ? settled : live).push(step);
  for (const step of live) {
    const state = children.stopState(step.childGroupId, pauseMarker(run, step));
    if (state.state !== "resumable") throw new FlowRefusal("flow-pause-stop-incomplete", `${step.stepKey}:${state.state === "not-complete" ? state.stopState : state.state}`);
  }
  // One batch: a refusal leaves the run paused with the intent in place (D8).
  // Live transcript spec §10.5.2: notes recorded during the pause travel on the resume, once.
  const pausedSteps = live.map((step) => {
    const execution = listExecutions(deps.store, run.row.id).find((e) => e.stepKey === step.stepKey && e.seq === step.seq);
    const delivered = pendingNotes((execution?.body as ExecutionBody | undefined)?.operatorNotes);
    const joined = delivered.length === 0 ? undefined : joinPendingNotes(delivered);
    return {
      execution, delivered,
      resume: { childGroupId: step.childGroupId, flowStop: pauseMarker(run, step), ...(joined === undefined ? {} : { operatorNote: joined }) },
    };
  });
  // The flow's bookkeeping commits with the lifted stops (the port's transaction): both or neither.
  const record = (resumed: Array<{ pendingRunId: string | null }>): void => {
    pausedSteps.forEach((entry, index) => {
      if (entry.execution !== undefined) recordNoteDelivery(deps, run, entry.execution, entry.delivered, resumed[index]?.pendingRunId ?? null);
    });
    for (const step of settled) {
      dropUndeliveredNotes(deps, run, step.stepKey, listExecutions(deps.store, run.row.id).find((e) => e.stepKey === step.stepKey && e.seq === step.seq), "child-settled");
    }
    updateFlowRunBody(deps.store, run.row.id, (current) => {
      const { pauseIntent: _done, ...rest } = current;
      const steps = (rest.noteIntent as FlowNoteIntent | undefined)?.steps.filter((step) => !intent.steps.some((paused) => paused.stepKey === step.stepKey)) ?? [];
      if (steps.length === 0) {
        const { noteIntent: _again, ...without } = rest;
        return without;
      }
      return { ...rest, noteIntent: { steps } };
    });
    setFlowRunState(deps.store, run.row.id, "paused", "running");
  };
  if (pausedSteps.length === 0) deps.store.transaction(() => record([]));
  else children.resume(pausedSteps.map((entry) => entry.resume), record);
}

/**
 * §8.2: at a boundary (no execution of the run is running) take every accepted message in order. Feedback and edits
 * (and a repin, a rewind) then make one plan. True when anything was taken.
 */
export async function consumeAtBoundary(deps: FlowDeps, flowRunId: string): Promise<boolean> {
  if (listExecutions(deps.store, flowRunId).some((e) => e.state === "running")) return false;
  // §8.3: edits a rewind queued again wait for their step's next output, then apply (or turn into feedback, taken below).
  let moved = await reapplyEdits(deps, loadRun(deps.store, flowRunId));
  const feedback: Record<string, string[]> = {};
  const edits: string[] = [];
  const fills: string[] = [];
  const taken: number[] = [];
  const paused = loadRun(deps.store, flowRunId).row.state === "paused";
  let recompose = false;
  let plan: { by: string; via: string; trigger: string } | null = null;
  // A rewind queues messages again; they are taken in the same round, so one plan carries everything.
  for (;;) {
    // Gaps spec §4.2: a feedback with an intake is taken only once the intake is `ready` (and not while the run is
    // paused: it plans nothing until the resume); until then only the intake waits.
    const pending = listMessages(deps.store, flowRunId).filter((m) => {
      if (m.state !== "accepted" || (m.body as { reapply?: unknown }).reapply !== undefined) return false;
      // Live transcript spec §10.5.1: a pause or resume is taken mid-run by consumeInterventions, exactly once.
      if (m.kind === "command" && INTERVENTIONS.has(String((m.body as { command?: unknown }).command))) return false;
      const intake = m.kind === "feedback" ? getIntake(deps.store, flowRunId, m.seq) : null;
      return intake === null || (intake.state === "ready" && !paused && !taken.includes(m.seq));
    });
    if (pending.length === 0) break;
    moved = true;
    for (const message of pending) {
      const target = (message.body as { target: MessageTarget }).target;
      try {
        const intake = message.kind === "feedback" ? getIntake(deps.store, flowRunId, message.seq) : null;
        if (intake !== null) {
          // §4.2: re-verified against the current composition first; a miss sends it back to needs-location.
          taken.push(message.seq);
          const ready = await takeReadyIntake(deps, loadRun(deps.store, flowRunId), intake);
          if (ready === null) continue;
          for (const key of ready.targets) feedback[key] = [...(feedback[key] ?? []), ready.text];
          plan = { by: message.by, via: message.via, trigger: "feedback" };
        } else if (message.kind === "edit" && target.kind === "round") {
          const reason = await applyRoundEdit(deps, loadRun(deps.store, flowRunId), message, target);
          deps.store.transaction(() => setMessageState(deps.store, flowRunId, message.seq, "accepted", "applied", reason));
          continue;
        } else if (message.kind === "feedback") {
          const key = stepKeyOf(target)!;
          feedback[key] = [...(feedback[key] ?? []), String((message.body as { text: string }).text)];
          plan = { by: message.by, via: message.via, trigger: "feedback" };
        } else if (message.kind === "edit") {
          await applyEdit(deps, loadRun(deps.store, flowRunId), message, target);
          edits.push(stepKeyOf(target)!);
          plan = { by: message.by, via: message.via, trigger: "edit" };
        } else {
          const replan = await applyCommand(deps, loadRun(deps.store, flowRunId), message, target);
          if (replan !== null) plan = { by: message.by, via: message.via, trigger: replan };
          if (replan === "fill") fills.push(stepKeyOf(target)!);
          if ((message.body as { command?: unknown }).command === "skip" || (message.body as { command?: unknown }).command === "defer") recompose = true;
        }
        deps.store.transaction(() => setMessageState(deps.store, flowRunId, message.seq, "accepted", "applied"));
      } catch (error) {
        if (!(error instanceof FlowRefusal)) throw error;
        deps.store.transaction(() => setMessageState(deps.store, flowRunId, message.seq, "accepted", "rejected", error.code));
      }
    }
  }
  // Gaps spec §6.2: the head is composed again without the suppressed output and copied back (only once the mark is
  // applied: the composition reads the applied messages), so the person's folder loses it too.
  const vault = recompose ? vaultOf(loadRun(deps.store, flowRunId)) : null;
  if (vault !== null) await deps.kernel.advanceWorkspace(deps, loadRun(deps.store, flowRunId), vault, null);
  if (plan !== null) {
    const planNo = await makePlan(deps, flowRunId, { ...plan, feedback, edits, fills });
    const planned = taken.filter((seq) => listMessages(deps.store, flowRunId).find((m) => m.seq === seq)?.state === "applied");
    if (planned.length > 0) markPlanned(deps, flowRunId, planned, planNo);
  }
  return moved;
}

/**
 * Gaps spec §9: an edit at a round, at its boundary. §4.2: one a rewind queued again that no longer applies (its round
 * is not on the chain it now meets) becomes feedback on its step, flagged red, as an edit that no longer applies does.
 */
async function applyRoundEdit(deps: FlowDeps, run: LoadedRun, message: MessageRow, target: Extract<MessageTarget, { kind: "round" }>): Promise<string | null> {
  const body = message.body as Record<string, unknown> & { reappliedFrom?: number };
  try {
    await reviseFlowRound(deps, run, target.stepKey, revisionOf(body, target.roundNo), message.by, message.via, message.seq);
    return null;
  } catch (error) {
    if (!(error instanceof FlowRefusal) || body.reappliedFrom === undefined || error.code === "revision-unchanged") throw error;
    roundRevisionNoLongerApplies(deps, run, message, target.stepKey, target.roundNo);
    return EDIT_NO_LONGER_APPLIES;
  }
}

/** A command at its boundary; returns the plan trigger it causes, if any. */
async function applyCommand(deps: FlowDeps, run: LoadedRun, message: MessageRow, target: MessageTarget): Promise<string | null> {
  const body = message.body as Record<string, unknown>;
  const state = run.row.state;
  const move = (from: string[], to: string): void => {
    if (!from.includes(state)) throw new FlowRefusal(`flow-run-not-${from.join("-or-")}`, state);
    deps.store.transaction(() => setFlowRunState(deps.store, run.row.id, state, to));
  };
  switch (body.command) {
    case "stop":
      move(["running", "paused", "done"], "stopped");
      deps.store.transaction(() => withdrawIntakes(deps.store, run.row.id, `run stopped by message ${message.seq}`, deps.now()));
      // A stopped run is never passed again, so the pump cannot clear the error it showed.
      deps.kernel.recordRunError(deps, run.row.id, null);
      return null;
    case "retry": {
      const stepKey = stepKeyOf(target)!;
      const latest = latestByStep(listExecutions(deps.store, run.row.id)).get(stepKey);
      if (latest?.state !== "failed") throw new FlowRefusal("flow-step-not-failed", stepKey);
      deps.store.transaction(() => appendQueued(deps, run, stepKey, latest.seq + 1, ["retry"], {}, message.by, message.via, deps.now()));
      return null;
    }
    case "repin": return repin(deps, run, body.version);
    case "rewind": return applyRewind(deps, run, message);
    case "skip": case "defer": {
      const refusal = releaseRefusal(deps, run, message);
      if (refusal !== null) throw refusal;
      markStep(deps, run, message, stepKeyOf(target)!, body.command);
      return null;
    }
    case "params": {
      // §8.3: the params and their identity move together (row and body, one write); `when` is read from them again.
      const change = body.resolved as ParamsChange;
      const next = applyParamsChange(run.params, run.body.images ?? {}, change);
      const { images: _old, ...rest } = run.body;
      deps.store.transaction(() => setFlowRunParams(deps.store, run.row.id, paramsIdentity(next.params, next.images), {
        ...rest, params: next.params, ...(Object.keys(next.images).length === 0 ? {} : { images: next.images }),
      }));
      return "params";
    }
    case "fill": {
      const stepKey = stepKeyOf(target)!;
      if (!marksOf(listMessages(deps.store, run.row.id)).has(stepKey)) throw new FlowRefusal("flow-step-not-marked", stepKey);
      const refusal = releaseRefusal(deps, run, message);
      if (refusal !== null) throw refusal;
      return "fill";
    }
    default: throw new FlowRefusal("flow-command-unknown", String(body.command));
  }
}

/**
 * Gaps spec §6.1: a skip or defer at its boundary. The step's open effect record (staged, or its confirm card) is
 * discarded by the person; its newest execution, whatever its state, is followed by a `skipped` one with `body.mark`
 * (which lets a run stopped at a failed step go on); a running plan that had not run it lets it go.
 */
function markStep(deps: FlowDeps, run: LoadedRun, message: MessageRow, stepKey: string, kind: "skip" | "defer"): void {
  stepOf(run, stepKey);
  const newest = latestByStep(listExecutions(deps.store, run.row.id)).get(stepKey);
  const recordId = (newest?.body as ExecutionBody | undefined)?.effectRecordId;
  if (newest !== undefined && typeof recordId === "string" && (newest.state === "staged" || newest.state === "needs-person") && getEffect(deps.store, recordId)?.state === "staged") {
    discardEffect(deps, recordId, message.by, message.via);
  }
  const at = deps.now();
  const seq = (newest?.seq ?? 0) + 1;
  deps.store.transaction(() => {
    appendQueued(deps, run, stepKey, seq, [kind], { mark: { kind, messageSeq: message.seq } }, message.by, message.via, at);
    finishExecution(deps.store, { flowRunId: run.row.id, stepKey, seq }, "queued", "skipped", at);
    dropFromOpenPlan(deps.store, run.row.id, stepKey);
  });
}

/** §8.1 `repin {version}`: the run moves to that version of its template; steps whose definition changed are candidates. */
async function repin(deps: FlowDeps, run: LoadedRun, version: unknown): Promise<string> {
  const id = /^builtin\/([a-z0-9][a-z0-9-]*)/.exec(run.body.templateRef)?.[1];
  if (id === undefined || typeof version !== "number") throw new FlowRefusal("flow-template-invalid", "repin needs a built-in template and a version");
  let loaded: ReturnType<typeof loadBuiltin>;
  try { loaded = loadBuiltin(id, deps.builtinRoot); } catch (error) { throw new FlowRefusal("flow-template-invalid", (error as Error).message); }
  if (loaded.template.version !== version) throw new FlowRefusal("flow-template-invalid", `builtin/${id} is at version ${String(loaded.template.version)}, not ${version}`);
  const paths = new Set<string>();
  for (const step of loaded.template.steps) {
    if ("prompt" in step && step.prompt !== undefined) paths.add(step.prompt);
    if (step.kind === "clarify" && step.background !== undefined) paths.add(step.background);
    if (step.kind === "review" && step.rubric !== undefined) paths.add(step.rubric);
  }
  const stored = { template: loaded.template, assets: Object.fromEntries([...paths].sort().map((rel) => [rel, loaded.assets.read(rel)])) };
  const hash = sha256Canonical(stored);
  deps.store.transaction(() => {
    writeCanonicalRecord(deps.store, run.row.groupId, hash, canonicalBytes(stored).toString("utf8"));
    setFlowRunTemplate(deps.store, run.row.id, hash, { ...run.body, templateRef: `builtin/${id}@${version}` });
  });
  return "repin";
}

/** Files written onto `onto` as one commit (the person's edit). */
export async function commitFiles(vault: Vault, onto: string, files: Record<string, string>, message: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-flow-edit-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await vaultGit(vault, ["read-tree", onto], { env });
    for (const [path, text] of Object.entries(files)) {
      const blob = (await vaultGit(vault, ["hash-object", "-w", "--stdin"], { input: text })).trim();
      await vaultGit(vault, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
    }
    const tree = (await vaultGit(vault, ["write-tree"], { env })).trim();
    return (await vaultGit(vault, [...ORCA_IDENTITY, "commit-tree", tree, "-p", onto, "-m", message])).trim();
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/**
 * §8.1 edit: the person's value becomes a new execution of the step, done, by the person, and its head. It ran on what
 * the edited output ran on (same definition, same inputs); for files its change is taken against the step's own parent
 * (the composition replaces the step's output with it, §5.3), and the folder gets it by copy-back.
 */
export async function applyEdit(deps: FlowDeps, run: LoadedRun, message: Pick<MessageRow, "seq" | "by" | "via" | "body">, target: MessageTarget, onto?: ExecutionRow): Promise<ExecutionRow> {
  const stepKey = stepKeyOf(target)!;
  stepOf(run, stepKey);
  const all = listExecutions(deps.store, run.row.id);
  const headSeq = getHead(deps.store, run.row.id, stepKey);
  const active = onto ?? all.find((e) => e.stepKey === stepKey && e.seq === headSeq);
  if (active === undefined || active.state !== "done") throw new FlowRefusal("flow-message-target-missing", `${stepKey} has no active output to edit`);
  const seq = Math.max(...all.filter((e) => e.stepKey === stepKey).map((e) => e.seq)) + 1;
  const body = message.body as { record?: Record<string, unknown>; files?: Record<string, string> };
  // Review M3: refused by name (the stored message is then `rejected`), never a TypeError through the boundary.
  if (body.record === undefined && body.files === undefined) throw new FlowRefusal("flow-message-invalid", "edit needs record or files");
  const activeBody = active.body as ExecutionBody;
  const at = deps.now();
  const common = {
    flowRunId: run.row.id, stepKey, seq, kind: active.kind, kindVersion: active.kindVersion, state: "done" as const, definitionHash: active.definitionHash,
    ranOn: active.ranOn, fingerprint: active.fingerprint, readSetHash: null, reasons: ["edit"], planNo: null, childGroupId: null,
    by: message.by, via: message.via, createdAt: at, updatedAt: at,
  };
  const editBody = { basis: activeBody.basis, ranOnInputs: activeBody.ranOnInputs, retries: 0, retryReason: null, feedback: [], edit: { message: message.seq, onto: active.seq } };
  let row: ExecutionRow;
  if (body.record !== undefined) {
    if (active.outputKind !== "artifact") throw new FlowRefusal("flow-message-invalid", `${stepKey}'s output is not a record`);
    const record = { ...(recordOfExecution(deps.store, active) as Record<string, unknown>), ...body.record };
    row = deps.store.transaction(() => {
      const hash = writeRecord(deps.store, run.row.groupId, record);
      const inserted: ExecutionRow = { ...common, baseCommit: active.baseCommit, outputKind: "artifact", outputRef: hash, outputHash: outputHashOfRecord(hash), body: { ...editBody, fields: body.record } };
      appendExecution(deps.store, inserted);
      setHead(deps.store, run.row.id, stepKey, headSeq, seq);
      return inserted;
    });
    return row;
  }
  const vault = vaultOf(run);
  if (active.outputKind !== "commit" || vault === null) throw new FlowRefusal("flow-message-invalid", `${stepKey}'s output is not a workspace commit`);
  const parent = String(activeBody.parent ?? active.baseCommit);
  const commit = await commitFiles(vault, active.outputRef!, body.files!, `orca: person edit of ${stepKey} by ${message.by}`);
  const changes = await changesBetween(vault, parent, commit);
  row = deps.store.transaction(() => {
    const inserted: ExecutionRow = {
      ...common, baseCommit: active.baseCommit, outputKind: "commit", outputRef: commit,
      outputHash: outputHashOfCommit(changes.map((c) => ({ path: c.path, blob: c.newBlob }))), body: { ...editBody, parent, files: Object.keys(body.files!).sort() },
    };
    appendExecution(deps.store, inserted);
    setHead(deps.store, run.row.id, stepKey, headSeq, seq);
    return inserted;
  });
  await deps.kernel.advanceWorkspace(deps, run, vault, { flowRunId: run.row.id, stepKey, seq });
  return row;
}
