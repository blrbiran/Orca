/**
 * The flow kernel's base (#644 R9-6): what the modules the kernel calls -- messages, rerun, feedback intake, effects,
 * rewind and the kinds -- read and write through, moved here from kernel.ts unchanged so they no longer import the
 * kernel back. The kernel's own operations (advance a run, apply an outcome, ...) reach them as `deps.kernel`
 * (`FlowKernel`, implemented once by kernel.ts's `flowKernel`). kernel.ts re-exports every name here.
 */
import { canonicalBytes, sha256Canonical } from "../control/canonicalJson.js";
import { readCanonicalRecord, writeCanonicalRecord } from "../control/snapshot.js";
import type { ControlStore } from "../control/store.js";
import { definitionHash, type SkillLock } from "./journal/fingerprint.js";
import { builtinKinds, type ExecutionBody, type FlowChildPort, type FlowRunBody, type KindContext, type KindDefinition, type KindOutcome, type KindRegistry, type LoadedRun } from "./kinds/registry.js";
import type { FlowCallPort } from "./callPort.js";
import type { FlowParentConfirmation } from "./parent.js";
import { FlowRefusal } from "./refusal.js";
import { appendExecution, getFlowRun, listExecutions, listHeads, listMessages, setFlowRunState, type ExecutionKey, type ExecutionRow, type ExecutionState } from "./store.js";
import type { FlowStep, FlowTemplate } from "./template/schema.js";
import { marksOf, suppressedSteps, type Mark } from "./marks.js";
import { activeOutputs, compose, type ExecutionOutput } from "./vault/compose.js";
import type { Vault } from "./vault/vault.js";

/**
 * The kernel's operations the modules under it call back (#644 R9-6). They take them from `deps.kernel` instead of
 * importing kernel.ts, which imports them: the one implementation is kernel.ts's `flowKernel`.
 */
export interface FlowKernel {
  advanceRun(deps: FlowDeps, flowRunId: string): Promise<void>;
  advanceWorkspace(deps: FlowDeps, run: LoadedRun, vault: Vault, key: ExecutionKey | null): Promise<void>;
  applyOutcome(deps: FlowDeps, run: LoadedRun, execution: ExecutionRow, from: ExecutionState, outcome: KindOutcome): Promise<void>;
  contextFor(deps: FlowDeps, run: LoadedRun, execution: ExecutionRow): KindContext;
  driftBeforeExecution(deps: FlowDeps, flowRunId: string): Promise<boolean>;
  recordRunError(deps: FlowDeps, flowRunId: string, message: string | null): void;
  resumeExecution(deps: FlowDeps, run: LoadedRun, execution: ExecutionRow): Promise<void>;
  settlePausedForStop(deps: FlowDeps, run: LoadedRun): Promise<void>;
  startQueued(deps: FlowDeps, run: LoadedRun, execution: ExecutionRow): Promise<void>;
}

export interface AgentCandidate { agent: string; model: string | null; tier: "low" | "mid" | "high" }
export interface RoleChoice { agent: string; model?: string }

export interface FlowDeps {
  store: ControlStore;
  now(): number;
  /** ORCA_VAULT_DIR and every other path redirect (Rule 17); never os.homedir() at a call site. */
  env: NodeJS.ProcessEnv;
  calls: FlowCallPort;
  /** The agents this machine can run, today's default selection first (src/control/agentSelection.ts). */
  agents(): AgentCandidate[];
  /** §12.3: `flows.roles` of the project and global settings layers (Task 12 supplies them; absent: none). */
  roleSettings?(projectId: string | null): { project?: Record<string, RoleChoice>; global?: Record<string, RoleChoice> };
  builtinRoot?: string;
  registry?: KindRegistry;
  runCommand?(command: string, cwd: string): Promise<{ exitCode: number; output: string }>;
  /** §6.2: the driver-backed child groups `work` steps run in (absent: a `work` step fails `work-port-unavailable`). */
  children?: FlowChildPort;
  /**
   * §6.2-§6.3: what the parent is confirmed with at start (the panel freezes the call profile and slot and the children's
   * profiles; a FlowRefusal refuses the start). Absent: confirmed with neither (a criterion's fake ports serve the run).
   */
  /** §7.4, §11.2: `flows.rerunReview` of a project; absent: read from the settings layers. */
  rerunReview?(projectId: string | null): "auto" | "review";
  /** `operatorId`: whose agent preferences the parent's calls take (the starting command's operator; else `by`). */
  confirmParent?(input: { flowRunId: string; groupId: string; projectId: string | null; by: string; operatorId: string }): Promise<FlowParentConfirmation>;
  /** The kernel's own operations, for the modules it calls (#644 R9-6): always kernel.ts's `flowKernel`. */
  kernel: FlowKernel;
}

