import type { BudgetAmount } from "./tokenPolicy.js";
import { writeGroupBodyInTransaction } from "./groupWrites.js";
import { hasTokenPolicy } from "./fundedAllowance.js";
import { requirementHost } from "./clarifyHost.js";
import { createHash } from "node:crypto";
import { readGroupAgentOverrides } from "./agentFreeze.js";
import { readAgentPreferences } from "./agentPreferences.js";
import { estimatorAgentUnselected, soleInstalledAgent } from "./agentSelection.js";
import { applyWebCommand, preflightWebCommand } from "./commandLedger.js";
import { canonicalBytes, sha256Canonical } from "./canonicalJson.js";
import { dimensions } from "./commands.js";
import { ControlError } from "./errors.js";
import type { DirProjectOf } from "./dirGroup.js";
import { DirFolderMissing, freezeDirWorkspace, type FrozenDirWorkspace } from "./dirWorkspace.js";
import { freezeMultiDir, dirTargetRepoId, multiDirOf, type FrozenMultiDir, type MultiDirProjectOf } from "./multiGroup.js";
import { readIntegrationDefault } from "./integrationScheme.js";
import { initialLanding, type LandingScheme } from "./multiLandingRecord.js";
import { blockedOnRequirementAgent, catalogMissText, estimatorCompatibility, estimatorSettings, selectorMissOf } from "./estimatorCompatibility.js";
import { singleCallOutputBound } from "./estimator.js";
import {
  estimatorSlotFor, normalizeControlPlan, writeImportedPlan, type AsyncImportDeps, type ImportDefaults, type ImportDeps, type PreparedEstimatorSlot,
} from "./planImport.js";
import type { ExecutionProfileRouter, FrozenProfile } from "./profiles.js";
import { activeChain, chainRounds, reviseRound } from "./clarifyChain.js";
import { routedAttributionFor } from "./commandClient.js";
import { renderRequirementDocument } from "./requirementDocument.js";
import { deliveryProblems } from "./requirementDelivery.js";
import { compareIdeaCodeShapes } from "./ideaCodeShapes.js";
import { blocksAcceptance } from "../shared/ideaShapeBlocking.js";
import { fullSuiteCommand } from "./fullSuite.js";
import {
  clarifyLimits, insertClarifyingGroup, latestDraft, latestRound, newDraft, newRound, queueRequirementCall, readDraft, readRequirementGroup, readRounds, saveRequirementGroup,
  writeDraft, writeRound,
} from "./requirementRecords.js";
import { writeCanonicalRecord } from "./snapshot.js";
import { schedulerControlPlanSourceOf } from "../scheduler/planFile.js";
import { expandMultiSplitDraft, orderWrites, type SplitPlanFile } from "./requirementSplit.js";
import { requirementDraftHash } from "./requirementDraftHash.js";
import { REQUIREMENT_CALL_GRANT, REQUIREMENT_LIMIT_DEFAULT, type MultiSplitOutput, type SplitOutput } from "./requirementSchemas.js";
import { commandSuccess, readRunBody, readStopIntent, saveRunBody } from "./stopIntent.js";
import { interruptRequirementCall } from "./requirementCalls.js";
import type { ControlStore } from "./store.js";
import type { AdmissionGate } from "./admissionGate.js";
import type { CommandLookupV1, RawAuthorityCommandV1 } from "./webProtocol.js";

export type RequirementOpenCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-open" }>;
export type RequirementAnswerCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-answer" }>;
export type RequirementConsensusCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-consensus" }>;
export type RequirementDraftFeedbackCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-draft-feedback" }>;
export type RequirementDraftAcceptCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-draft-accept" }>;
export type RequirementClarifyMoreCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-clarify-more" }>;
export type RequirementClassifyCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-classify" }>;
export type RequirementReviseCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-revise" }>;
export type RequirementSetAgentCommand = Extract<RawAuthorityCommandV1, { verb: "requirement-set-agent" }>;
type Result = CommandLookupV1["body"];
export interface RequirementCommandDeps {
  store: ControlStore; admissionGate?: AdmissionGate; profileRouter: ExecutionProfileRouter; defaults: () => ImportDefaults | null;
  knownRepository?: (repoId: string) => boolean; now?: () => Date;
  /** Dir-requirements spec §5.1: the registered `dir` project a repo id names; absent, every project is a repository. */
  dirProjectOf?: DirProjectOf;
  /** Multi-directory projects spec §5.2: the members of the multi-dir project a repo id names, or null. */
  multiDirProjectOf?: MultiDirProjectOf;
}
type EffectiveOpenPayload = { groupId: string; repoId: string; idea: string; limit: BudgetAmount; agent: Record<string, unknown> | null; contentLanguage: "en" | "zh" };

const nowOf = (deps: { now?: () => Date }) => (deps.now ?? (() => new Date()))();
const invalid = (detail: string): never => { throw new ControlError("group-state-invalid", detail); };
/**
 * Tester follow-up B T3 (#231): how a given id list differs from the round's, as `<kind>:missing=…;extra=…;duplicate=…`
 * (empty parts left out), or null when it covers every id exactly once.
 */
function idMismatch(kind: string, given: readonly string[], expected: readonly string[]): string | null {
  const missing = expected.filter((id) => !given.includes(id));
  const extra = [...new Set(given.filter((id) => !expected.includes(id)))];
  const duplicate = [...new Set(given.filter((id, at) => given.indexOf(id) !== at))];
  const parts = Object.entries({ missing, extra, duplicate }).filter(([, ids]) => ids.length > 0).map(([name, ids]) => `${name}=${ids.join(",")}`);
  return parts.length === 0 ? null : `${kind}:${parts.join(";")}`;
}
function admitted<T>(deps: { admissionGate?: AdmissionGate }, action: () => T): T {
  const release = deps.admissionGate?.enter();
  try { return action(); } finally { release?.(); }
}
function clarifying(store: ControlStore, groupId: string) {
  const group = readRequirementGroup(store, groupId);
  if (group.status !== "clarifying") invalid("not-clarifying");
  return group;
}
/**
 * Final review finding 5: a stopped group, or one with a stop still open, takes no answer, consensus or feedback -- each
 * would queue a call the stop holds -- as accept refuses it (controller ruling (b) below). recovery-retry lifts the stop.
 */
function notStopped(store: ControlStore, group: { groupId: string; stopped: boolean }): void {
  if (group.stopped || readStopIntent(store, group.groupId) !== null) throw new ControlError("group-stopped");
}

/** Spec §11.1 item 1 (DR7, DR13, DR24): the agent is resolved outside the transaction and frozen inside it. */
export async function applyRequirementOpen(deps: RequirementCommandDeps, command: RequirementOpenCommand): Promise<Result> {
  // The admission gate is held across the probe's await, as createEstimate holds it (webService.ts).
  const release = deps.admissionGate?.enter();
  try {
    const replay = preflightWebCommand<Result>(deps.store, command);
    if (replay) return replay.body;
    let profile: FrozenProfile, slot: PreparedEstimatorSlot, estimateMode: "strict" | "soft";
    let dirWorkspace: FrozenDirWorkspace | undefined;
    let multiDir: FrozenMultiDir | undefined;
    let picked = command.payload.agent;
    try {
      // Multi-directory projects spec §5.2: a multi-dir project's list is frozen now, from realpaths (a read, no vault yet).
      // A multi group carries no single-folder `dirWorkspace`.
      const multiProject = deps.multiDirProjectOf?.(command.payload.repoId) ?? null;
      if (multiProject !== null) multiDir = freezeMultiDir(command.payload.repoId, multiProject.dirs);
      // Dir-requirements spec §5.1: on a `dir` project the folder is frozen now (a realpath: a read, no vault yet).
      else {
        const dirProject = deps.dirProjectOf?.(command.payload.repoId) ?? null;
        if (dirProject !== null) {
          try { dirWorkspace = await freezeDirWorkspace(dirProject.path); }
          catch (error) { throw error instanceof DirFolderMissing ? new ControlError("dir-folder-missing", error.message) : error; }
        }
      }
      const defaults = deps.defaults();
      if (!defaults?.estimatorProfileId || !defaults.estimatorProfileHash) throw new ControlError("control-estimator-unconfigured");
      estimateMode = defaults.estimateMode;
      profile = deps.profileRouter.resolve("budget-estimate", defaults.estimatorProfileId, defaults.estimatorProfileHash);
      // #246 (human: 「#246 => 同意」): no agent named and no layer naming one, with exactly one installation, is that one,
      // recorded as if named so the requirement's later calls resolve it alike.
      const prefs = readAgentPreferences(deps.store, command.actorId).preferences;
      if (command.payload.agent === undefined && estimatorAgentUnselected(prefs)) {
        let installed: string[] = [];
        try { installed = (await profile.port.listAgents()).installations.map((installation) => installation.id); }
        catch { /* the table cannot be read: nothing is picked, and agent-unselected stands as before */ }
        const sole = soleInstalledAgent(prefs, installed);
        if (sole !== undefined) picked = { agent: sole };
      }
      slot = await estimatorSlotFor({ store: deps.store, profileRouter: deps.profileRouter }, command.actorId, picked === undefined ? {} : { estimator: picked }, profile);
    } catch (error) {
      return applyWebCommand<Result>(deps.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    }
    // Issue #236: the selector this requirement would freeze, against the installation's read catalog.
    const miss = slot.outcome.kind === "frozen" ? await selectorMissOf(profile.port, slot.outcome.slot.selection) : null;
    const now = nowOf(deps);
    return applyWebCommand<Result>(deps.store, {
      rawCommand: command,
      expand: () => ({ ...command, schema: "orca-authority-command-v1", payload: {
        groupId: command.payload.groupId, repoId: command.payload.repoId, idea: command.payload.idea,
        limit: command.payload.limit ?? { ...REQUIREMENT_LIMIT_DEFAULT }, agent: picked ?? null, contentLanguage: command.payload.contentLanguage ?? "en",
      } }),
      apply: (context) => {
        const payload = context.effectiveCommand.payload as EffectiveOpenPayload;
        // Issue #211: a limit below one call's grant makes a group that can never make its first call; it used to
        // park at requirement-budget-exhausted with used=0, which reads as "spent". Refuse it by name at the door.
        const below = (["tokens", "activeMs", "attempts", "sessions"] as const)
          .filter((dimension) => payload.limit[dimension] !== null && payload.limit[dimension] < REQUIREMENT_CALL_GRANT[dimension])
          .map((dimension) => `${dimension}:${REQUIREMENT_CALL_GRANT[dimension]}`);
        if (below.length > 0) throw new ControlError("requirement-limit-too-low", below.join(","));
        if (!(deps.knownRepository?.(payload.repoId) ?? false)) throw new ControlError("group-project-binding-required");
        if (deps.store.db.prepare("SELECT id FROM groups WHERE id=?").get(payload.groupId)) throw new ControlError("group-already-exists");
        // Issue #73: ccloop's stderr from a failed probe follows its code, as `<code>: <detail>` (web/src/ccloopCodes.ts).
        const probeDetail = slot.observation.probeFailureDetail;
        if (slot.outcome.kind !== "frozen") throw new ControlError("agent-selection-rejected", `estimator:${slot.outcome.code}${probeDetail === undefined ? "" : `: ${probeDetail}`}`);
        const preflight = estimatorSettings(profile); // #381: read at open/set-agent and frozen as maxOutputTokens
        if (!preflight) throw new ControlError("control-estimator-unconfigured");
        // Issue #236: ccloop runs a codex single call only for an exact catalog selector, so one the catalog does not list is
        // refused here, with the selectors it does list -- before the capability codes the miss implies.
        if (miss !== null) throw new ControlError("agent-selection-invalid", catalogMissText(miss));
        const compatibility = estimatorCompatibility(slot.observation, estimateMode);
        if (!compatibility.compatible) throw new ControlError("agent-selection-rejected", `estimator:${compatibility.reasonCodes.join(",")}`);
        const requirementId = sha256Canonical({ groupId: payload.groupId, commandId: command.commandId }).slice(0, 32);
        insertClarifyingGroup(deps.store, {
          groupId: payload.groupId, repoId: payload.repoId, idea: payload.idea, limit: payload.limit, contentLanguage: payload.contentLanguage,
          createdOn: now.toISOString().slice(0, 10), requirementId, profile: { profileId: profile.snapshot.profile.profileId, profileHash: profile.profileHash },
          agentSlot: slot.outcome.slot, agentOverrides: payload.agent === null ? {} : { estimator: payload.agent }, maxOutputTokens: singleCallOutputBound(preflight.maxOutputTokens, slot.observation.resolution),
          ...(dirWorkspace === undefined ? {} : { dirWorkspace }),
          ...(multiDir === undefined ? {} : { multiDir }),
        });
        writeRound(deps.store, payload.groupId, newRound(1));
        const wakeId = queueRequirementCall(deps.store, payload.groupId, `open-${context.nextCommandRevision}`);
        return commandSuccess(context, { kind: "requirement-opened", groupId: payload.groupId, requirementId, roundNo: 1, wakeId }, 201);
      },
    }).body;
  } finally { release?.(); }
}

/**
 * Issue #236: a requirement call blocked because its frozen agent cannot run it (blockedOnRequirementAgent). Such a call
 * never reached a provider, so requirement-set-agent may close it and restart it.
 */
function blockedOnAgent(run: { state: string; drive?: { blockedAt: string | null; blockedReason: string | null } }): boolean {
  const drive = run.drive;
  if (run.state !== "blocked" || drive === undefined) return false;
  return blockedOnRequirementAgent(drive.blockedAt, drive.blockedReason);
}

/**
 * Issue #236: the person (or an agent, as every requirement verb) re-selects a clarifying requirement's agent. The slot is
 * resolved and checked exactly as requirement-open checks it -- against the requirement's own frozen profile -- and frozen
 * in its place (new selection, new configHash, output bound recomputed), and the estimator override is replaced, so an
 * accepted draft seeds the worker default with it. A call blocked on its agent (blockedOnAgent) is closed as never
 * started -- its grant given back, its round or draft interrupted with the call recorded -- and drafted again on the new
 * slot, as recovery-retry would: rounds already answered stay as they are. Any other call in flight is refused.
 */
export async function applyRequirementSetAgent(deps: RequirementCommandDeps, command: RequirementSetAgentCommand): Promise<Result> {
  const release = deps.admissionGate?.enter();
  try {
    const replay = preflightWebCommand<Result>(deps.store, command);
    if (replay) return replay.body;
    const id = command.target.groupId;
    let profile: FrozenProfile, slot: PreparedEstimatorSlot, miss: { model: string; listed: string[] } | null;
    try {
      const binding = clarifying(deps.store, id).requirement.profile;
      profile = deps.profileRouter.resolve("budget-estimate", binding.profileId, binding.profileHash);
      slot = await estimatorSlotFor({ store: deps.store, profileRouter: deps.profileRouter }, command.actorId, { estimator: command.payload.agent }, profile);
      miss = slot.outcome.kind === "frozen" ? await selectorMissOf(profile.port, slot.outcome.slot.selection) : null;
    } catch (error) {
      return applyWebCommand<Result>(deps.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    }
    return applyWebCommand<Result>(deps.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: (context) => {
        const store = deps.store;
        notStopped(store, clarifying(store, id));
        const probeDetail = slot.observation.probeFailureDetail;
        if (slot.outcome.kind !== "frozen") throw new ControlError("agent-selection-rejected", `estimator:${slot.outcome.code}${probeDetail === undefined ? "" : `: ${probeDetail}`}`);
        const preflight = estimatorSettings(profile); // #381: read at open/set-agent and frozen as maxOutputTokens
        if (!preflight) throw new ControlError("control-estimator-unconfigured");
        if (miss !== null) throw new ControlError("agent-selection-invalid", catalogMissText(miss));
        const compatibility = estimatorCompatibility(slot.observation, deps.defaults()?.estimateMode ?? "soft");
        if (!compatibility.compatible) throw new ControlError("agent-selection-rejected", `estimator:${compatibility.reasonCodes.join(",")}`);
        const frozen = slot.outcome.slot;
        const active = store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1").all(id).map((row) => readRunBody(store, String(row.id)));
        if (active.length > 1 || (active.length === 1 && !blockedOnAgent(active[0] as never))) invalid("call-in-flight");
        const blocked = active[0] ?? null;
        const before = readRequirementGroup(store, id);
        const overrides = { ...readGroupAgentOverrides(before), estimator: command.payload.agent };
        if (blocked === null && canonicalBytes(before.requirement.agentSlot).equals(canonicalBytes(frozen)) && canonicalBytes(before.agentOverrides ?? {}).equals(canonicalBytes(overrides))) {
          throw new ControlError("no-op-command");
        }
        let restarted: { roundNo: number } | { draftNo: number } | null = null;
        if (blocked !== null) {
          // The call never reached a provider: closed as a no-start (as a stop's restartable settlement closes one), its
          // grant back on the clarifying ledger and the call recorded on its round or draft as interrupted.
          const settled = { ...blocked, state: "settled-restartable", failureCode: "agent-reselected" };
          saveRunBody(store, settled as never, false);
          interruptRequirementCall(store, id, settled as never);
          const group = readRequirementGroup(store, id);
          if (group.requirement.consensus === null) {
            const round = latestRound(store, id);
            if (round !== null && round.state === "interrupted") {
              writeRound(store, id, { ...round, state: "drafting", retries: 0, lastInvalidReason: null, reasonCode: null, waiting: null });
              restarted = { roundNo: round.roundNo };
            }
          } else {
            const draft = latestDraft(store, id);
            if (draft !== null && draft.state === "interrupted") {
              writeDraft(store, id, newDraft(draft.draftNo + 1, 0));
              restarted = { draftNo: draft.draftNo + 1 };
            }
          }
        }
        const group = readRequirementGroup(store, id);
        // Tester #604: keep the slot being replaced, so the calls that ran on it stay readable as its history.
        const replaced = canonicalBytes(group.requirement.agentSlot).equals(canonicalBytes(frozen)) ? [] : [group.requirement.agentSlot];
        const priorAgentSlots = [...(group.requirement.priorAgentSlots ?? []), ...replaced];
        group.requirement = { ...group.requirement, agentSlot: frozen, ...(priorAgentSlots.length === 0 ? {} : { priorAgentSlots }),
          maxOutputTokens: singleCallOutputBound(preflight.maxOutputTokens, slot.observation.resolution) };
        group.agentOverrides = overrides;
        saveRequirementGroup(store, group);
        const wakeId = restarted === null ? null : queueRequirementCall(store, id, `set-agent-${context.nextCommandRevision}`);
        return commandSuccess(context, { kind: "requirement-agent-set", selection: frozen.selection, configHash: frozen.configHash,
          restarted: restarted === null || wakeId === null ? null : { ...restarted, wakeId } });
      },
    }).body;
  } finally { release?.(); }
}

/** Spec §11.1 item 2 (DR10, DR11): every question answered, every proposal decided; the next round only while the frontier is open. */
export function applyRequirementAnswer(deps: RequirementCommandDeps, command: RequirementAnswerCommand): Result {
  return admitted(deps, () => applyWebCommand<Result>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const id = command.target.groupId, payload = command.payload;
      const group = clarifying(deps.store, id);
      notStopped(deps.store, group);
      // After consensus the latest round is never awaiting answers (consensus closes it), so this check also refuses that.
      const round = latestRound(deps.store, id);
      // Tester #542 (design 2026-12-01, review of revision 2, item C8): refused as before, but naming the closing round.
      if (round !== null && round.closing === true && round.state === "drafting") return invalid(`closing-round-in-flight:${round.roundNo}`);
      if (round === null || round.roundNo !== payload.roundNo || round.state !== "awaiting-answers" || round.result === null) return invalid("round-not-awaiting-answers");
      const result = round.result;
      const mismatches = [
        idMismatch("answers", payload.answers.map((a) => a.id), result.questions.map((q) => q.id)),
        idMismatch("glossary-decisions", payload.glossaryDecisions.map((d) => d.id), result.glossary.map((e) => e.id)),
        idMismatch("adr-decisions", payload.adrDecisions.map((d) => d.id), result.adrs.map((a) => a.id)),
      ].filter((m): m is string => m !== null);
      if (mismatches.length > 0) invalid(mismatches.join("|"));
      const given = new Map(payload.answers.map((a) => [a.id, a]));
      const answers = result.questions.map((q) => {
        const a = given.get(q.id)!;
        return { id: q.id, kind: a.kind, text: a.kind === "text" ? a.text : q.recommendedAnswer };
      });
      const answered = { ...round, state: "answered" as const, answers, glossaryDecisions: payload.glossaryDecisions, adrDecisions: payload.adrDecisions, answeredAt: nowOf(deps).toISOString() };
      writeRound(deps.store, id, answered);
      // Clarify caps spec §3.3: at the round cap clarification stops as at an empty frontier; requirement-clarify-more grants one more.
      // Flow engine spec §10.3: the cap counts chain positions, not round numbers (a revision appends a higher number).
      const chainLength = activeChain(readRounds(deps.store, id)).chain.length;
      const stops = result.frontierEmpty || chainLength >= clarifyLimits(deps.store, readRequirementGroup(deps.store, id)).roundCap;
      // Tester #542 (design 2026-12-01 Revision 2): this round's criteria were written before these answers, so a round
      // that ends clarification with an answer in the person's own words is followed by a closing round instead.
      if ((payload.finish === true || stops) && hasTextAnswer(answers)) {
        const closing = queueClosingRound(deps.store, id, round.roundNo + 1, `closing-${context.nextCommandRevision}`);
        return commandSuccess(context, { kind: "requirement-answered", roundNo: round.roundNo, nextRoundNo: null, wakeId: closing.wakeId, closingRoundNo: closing.roundNo });
      }
      // Tester follow-up E §7 (#251): `finish` closes clarification here, in this transaction: no next round, and the
      // consensus is taken over the round just answered, so the split is drafted from these answers.
      if (payload.finish === true) {
        const wakeId = closeClarification(deps, group, answered, `answer-finish-${context.nextCommandRevision}`);
        return commandSuccess(context, { kind: "requirement-answered", roundNo: round.roundNo, nextRoundNo: null, wakeId, finished: true });
      }
      if (stops) {
        return commandSuccess(context, { kind: "requirement-answered", roundNo: round.roundNo, nextRoundNo: null, wakeId: null });
      }
      writeRound(deps.store, id, newRound(round.roundNo + 1));
      const wakeId = queueRequirementCall(deps.store, id, `answer-${context.nextCommandRevision}`);
      return commandSuccess(context, { kind: "requirement-answered", roundNo: round.roundNo, nextRoundNo: round.roundNo + 1, wakeId });
    },
  }).body);
}