let defaultRegistry: KindRegistry | null = null;
const registryOf = (deps: FlowDeps): KindRegistry => deps.registry ?? (defaultRegistry ??= builtinKinds());

export function loadRun(store: ControlStore, flowRunId: string): LoadedRun {
  const row = getFlowRun(store, flowRunId);
  if (row === null) throw new FlowRefusal("flow-run-not-found", flowRunId);
  const stored = JSON.parse(readCanonicalRecord(store, row.templateSha256)) as { template: FlowTemplate; assets: Record<string, string> };
  const body = row.body as FlowRunBody;
  return { row, template: stored.template, assets: stored.assets, params: body.params, body };
}

export function stepOf(run: LoadedRun, stepKey: string): FlowStep {
  const step = run.template.steps.find((s) => s.id === stepKey);
  if (step === undefined) throw new FlowRefusal("flow-step-not-found", stepKey);
  return step;
}

export const latestByStep = (executions: readonly ExecutionRow[]): Map<string, ExecutionRow> => {
  const out = new Map<string, ExecutionRow>();
  for (const e of executions) { const seen = out.get(e.stepKey); if (seen === undefined || seen.seq < e.seq) out.set(e.stepKey, e); }
  return out;
};

export function recordOfExecution(store: ControlStore, execution: ExecutionRow | undefined): unknown | null {
  if (execution === undefined || execution.outputKind !== "artifact" || execution.outputRef === null) return null;
  return JSON.parse(readCanonicalRecord(store, execution.outputRef));
}

export function vaultOf(run: LoadedRun): Vault | null {
  return run.body.vaultPath === null || run.body.dir === null ? null : { path: run.body.vaultPath, dir: run.body.dir };
}

/** Gaps spec §6: the run's standing marks and the steps whose active output is suppressed (marks.ts). */
export function markStateOf(store: ControlStore, flowRunId: string): { marks: Map<string, Mark>; suppressed: Set<string> } {
  const marks = marksOf(listMessages(store, flowRunId));
  return { marks, suppressed: suppressedSteps(marks, listExecutions(store, flowRunId)) };
}

/**
 * §5.3: the composition `stepKey` starts from -- the import plus every earlier step's active commit output, except a
 * suppressed one (gaps spec §6.2: later steps never see a skipped or deferred step's output, old or new).
 */
export async function compositionFor(store: ControlStore, run: LoadedRun, stepKey: string | null): Promise<{ vault: Vault; commit: string } | null> {
  const vault = vaultOf(run);
  if (vault === null || run.body.importCommit === null) return null;
  const commits: ExecutionOutput[] = listExecutions(store, run.row.id).filter((e) => e.outputKind === "commit" && e.outputRef !== null)
    .map((e) => ({ stepKey: e.stepKey, seq: e.seq, commit: e.outputRef!, parent: String((e.body as { parent?: string }).parent ?? e.baseCommit) }));
  // Record outputs (clarify, draft, check, review) are not in the workspace: only heads on commit outputs compose.
  const heads = Object.fromEntries(Object.entries(listHeads(store, run.row.id)).filter(([key, seq]) => commits.some((c) => c.stepKey === key && c.seq === seq)));
  const { suppressed } = markStateOf(store, run.row.id);
  const composed = await compose(vault, run.body.importCommit, activeOutputs(commits, heads, run.template.steps.map((s) => s.id), stepKey, suppressed));
  if ("conflict" in composed) throw new FlowRefusal("compose-conflict", composed.conflict);
  return { vault, commit: composed.commit };
}