/** Tester #542: a `recommended` answer changes nothing (the criteria were written assuming it); a `text` one may. */
const hasTextAnswer = (answers: ReadonlyArray<{ kind: string }>): boolean => answers.some((answer) => answer.kind === "text");
/**
 * Tester #542 (design 2026-12-01 Revision 2, R2.1): the closing round and its queued call, in the caller's transaction (as
 * the ordinary next round is, so there is no crash window). Its call is an ordinary clarify call held to zero caps.
 */
function queueClosingRound(store: ControlStore, groupId: string, roundNo: number, tag: string): { roundNo: number; wakeId: string } {
  writeRound(store, groupId, { ...newRound(roundNo), closing: true });
  return { roundNo, wakeId: queueRequirementCall(store, groupId, tag) };
}

/** Clarify caps spec §3.3: clarification has stopped (no consensus; the latest round answered, not closed by consensus). The person grants exactly one more round. */
export function applyRequirementClarifyMore(deps: RequirementCommandDeps, command: RequirementClarifyMoreCommand): Result {
  return admitted(deps, () => applyWebCommand<Result>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const id = command.target.groupId, group = clarifying(deps.store, id);
      notStopped(deps.store, group);
      if (group.requirement.consensus !== null) invalid("consensus-reached");
      const round = latestRound(deps.store, id);
      if (round === null || round.roundNo !== command.payload.roundNo || round.state !== "answered" || round.closedByConsensus) return invalid("round-not-stopped");
      const nextRoundNo = round.roundNo + 1;
      // §10.3: the grant is a chain length (the cap compares chain positions), one past the current chain.
      group.requirement.roundsGranted = activeChain(readRounds(deps.store, id)).chain.length + 1;
      saveRequirementGroup(deps.store, group);
      writeRound(deps.store, id, newRound(nextRoundNo));
      const wakeId = queueRequirementCall(deps.store, id, `clarify-more-${context.nextCommandRevision}`);
      return commandSuccess(context, { kind: "requirement-clarify-more", roundNo: round.roundNo, nextRoundNo, wakeId });
    },
  }).body);
}

/**
 * Flow engine spec §10.3 (Issue #76, W-76): revise an answered round on the active chain. Round k is never changed: row
 * n+1 is appended `{revises: k}` with round k's result and the new answers; a reached consensus is withdrawn and a draft
 * awaiting review (or queued) is closed `rejected` (`requirement-revised`); below the cap one clarify call drafts the
 * next round on the chain, carrying the superseded rounds' answers unless excluded (requirementCalls.ts).
 */
export function applyRequirementRevise(deps: RequirementCommandDeps, command: RequirementReviseCommand): Result {
  return admitted(deps, () => applyWebCommand<Result>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const id = command.target.groupId, payload = command.payload;
      const group = readRequirementGroup(deps.store, id);
      if (group.requirement.acceptedDraftNo !== null) throw new ControlError("requirement-already-accepted");
      if (group.status !== "clarifying") invalid("not-clarifying");
      notStopped(deps.store, group);
      // The requirement host keeps one clarify step execution; another step's rounds belong to the flow host (Task 8).
      if ((payload.stepKey ?? "clarify") !== "clarify" || (payload.execSeq ?? 1) !== 1) invalid("step-execution");
      if (deps.store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1").get(id)) invalid("call-in-flight");
      const rounds = readRounds(deps.store, id);
      const now = nowOf(deps).toISOString();
      const routed = routedAttributionFor(command.commandId);
      const by = routed?.by ?? command.actorId;
      // Shared with the flow host (clarifyChain.ts): the checks, in order, and the appended row.
      const revision = reviseRound(rounds, payload, { at: now, by, ...(routed === null ? {} : { via: routed.via }) });
      if ("refusal" in revision) {
        if (revision.refusal === "revision-unchanged") throw new ControlError("revision-unchanged");
        return invalid(revision.refusal);
      }
      const { revised: round, row, chainBefore: chain, newChainLength } = revision;
      const result = round.result!;
      const revisionNo = row.roundNo;
      writeRound(deps.store, id, row);
      // A later round on the chain whose call is queued but not claimed drafts nothing now: it is superseded.
      for (const later of rounds.filter((r) => chain.slice(chain.indexOf(round.roundNo) + 1).includes(r.roundNo) && r.state === "drafting")) {
        writeRound(deps.store, id, { ...later, state: "interrupted", waiting: null });
      }
      // Re-advance: the consensus (if any) is withdrawn and the draft that followed it no longer follows the requirement.
      const consensusWithdrawn = group.requirement.consensus !== null;
      if (consensusWithdrawn) {
        group.requirement = { ...group.requirement, consensus: null, consensusWithdrawn: { at: now, by, revisedRound: round.roundNo, lastDraftNo: latestDraft(deps.store, id)?.draftNo ?? 0 } };
        saveRequirementGroup(deps.store, group);
      }
      const draft = latestDraft(deps.store, id);
      if (draft !== null && (draft.state === "awaiting-review" || draft.state === "drafting")) {
        writeDraft(deps.store, id, { ...draft, state: "rejected", waiting: null, reasonCode: "requirement-revised" });
      }
      if (result.frontierEmpty || newChainLength >= clarifyLimits(deps.store, readRequirementGroup(deps.store, id)).roundCap) {
        // Tester #542 (R2.1): the copied row ends clarification, and its criteria predate a `text` answer it now carries.
        if (hasTextAnswer(row.answers ?? [])) {
          const closing = queueClosingRound(deps.store, id, revisionNo + 1, `revise-closing-${context.nextCommandRevision}`);
          return commandSuccess(context, { kind: "requirement-revised", roundNo: revisionNo, revises: round.roundNo, consensusWithdrawn, nextRoundNo: null, wakeId: closing.wakeId, closingRoundNo: closing.roundNo });
        }
        return commandSuccess(context, { kind: "requirement-revised", roundNo: revisionNo, revises: round.roundNo, consensusWithdrawn, nextRoundNo: null, wakeId: null });
      }
      writeRound(deps.store, id, newRound(revisionNo + 1));
      const wakeId = queueRequirementCall(deps.store, id, `revise-${context.nextCommandRevision}`);
      return commandSuccess(context, { kind: "requirement-revised", roundNo: revisionNo, revises: round.roundNo, consensusWithdrawn, nextRoundNo: revisionNo + 1, wakeId });
    },
  }).body);
}