export function kindFor(deps: FlowDeps, step: FlowStep): KindDefinition | undefined { return registryOf(deps).get(step.kind); }

export function writeRecord(store: ControlStore, groupId: string, record: unknown): string {
  const hash = sha256Canonical(record);
  writeCanonicalRecord(store, groupId, hash, canonicalBytes(record).toString("utf8"));
  return hash;
}

/** fp1's definition of a step (§6.4): its fields, prompt bytes, skill locks, checks, tools and kind version. */
export function definitionOf(deps: FlowDeps, run: LoadedRun, step: FlowStep, skillLocks: readonly SkillLock[]): string {
  const kind = kindFor(deps, step);
  const promptRel = "prompt" in step ? step.prompt : undefined;
  return definitionHash({
    step, promptBytes: promptRel === undefined ? "" : run.assets[promptRel] ?? "", skillLocks,
    checks: "acceptance" in step && step.acceptance !== undefined ? step.acceptance.checks.map((c) => c.run) : [],
    tools: "tools" in step ? step.tools ?? null : null, kindVersion: kind?.kindVersion ?? 0,
  });
}

export function appendQueued(deps: FlowDeps, run: LoadedRun, stepKey: string, seq: number, reasons: string[], extra: Record<string, unknown>, by: string, via: string, at: number, planNo: number | null = null): void {
  const step = stepOf(run, stepKey);
  const kind = kindFor(deps, step);
  appendExecution(deps.store, {
    flowRunId: run.row.id, stepKey, seq, kind: step.kind, kindVersion: kind?.kindVersion ?? 0, state: "queued",
    // A step with skills is defined again with their actual locks when it ran (§12.2 phase 1); until then none.
    definitionHash: definitionOf(deps, run, step, []),
    baseCommit: null, ranOn: null, fingerprint: null, outputKind: null, outputRef: null, outputHash: null, readSetHash: null, reasons, planNo, childGroupId: null,
    by, via, createdAt: at, updatedAt: at, body: { basis: {}, retries: 0, retryReason: null, feedback: [], calls: [], ...extra } satisfies ExecutionBody,
  });
  // A run that had finished has work again (a later answer or feedback): it is advanced again.
  if (getFlowRun(deps.store, run.row.id)?.state === "done") setFlowRunState(deps.store, run.row.id, "done", "running");
}

export const parallel = (a: FlowStep, b: FlowStep): boolean => a.parallelWith === b.id || b.parallelWith === a.id;

/**
 * §6.4, §7.2: the inputs an execution ran on -- the import, the params, and the active output of every earlier step
 * (template order). A `parallelWith` sibling is not an input (§6.5): it is recorded as it stands when the planner reads
 * it, so only its re-run (never its finishing later) makes this step a candidate.
 */
export function ranOnInputsOf(store: ControlStore, run: LoadedRun, stepKey: string): RanOnInputs {
  const heads = listHeads(store, run.row.id);
  const all = listExecutions(store, run.row.id);
  const index = run.template.steps.findIndex((s) => s.id === stepKey);
  const step = run.template.steps[index]!;
  // Gaps spec §6.2: a suppressed step is recorded as no output, so a later step that ran without it is a candidate once
  // it is filled and re-runs.
  const { suppressed } = markStateOf(store, run.row.id);
  const earlier = run.template.steps.slice(0, index).filter((s) => !parallel(s, step)).map((s) => {
    const active = suppressed.has(s.id) ? undefined : all.find((e) => e.stepKey === s.id && e.seq === heads[s.id]);
    // Gaps spec §7: with the output's `hints.equals` projection, so an equal projection is no change (the cutoff).
    const projection = active?.state === "done" ? (active.body as { projection?: string | null }).projection ?? null : null;
    return { stepKey: s.id, outputHash: active?.state === "done" ? active.outputHash : null, projection };
  });
  return { start: run.body.importCommit ?? "none", params: run.row.paramsSha256, earlier };
}
export interface RanOnInputs { start: string; params: string; earlier: Array<{ stepKey: string; outputHash: string | null; projection: string | null }> }