/** Clarify caps spec §3.1: the person's class, kept beside the model's (round 1's result keeps the model's as written). */
export function applyRequirementClassify(deps: RequirementCommandDeps, command: RequirementClassifyCommand): Result {
  return admitted(deps, () => applyWebCommand<Result>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const id = command.target.groupId, group = clarifying(deps.store, id);
      if (group.requirement.consensus !== null) invalid("consensus-reached");
      const { scope, clarity } = command.payload;
      const current = group.requirement.classOverride;
      if (current !== undefined && current.scope === scope && current.clarity === clarity) throw new ControlError("no-op-command");
      group.requirement.classOverride = { scope, clarity };
      saveRequirementGroup(deps.store, group);
      return commandSuccess(context, { kind: "requirement-classified", scope, clarity });
    },
  }).body);
}

const CONSENSUS_ROUND_STATES: readonly string[] = ["answered", "awaiting-answers", "failed", "interrupted"];

/** Spec §11.1 item 3 (DR10): the person agrees; open branches and unanswered questions go into the document. The next draft (draft 1 the first time) is queued. */
export function applyRequirementConsensus(deps: RequirementCommandDeps, command: RequirementConsensusCommand): Result {
  return admitted(deps, () => applyWebCommand<Result>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const id = command.target.groupId, group = clarifying(deps.store, id);
      notStopped(deps.store, group);
      if (group.requirement.consensus !== null) invalid("consensus-reached");
      const round = latestRound(deps.store, id);
      if (round === null || round.roundNo !== command.payload.roundNo || !CONSENSUS_ROUND_STATES.includes(round.state)) return invalid("round-state");
      // Invariant guarded (unreachable by design, kept as a guard): a round in CONSENSUS_ROUND_STATES has no active run --
      // a round's call is claimed only while it is drafting (pendingRequirementCall), and every way out of drafting
      // (settlement, interruption) closes the run in the same transaction. Should that ever stop holding, consensus must not start a draft
      // beside a call still in flight, so this refuses rather than trusting the round state.
      const wakeId = closeClarification(deps, group, round, `consensus-${context.nextCommandRevision}`);
      // #515: the draft consensus queued (onConsensus numbers it latest + 1) -- 1 only the first time, not after a revise.
      return commandSuccess(context, { kind: "requirement-consensus", roundNo: round.roundNo, draftNo: latestDraft(deps.store, id)!.draftNo, wakeId });
    },
  }).body);
}

/**
 * Consensus at `round` (already checked to be in CONSENSUS_ROUND_STATES): requirement-consensus, and requirement-answer
 * with `finish` (tester follow-up E §7, #251) in the same transaction as its answers. Returns draft 1's wake id.
 */
function closeClarification(deps: RequirementCommandDeps, group: ReturnType<typeof clarifying>, round: NonNullable<ReturnType<typeof latestRound>>, tag: string): string {
  const id = group.groupId;
  if (deps.store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1").get(id)) invalid("call-in-flight");
  const understood = chainRounds(readRounds(deps.store, id)).filter((r) => r.result !== null);
  if (understood.length === 0) invalid("no-understanding-yet");
  const now = nowOf(deps).toISOString();
  let openQuestions: string[] = [];
  if (round.state === "awaiting-answers") {
    openQuestions = round.result!.questions.map((q) => q.id);
    writeRound(deps.store, id, { ...round, state: "answered", closedByConsensus: true, answers: [], glossaryDecisions: [], adrDecisions: [], answeredAt: now });
  }
  // Flow engine spec §10.1: what consensus does is the requirement host's (draft 1 and its split call, unchanged).
  return requirementHost(deps.store, group).onConsensus({ roundNo: round.roundNo, at: now, openBranches: understood.at(-1)!.result!.openBranches, openQuestions, tag })!;
}

/** Spec §11.1 item 4 (DR9): the person sends a draft back in their own words; the next draft starts a fresh retry count. */
export function applyRequirementDraftFeedback(deps: RequirementCommandDeps, command: RequirementDraftFeedbackCommand): Result {
  return admitted(deps, () => applyWebCommand<Result>(deps.store, {
    rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
    apply: (context) => {
      const id = command.target.groupId;
      // Tester #379: as requirementDraftEdit.ts reviewed() -- a split already accepted takes no draft edit.
      const accepted = readRequirementGroup(deps.store, id).requirement.acceptedDraftNo;
      if (accepted !== null) throw new ControlError("requirement-already-accepted", `draft-edits-closed:${accepted}`);
      notStopped(deps.store, clarifying(deps.store, id));
      const draft = latestDraft(deps.store, id);
      if (draft === null || draft.draftNo !== command.payload.draftNo || draft.state !== "awaiting-review") return invalid("draft-not-awaiting-review");
      writeDraft(deps.store, id, { ...draft, state: "rejected", feedback: command.payload.feedback });
      writeDraft(deps.store, id, newDraft(draft.draftNo + 1, 0));
      const wakeId = queueRequirementCall(deps.store, id, `feedback-${context.nextCommandRevision}`);
      return commandSuccess(context, { kind: "requirement-draft-rejected", draftNo: draft.draftNo, nextDraftNo: draft.draftNo + 1, wakeId });
    },
  }).body);
}

/**
 * N1 spec §9.1: one transaction -- freeze the document, import the stored plan into this group (clarifying -> draft),
 * carry the clarifying spend over, record each work item's traces, and queue the export. The estimator slot is
 * resolved before it, under the admission gate, as requirement-open resolves its own.
 */
export async function applyRequirementDraftAccept(
  deps: AsyncImportDeps & { admissionGate?: AdmissionGate; now?: () => Date },
  command: RequirementDraftAcceptCommand,
): Promise<Result> {
  const release = deps.admissionGate?.enter();
  try {
    const replay = preflightWebCommand<Result>(deps.store, command);
    if (replay) return replay.body;
    const id = command.target.groupId;
    let defaults: ImportDefaults, profile: FrozenProfile, slot: PreparedEstimatorSlot;
    try {
      const configured = deps.defaults();
      if (!configured?.estimatorProfileId || !configured.estimatorProfileHash) throw new ControlError("control-estimator-unconfigured");
      defaults = configured;
      profile = deps.profileRouter.resolve("budget-estimate", configured.estimatorProfileId, configured.estimatorProfileHash);
      const draft = readDraft(deps.store, id, command.payload.draftNo);
      const stored = draft.plan as { targetRepo: string } | null;
      const planAgent = stored === null ? undefined : schedulerControlPlanSourceOf(stored, stored.targetRepo).agent;
      slot = await estimatorSlotFor({ store: deps.store, profileRouter: deps.profileRouter }, command.actorId, readGroupAgentOverrides(readRequirementGroup(deps.store, id)), profile, planAgent);
    } catch (error) {
      return applyWebCommand<Result>(deps.store, { rawCommand: command, expand: () => { throw error; }, apply: () => { throw error; } }).body;
    }
    const now = nowOf(deps);
    return applyWebCommand<Result>(deps.store, {
      rawCommand: command, expand: () => ({ ...command, schema: "orca-authority-command-v1" }),
      apply: (context) => {
        const group = clarifying(deps.store, id);
        // Controller ruling (b): a stopped group, or one with a stop still open, is not imported (as continuation.ts refuses).
        if (group.stopped || readStopIntent(deps.store, id) !== null) throw new ControlError("group-stopped");
        // Controller ruling (a): the carried `used` must be exact; unknown usage is refused as the Web ledger refuses it.
        if (group.ledger.usageUnknown) throw new ControlError("recovery-blocked", "requirement-usage-unknown");
        const draft = readDraft(deps.store, id, command.payload.draftNo);
        // plan/output are always set on a draft awaiting review (recordSplit); those two conditions only narrow the types.
        if (draft.state !== "awaiting-review" || draft.plan === null || draft.output === null) return invalid("draft-not-awaiting-review");
        // DR12: the hash names the expanded plan the person reviewed. It is checked against the bytes imported below (the
        // stored expansion, never a re-derivation), so a stored hash that no longer names those bytes is refused too.
        // ERRATUM (2026-11-14, multi-directory draft hash): for a multi-directory draft, the hash also names its
        // stored output, because accept rebuilds secondary directory contracts from that output.
        if (requirementDraftHash(draft.plan, draft.output) !== command.payload.draftHash) throw new ControlError("plan-version-conflict", "draft-hash");
        if (deps.store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1").get(id) || dimensions.some((d) => group.reserved[d] !== 0)) invalid("call-in-flight");
        // #551: a requirement naming a full suite no task runs, in a project with no full-suite command, would be accepted
        // without that suite ever running; the person says so (`withoutFullSuite`) or sets the command first. The hint is
        // read from the document the person reviewed (requirement show's: the live one, before the freeze below).
        const frozenRounds = chainRounds(readRounds(deps.store, id));
        const named = deliveryProblems(renderRequirementDocument({ groupId: id, requirement: group.requirement, rounds: frozenRounds, acceptedSplit: null }), draft.output)
          .find((entry) => entry.problem === "missing-full-suite")?.command;
        if (named !== undefined) {
          const unset = fullSuiteCommand(deps.store, group.requirement.repoId) === null;
          if (unset && command.payload.withoutFullSuite !== true) throw new ControlError("requirement-full-suite-unset", named);
          group.requirement = { ...group.requirement, namedSuite: { command: named, ...(unset ? { withoutFullSuite: { by: command.actorId, at: now.toISOString() } } : {}) } };
        }
        const agreed = frozenRounds.filter((round) => round.result !== null).at(-1)?.result;
        // #640 disposition (2026-12-12): one shared predicate -- an established `changed`, or an explicit export the
        // agreement only omits -- so the server, CLI and Web refuse the same findings.
        const blocking = agreed == null ? [] : compareIdeaCodeShapes(group.requirement.idea, agreed).filter(blocksAcceptance);
        if (blocking.length > 0 && command.payload.despiteIdeaChanges !== true) {
          throw new ControlError("requirement-idea-shapes-changed", blocking.map(({ key }) => key).join(","));
        }
        if (blocking.length > 0) group.requirement.acceptedIdeaShapes = {
          draftNo: draft.draftNo, acceptedAt: now.toISOString(), acceptedBy: command.actorId, entries: blocking,
        };
        else delete group.requirement.acceptedIdeaShapes;
        // #557: the accepted draft's own report that it does not meet the requirement as written is kept beside the
        // accepted draft number and actor, so the person's decision stays readable after acceptance.
        const conflicts = draft.output.requirementConflicts ?? [];
        if (conflicts.length > 0) {
          group.requirement = { ...group.requirement, acceptedConflicts: {
            draftNo: draft.draftNo, acceptedAt: now.toISOString(), acceptedBy: command.actorId,
            entries: conflicts.map((entry) => ({ criterion: entry.criterion, ...(entry.feedback === undefined ? {} : { feedback: entry.feedback }), why: entry.why })),
          } };
        }
        // 1. Freeze the document: rendered from the records now, stored once, named by its hash (spec §4.3, §10).
        const text = renderRequirementDocument({ groupId: id, requirement: group.requirement, rounds: frozenRounds, acceptedSplit: draft.output });
        // #548/#501: the document says `(no stated order: …)` exactly when the latest round with a result states none
        // (null; absent is a round before the order existed, which renders nothing); the receipt says so too.
        const noStatedOrder = frozenRounds.filter((round) => round.result !== null).at(-1)?.result?.deliveryOrder === null;
        const record = { schema: "orca-requirement-document-v1", text }, recordHash = sha256Canonical(record);
        writeCanonicalRecord(deps.store, id, recordHash, canonicalBytes(record).toString("utf8"));
        const documentSha256 = createHash("sha256").update(text, "utf8").digest("hex");
        // DR21: the export commit is dated at the freeze; Task 11's export reads `frozenAt`.
        group.requirement = { ...group.requirement, acceptedDraftNo: draft.draftNo, document: { sha256: documentSha256, recordHash, frozenAt: now.toISOString() },
          export: { state: "pending", path: null, commit: null, parent: null, detail: null } };
        // 2. Import the stored plan into this group (spec §9.1: a stored plan instead of an allowlisted file; DR23 planId).
        const stored = draft.plan as unknown as SplitPlanFile;
        const planId = `requirement-draft-${draft.draftNo}`;
        const source = schedulerControlPlanSourceOf(stored, stored.targetRepo);
        // Multi-directory projects spec §6.4: the frozen contracts are re-expanded here, with every member's path resolved
        // now, so the archived contracts name the directories' current targets and the ccloop primary's repoKey. The
        // model's split is the source (`writes`); a resolver-less accept cannot name those targets.
        const multi = multiDirOf(group);
        const keys = multi === null ? [] : multi.dirs.map((member) => member.key);
        // §9.2: delivery is frozen here: a folder is placed; a repository carries its default. A PR delivery on a multi
        // project is a design of its own (N pull requests that must merge together), so it is refused by name. So is a
        // working-tree default (working-tree delivery spec 2026-11-19 §4.5): a multi landing has no working-tree delivery.
        if (multi !== null) {
          const delivery: Array<{ key: string; scheme: LandingScheme }> = multi.dirs.map((member) => {
            if (member.kind === "dir") return { key: member.key, scheme: { delivery: "place" } };
            const scheme = readIntegrationDefault(deps.store, member.repoId).scheme;
            if (scheme.delivery === "push-branch" || scheme.delivery === "github-pr" || scheme.delivery === "working-tree") {
              throw new ControlError("multi-dir-delivery-unsupported", member.key);
            }
            return { key: member.key, scheme };
          });
          group.multiDir = { ...multi, landing: initialLanding(delivery, now.getTime()) };
        }
        const paths = new Map<string, string>();
        if (multi !== null) {
          if (deps.resolveRepository === undefined) throw new ControlError("control-target-not-allowed");
          for (const member of multi.dirs) paths.set(member.key, deps.resolveRepository(dirTargetRepoId(deps.store, id, member.key)));
        }
        // #204: the same criteria the split expanded with (evaluateMultiSplit: the latest answered round's), so each
        // re-expanded contract's success condition carries the text of the criteria its task traces, as the plan does --
        // but only when re-expanding with them reproduces the stored plan's success conditions. A draft expanded before
        // #204 was reviewed without that text, so its contracts are re-expanded without it and agree with its plan.
        const criteria = multi === null ? [] : chainRounds(readRounds(deps.store, id)).filter((round) => round.result !== null).at(-1)?.result?.acceptanceCriteria ?? [];
        const reexpand = (acceptanceCriteria: typeof criteria) => expandMultiSplitDraft(draft.output as MultiSplitOutput, {
          targetRepo: [...paths.values()][0]!, ccloopBin: stored.ccloopBin, runsDir: stored.runsDir, groupId: id,
          statement: source.goal, successConditions: source.successConditions, acceptanceCriteria,
          dirs: [...paths].map(([key, path]) => ({ key, path })),
        });
        const storedSuccess = new Map(stored.tasks.map((task) => [task.taskId, task.loop.successCondition]));
        const withCriteria = multi === null ? null : reexpand(criteria);
        const expanded = withCriteria === null ? null
          : withCriteria.plan.tasks.every((task) => storedSuccess.get(task.taskId) === task.loop.successCondition) ? withCriteria : reexpand([]);
        const reexpanded = expanded === null ? source.tasks : source.tasks.map((task) => {
          const contract = expanded.contracts.get(task.taskId);
          if (contract === undefined) throw new ControlError("recovery-blocked", `multi-dir-contract:${task.taskId}`);
          return { ...task, originalContract: contract, originalContractCanonicalJson: canonicalBytes(contract).toString("utf8"), originalContractHash: sha256Canonical(contract) };
        });
        // Tester #268 (ruling §5.2.5: write sets that intersect run serially): the split's implicit edges -- each pair of tasks
        // whose write sets intersect, oriented as the CLI scheduler orients them (scheduler/graph.ts buildGraph, whose layers
        // order such a pair) -- become dependencies of the imported tasks, so the dispatcher, which reads only dependsOn, never
        // runs the two at once. buildGraph gives each pair at most one implicit edge, and none to a pair dependsOn already orders.
        const implied = new Map<string, string[]>();
        for (const edge of draft.implicitEdges ?? []) implied.set(edge.to, [...(implied.get(edge.to) ?? []), edge.from]);
        const tasks = reexpanded.map((task) => {
          const extra = implied.get(task.taskId) ?? [];
          return extra.length === 0 ? task : { ...task, dependencyTaskIds: [...task.dependencyTaskIds, ...extra] };
        });
        // Multi-directory projects spec §6.4: delivery is the multi landing, so the group gets no integration record.
        const plan = normalizeControlPlan({ ...source, tasks, repoId: group.requirement.repoId, planId });
        const importDeps: ImportDeps = { ...deps, defaults: () => defaults, estimatorSlot: slot.outcome, estimatorLayerAuthority: slot.layerAuthority,
          estimatorObservation: (selected) => { if (selected !== profile) throw new ControlError("profile-changed"); return slot.observation; } };
        const writes = multi === null ? undefined : Object.fromEntries((draft.output as MultiSplitOutput).tasks.map((task) => [task.taskId,
          orderWrites(task.writes, keys).map((write) => ({ dir: write.dir, targetPaths: [...write.targetPaths], checks: [...write.checks] }))]));
        // Session 3cfc2e73 D3 (spec 2026-11-05 §3.3): the accepted group keeps its requirement's token limit (a group with
        // no token policy gets a fresh finite one, planImport.ts legacyCarry); with none, no automatic estimate is queued.
        const unlimited = hasTokenPolicy(deps.store, id) && (group.limit as { tokens: number | null }).tokens === null;
        const { estimateId, preflight } = writeImportedPlan(importDeps, { groupId: id, repoId: group.requirement.repoId, planId, plan, actorId: command.actorId, commandId: command.commandId, at: now.getTime(),
          estimatorProfileId: defaults.estimatorProfileId, estimatorProfileHash: defaults.estimatorProfileHash, estimateMode: defaults.estimateMode,
          ...(multi !== null ? { integration: null } : (draft.output as SplitOutput).historyExpectation === undefined ? {} : {
            integration: { delivery: "local", trigger: "group", method: "merge",
              target: (draft.output as SplitOutput).historyExpectation!.targetRef.slice("refs/heads/".length),
              historyExpectation: (draft.output as SplitOutput).historyExpectation! } as const,
          }) },
          { existingBody: { ...group }, used: group.used, usageUnknown: group.ledger.usageUnknown, traces: Object.fromEntries(draft.output.tasks.map((task) => [task.taskId, task.traces])),
            ...(writes === undefined ? {} : { writes }) }, { estimate: unlimited ? "deferred" : "preflight" });
        // Tester round 2 spec §6.2.1 (ruling H3): the agent the person picked on New requirement (the estimator override)
        // becomes the group's worker default -- an ordinary panel layer, still editable -- unless a worker override exists
        // or the accepted plan names a group agent (the panel layer would mask it). Seeded after the import, whose
        // estimator slot was resolved (and is checked) against the layers as they were; requirements opened before this
        // change get it too.
        const overrides = readGroupAgentOverrides(group);
        if (overrides.estimator !== undefined && overrides.worker === undefined && plan.agent?.agent === undefined) {
          const imported = JSON.parse(String(deps.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as Record<string, unknown>;
          imported.agentOverrides = { ...readGroupAgentOverrides(imported), worker: overrides.estimator };
          writeGroupBodyInTransaction(deps.store, id, JSON.stringify(imported));
        }
        writeDraft(deps.store, id, { ...draft, state: "accepted" });
        // Paid acceptance (session f2558b8e): §9.1 replaces the requirement's limit with the import formula plus the
        // clarifying spend; the result names both, so the person is told what changed instead of finding it later.
        const limitAfter = (JSON.parse(String(deps.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as { limit: BudgetAmount }).limit;
        // 3. The export has git side effects, so the driver performs it (DR14).
        const exportWakeId = `scheduler-wake:${id}:requirement-export`;
        deps.store.db.prepare("INSERT INTO scheduler_wakes(id,group_id,kind,body,delivered) VALUES (?,?,'requirement-export',?,0) ON CONFLICT(id) DO NOTHING")
          .run(exportWakeId, id, canonicalBytes({ groupId: id }).toString("utf8"));
        deps.beforeCommit?.();
        return commandSuccess(context, { kind: "requirement-draft-accepted", draftNo: draft.draftNo, estimateId, estimateState: preflight?.state ?? "none", documentSha256, exportWakeId,
          limitChange: { before: { ...(group.limit as BudgetAmount) }, after: limitAfter }, ...(noStatedOrder ? { noStatedDeliveryOrder: true as const } : {}) });
      },
    }).body;
  } finally { release?.(); }
}
