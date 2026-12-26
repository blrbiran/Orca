import { unmarkedFilter } from "./groupMembershipProjection.js";
import { readdirSync } from "node:fs";
import { acceptanceSatisfied } from "./groupAcceptanceRecord.js";
import { isDirFlowGroup } from "../flow/groups.js";
import { flagDecision } from "./flaggedDecisions.js";
import { ORCHESTRATION_ACTOR } from "./orchestration.js";
import { join } from "node:path";
import { z } from "zod";
import { recordActivity } from "./activity.js";
import { groupRepoId, isDirGroup } from "./dirGroup.js";
import { isMultiGroup } from "./multiGroup.js";
import { ControlError } from "./errors.js";
import { groupStopped, write } from "./driverCore.js";
import {
  BranchMissing, ChildTimeout, RemoteFailure, conflictedNames, fetchInto, gitChild, gitOk, isAncestor, oneLine, pushPorcelain, refTip, remoteHas, revParse,
} from "./integrationGit.js";
import { advanceIntegrationResolution, copyOwner, materialiseIntegrationConflict, nextAttempt } from "./integrationResolve.js";
import { syncGroupPr } from "./integrationPr.js";
import { archivedMarkOf } from "./archivedMark.js";
import { closedVia, correctionClosedAtRef, fixRunIdOf } from "./correctionState.js";
import { readDebugMark } from "./debugChecks.js";
import type { DebugInputV1 } from "./debugInput.js";
import { integrationTargetRef } from "./ledgerAtRef.js";
import { readCanonicalRecord } from "./snapshot.js";
import { buildHistoryChain, verifyHistoryChain, type HistoryChain } from "./historyIntegration.js";
import { githubRepoOf, readGroupIntegration, remoteUrl, type GroupIntegration, type IntegrationScheme } from "./integrationScheme.js";
import { readGroup, saveGroup } from "./queries.js";
import { removeOwnPath, workBranchRef, type WorkspaceRoots } from "./workspace.js";
import { ORCA_IDENTITY } from "../scheduler/gitExec.js";
import type { AdmissionGate } from "./admissionGate.js";
import type { ControlStore } from "./store.js";
import type { runTask } from "../scheduler/ccloopRunner.js";
import type { AgentSelection } from "./agentSelection.js";
import { integrateWorkingTree, type WorkingTreeHooks } from "./workingTreeDelivery.js";
import type { IntegrationCrashPoint } from "./driverCore.js";
// #644 R8-2: declared in driverCore.ts (outside the driver's import cycle); re-exported for existing importers.
export type { IntegrationCrashPoint } from "./driverCore.js";

/**
 * Integration spec §5-§6: once per driver round, after the runs and the requirement exports, each due group's landed
 * work is carried to where its scheme says -- a local branch, a remote branch, the group's own branch on a remote.
 * One group at a time, in group id order; every git child is bounded (integrationGit.ts).
 */
export interface IntegrationDeps {
  store: ControlStore; roots: WorkspaceRoots; repoPathOf(repoId: string): string; now(): number;
  /** The `gh` the PR step (spec §6.4, Task 4) runs. */
  ghBin: string;
  /** Test-only fault injection: a throw here ends the pass as a process death would (no record is written after it). */
  crash?: (point: IntegrationCrashPoint) => void;
  admissionGate?: AdmissionGate;
  stopped(): boolean;
  /** Test seam: runs between computing `new` and publishing it (a remote that moves in between). */
  beforePublish?: () => Promise<void>;
  /**
   * spec §7: what a conflict's resolution run is spawned with (the driver's ccloop, agents table and its map of
   * background runs, shared with the landing reconciliations). Absent: `resolving` groups are not advanced.
   */
  resolution?: { ccloopBin: string; agentsTablePath: string; dispatchedPersonDir?: string; reconciling: Map<string, Promise<void>>; runTask: typeof runTask;
    /** Group dead ends spec 2026-12-23 D5: driverLanding.ts resolveFrozenAgent, asked before the spawn is marked. */
    resolveAgent: (groupId: string, selection: AgentSelection) => Promise<void> };
  /**
   * Spec 2026-12-24 (remote delivery off the round): the driver's lane for deliveries that talk to a remote. A due one is
   * handed to `start` instead of being awaited, and a group the lane holds (`busy`) is not touched by the pass at all.
   * Absent (a direct caller), every delivery runs in the pass.
   */
  offRound?: { busy(groupId: string): boolean; start(groupId: string, turn: () => Promise<boolean>): void };
  /** Test seams of the working-tree delivery (workingTreeDelivery.ts): a path's device, and the staged file's rename. */
  workingTree?: Pick<WorkingTreeHooks, "devOf" | "rename">;
}

type Scheme = Exclude<IntegrationScheme, { delivery: "keep" | "working-tree" }>;
type Outcome =
  /** `pr` is the `github-pr` delivery's PR record, written with the rest (§6.1 step 6). */
  | { kind: "done"; tip: string; integrated: string | null; pr?: GroupIntegration["pr"] }
  | { kind: "blocked"; reason: string }
  /**
   * `materialised` is the conflict re-created in its copy (spec §7), null when the copy did not reproduce it; `attempt`
   * is the number it was given (nextAttempt).
   */
  | { kind: "conflict"; base: string; tip: string; paths: string[]; attempt?: number; materialised?: GroupIntegration["conflict"] }
  /** spec §7: a resolution finished on a base that has moved since; it is dropped and the integration starts over. */
  | { kind: "discarded" }
  | { kind: "transient"; message: string }
  /** The scheme changed while this integration ran: nothing is recorded (spec §6.1 step 6). */
  | { kind: "dropped" };

/** A throw from the crash hook, carried past the per-group handler unchanged. */
class Crashed { constructor(readonly error: unknown) {} }
function crash(deps: IntegrationDeps, point: IntegrationCrashPoint): void {
  try { deps.crash?.(point); } catch (error) { throw new Crashed(error); }
}

const BACKOFF_START_MS = 30_000, BACKOFF_MAX_MS = 600_000;
/** How long a delivery waits after `failures` transient failures in a row before this one. Multi-directory landings wait the same. */
export const backoffMs = (failures: number): number => Math.min(BACKOFF_START_MS * 2 ** failures, BACKOFF_MAX_MS);
/**
 * A target that moved between reading it and publishing onto it. Someone else pushed: nothing is wrong and nobody can answer
 * it, so it is computed again -- once at once, then after the transient backoff, for as long as the target keeps moving.
 */
const TARGET_MOVED: Outcome = { kind: "transient", message: "the target branch moved while Orca was integrating" };
const integrationPathOf = (roots: WorkspaceRoots, groupId: string): string => join(roots.workspacesRoot, `integrate-${groupId}`);
/** Orca's own refs in the target repository for what an integration fetched (the person's FETCH_HEAD is never written). */
const fetchedRefOf = (groupId: string, what: "target" | "work"): string => `refs/orca/integration/${groupId}/${what}`;

/** spec §5: answers whether any group's integration record moved to a new state (a transient failure does not count). */
export async function integratePendingGroups(deps: IntegrationDeps): Promise<boolean> {
  let moved = false;
  // A crash point inside a resolution's turn on the lane reaches the driver as it does from this pass.
  const resolving = deps.offRound === undefined ? deps : { ...deps, offRound: { busy: deps.offRound.busy,
    start: (groupId: string, turn: () => Promise<boolean>) => deps.offRound!.start(groupId, () => turn().catch((error: unknown) => { throw error instanceof Crashed ? error.error : error; })) } };
  // spec §5: every group whose conflict an agent is resolving is advanced first (spec §7).
  // #644 (2026-12-08 third round): served by the partial index (migrations.ts readPathIndexes), not a scan of every body.
  for (const row of deps.store.db.prepare(`SELECT id FROM groups INDEXED BY groups_integration_resolving
      WHERE CASE WHEN json_valid(body) THEN json_extract(body,'$.integration.state')='resolving' ELSE 0 END ORDER BY id`).all()) {
    if (deps.stopped() || deps.admissionGate?.draining === true) return moved;
    if (deps.offRound?.busy(String(row.id)) === true) continue;
    try { if (await advanceIntegrationResolution(resolving, String(row.id))) moved = true; }
    catch (error) {
      if (error instanceof Crashed) throw error.error;
      // Left as it is and tried again next round (a resolution's own failures are recorded by it as a conflict).
      process.stderr.write(`orca-driver: integration ${String(row.id)}: ${describe(error)}\n`);
    }
  }
  const copies = conflictCopies(deps.roots);
  // Fix round 1 (M1): a remote (repository path + remote name) that timed out in this round is not tried again by a
  // later group of the same round, so a hung remote costs one timeout per round, not one per group.
  const unreachable = new Set<string>();
  // #644 (2026-12-08 third round): this pass skips an archived group in code, so the membership projection (when read) narrows the rows first -- a superset.
  const unmarked = unmarkedFilter(deps.store, "groups");
  for (const row of deps.store.db.prepare(`SELECT id, body FROM groups WHERE 1${unmarked.sql} ORDER BY id`).all(...unmarked.params)) {
    // A stopped driver or a draining panel ends the pass before the next group (a draining panel refuses every write).
    if (deps.stopped() || deps.admissionGate?.draining === true) break;
    const groupId = String(row.id);
    // Before anything else, the copy removal below included: the lane may be making that copy, or using the workspace.
    if (deps.offRound?.busy(groupId) === true) continue;
    let integration: GroupIntegration | null;
    let archived: boolean;
    try {
      const parsed: unknown = JSON.parse(String(row.body));
      integration = readGroupIntegration(parsed);
      archived = archivedMarkOf(parsed) !== null;
      // The rows were read when the pass began, and a turn may have ended since: the copy listed may be the one its
      // conflict has just recorded, so the record is read again before a copy is judged to be nobody's.
      if (copies.has(groupId)) integration = readGroupIntegration(readGroup(deps.store, groupId));
    } catch (error) { process.stderr.write(`orca-driver: integration ${groupId}: ${describe(error)}\n`); continue; }
    // Issue-fixes spec §6.3: an archived group's landed work is not carried anywhere until it is unarchived.
    if (archived) continue;
    // Flow engine spec §5.1 [IR-I7]: a `dir` flow group never integrates; copy-back is its only delivery.
    if (isDirFlowGroup(deps.store, groupId)) continue;
    // Dir-requirements spec §7: nor does a dir group; placement is its delivery, and a stale record never integrates.
    if (isDirGroup(deps.store, groupId)) continue;
    // Multi-directory projects spec §9.1: a multi group's delivery is the multi landing; it has no integration record, and
    // its repository ids never resolve to one path here.
    if (isMultiGroup(deps.store, groupId)) continue;
    // spec §7: a group with no conflict on record (its integration succeeded, or its scheme changed) owns no copy.
    if (copies.has(groupId) && (integration === null || integration.conflict === null)) {
      try { for (const copy of copies.get(groupId)!) await removeOwnPath(deps.repoPathOf(groupRepoId(deps.store, groupId)), deps.roots, copy); }
      catch (error) { process.stderr.write(`orca-driver: integration ${groupId}: ${describe(error)}\n`); }
    }
    if (integration !== null && await deliverGroup(deps, groupId, integration, unreachable)) moved = true;
  }
  return moved;
}

/** One group's delivery and its record; answers whether the record moved. A keep group (no record) never gets here. */
async function deliverGroup(deps: IntegrationDeps, groupId: string, integration: GroupIntegration, unreachable: Set<string>): Promise<boolean> {
  if (!integration.frozen || integration.state !== "idle") return false;
  if (integration.retryAfter !== null && integration.retryAfter > deps.now()) return false;
  // Ruling R7: a stopped or person-paused group waits; a budget-blocked one still integrates what it landed.
  if (groupStopped(deps.store, groupId)) return false;
  let outcome: Outcome | null;
  try { outcome = await integrateGroup(deps, groupId, integration, unreachable); }
  catch (error) {
    if (error instanceof Crashed) throw error.error;
    // Anything else is this group's alone (a panel that began draining refuses the settle write below, which ends the
    // pass) and is retried after the backoff; the round goes on to the next group.
    process.stderr.write(`orca-driver: integration ${groupId}: ${describe(error)}\n`);
    outcome = { kind: "transient", message: describe(error) };
  }
  return outcome !== null && await settleAndNote(deps, groupId, integration.schemeHash, outcome);
}

/**
 * A handed-over group's turn on the lane. It was queued a while ago, so everything is decided again from its record; one
 * that no longer names a remote is the round's (a local delivery here would overlap the round's own).
 */
async function deliverOffRound(deps: IntegrationDeps, groupId: string): Promise<boolean> {
  if (deps.stopped() || deps.admissionGate?.draining === true) return false;
  const group = readGroup(deps.store, groupId);
  const integration = readGroupIntegration(group);
  if (integration === null || !("remote" in integration.scheme) || archivedMarkOf(group) !== null) return false;
  return deliverGroup(deps, groupId, integration, new Set());
}

/**
 * Debug task plan Task 10 (ruling C22): once a debug group's integration has settled, its correction's closed state is
 * computed again (correctionState.ts: the target ref's tree holds the closing row) and the move to closed is recorded as
 * one `correction-closed` row, with the mark's `closedNotedAt` in the same transaction: a later settle of the group finds
 * the flag and writes none (the flag outlives activity retention). `via` is the list's rule (closedVia). A read or write
 * that fails is logged and leaves the integration as it settled (the list still computes the state); it never fails the
 * pass.
 */
async function noteCorrectionClosed(deps: IntegrationDeps, groupId: string): Promise<void> {
  try {
    const mark = readDebugMark(readGroup(deps.store, groupId));
    if (mark === null) return;
    const ref = await integrationTargetRef(deps.store, groupId);
    if (ref === null) return;
    // The correction as frozen at open (Task 9 ruling 3): the one whose closing rows the landing wrote.
    const { correction } = JSON.parse(readCanonicalRecord(deps.store, mark.inputHash)) as DebugInputV1;
    if (!(await correctionClosedAtRef(deps.repoPathOf(groupRepoId(deps.store, groupId)), ref, correction.id, fixRunIdOf(correction)))) return;
    write(deps, () => {
      const group = readGroup(deps.store, groupId);
      const current = readDebugMark(group);
      if (current === null || current.closedNotedAt !== null) return;
      saveGroup(deps.store, { ...group, debug: { ...current, closedNotedAt: deps.store.now() } } as typeof group);
      recordActivity(deps.store, { groupId, runId: null, kind: "correction-closed", body: { correctionId: correction.id, ref, via: closedVia(current) } });
    });
  } catch (error) { process.stderr.write(`orca-driver: integration ${groupId}: correction-closed: ${describe(error)}\n`); }
}

/** spec §7: the conflict copies in the workspaces root, by the group that owns them. */
function conflictCopies(roots: WorkspaceRoots): Map<string, string[]> {
  const byGroup = new Map<string, string[]>();
  for (const name of readdirSync(roots.workspacesRoot)) {
    const owner = copyOwner(name);
    if (owner !== null) byGroup.set(owner, [...(byGroup.get(owner) ?? []), join(roots.workspacesRoot, name)]);
  }
  return byGroup;
}

function describe(error: unknown): string {
  if (error instanceof ControlError) return error.detail ? `${error.code}:${error.detail}` : error.code;
  return error instanceof Error && error.message.length > 0 ? error.message : String(error);
}

/** spec §5: every task-kind work item done and no run active (a reconciling run is active). */
export function groupComplete(store: ControlStore, groupId: string): boolean {
  const tasks = store.db.prepare("SELECT body FROM work_items WHERE group_id=?").all(groupId)
    .map((row) => JSON.parse(String(row.body)) as { kind?: string; status?: string }).filter((work) => work.kind === "task");
  if (tasks.some((work) => work.status !== "done")) return false;
  // Delivery tail ruling 1 (D1): a requirement review's own call reads the tip and never moves it, so it does not hold the
  // delivery; any other active run does (a reconciling run is active).
  if (store.db.prepare("SELECT id FROM runs WHERE group_id=? AND active=1 AND coalesce(json_extract(body,'$.purpose'),'') <> 'requirement-review'").get(groupId) !== undefined) return false;
  // Tester follow-up E §5 (#241): a complete group is delivered only once it is accepted on its final tip.
  const body = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  return body !== undefined && acceptanceSatisfied(store, groupId, JSON.parse(String(body.body)));
}

/**
 * spec §5, before the first integration: `orca/<g>` holds no landed work while its tip is already in the target (it was
 * created from the repository's HEAD). Judged on local refs only, so a group with nothing landed costs no network.
 */
async function nothingLanded(repo: string, scheme: Scheme, tip: string): Promise<boolean> {
  const candidates = [`refs/heads/${scheme.target}`, ...("remote" in scheme ? [`refs/remotes/${scheme.remote}/${scheme.target}`] : [])];
  for (const ref of candidates) {
    const at = await refTip(repo, ref);
    if (at !== null && await isAncestor(repo, tip, at)) return true;
  }
  return false;
}

/** One group's integration; null when it is not due. */
async function integrateGroup(deps: IntegrationDeps, groupId: string, integration: GroupIntegration, unreachable: Set<string>): Promise<Outcome | null> {
  const repo = deps.repoPathOf(groupRepoId(deps.store, groupId));
  // Working-tree delivery spec §4.3 (review I4): dispatched before `caughtUp`, so neither `trigger` nor `nothingLanded`
  // is read for it. Only a complete, accepted group is written, once per new tip (or to finish a write-ahead).
  if (integration.scheme.delivery === "working-tree") {
    if (!groupComplete(deps.store, groupId)) return null;
    const workTip = await refTip(repo, workBranchRef(groupId));
    if (workTip === null || (workTip === integration.lastIntegrated && reentry(integration) === null)) return null;
    return integrateWorkingTree(deps.store, repo, groupId, integration, workTip, {
      // #365 review: the pass read this group's row at the start of the round; a person who archived or paused it since
      // must not find it written into their checkout. The write-ahead re-reads both marks in its own transaction.
      recordPending: (pending) => recordPending(deps, groupId, integration.schemeHash, pending,
        (group) => archivedMarkOf(group) === null && !groupStopped(deps.store, groupId)),
      crash: (point) => crash(deps, point), isCrash: (error) => error instanceof Crashed, ...deps.workingTree,
    });
  }
  const scheme = integration.scheme as Scheme;
  const remoteKey = "remote" in scheme ? `${repo}\0${scheme.remote}` : null;
  if (remoteKey !== null && unreachable.has(remoteKey)) return null;
  const tip = await refTip(repo, workBranchRef(groupId));
  if (tip === null) return null;
  if (scheme.delivery === "local" && scheme.historyExpectation) {
    if (!groupComplete(deps.store, groupId)) return null;
    return integrateHistory(deps, repo, groupId, integration, scheme, tip);
  }
  // Nothing new landed: only a `github-pr` group can still be due. With no PR recorded (a group switched to `github-pr`
  // after integrating under another scheme, or whose PR target changed) it pushes and opens one (ruling, fix round 1
  // R1); with a draft PR and the group complete it only marks it ready (spec §5).
  const caughtUp = tip === integration.lastIntegrated;
  let readyOnly = false;
  if (caughtUp) {
    if (scheme.delivery !== "github-pr") return null;
    if (integration.pr !== null) {
      if (integration.pr.ready || !groupComplete(deps.store, groupId)) return null;
      readyOnly = true;
    }
  }
  if (scheme.trigger === "group" && !groupComplete(deps.store, groupId)) return null;
  // A write-ahead record of this scheme always gets its re-entry (§6.1 step 2) -- settled when the target holds its
  // `new`, recomputed on what the target holds otherwise: a `merge` published before a crash leaves the tip in the
  // target, which is not "nothing landed" but an integration whose record was never settled (Task 5).
  if (reentry(integration) === null && (integration.lastIntegrated === null || (caughtUp && !readyOnly)) && await nothingLanded(repo, scheme, tip)) {
    // Delivery tail Correction 3 (human 2026-11-17, "按你的建议走"): a finished local group whose tip the target already
    // holds has nothing to carry; its tip is recorded as delivered (no commit made), or its done gate would never be met.
    if (!caughtUp && scheme.delivery === "local" && groupComplete(deps.store, groupId)) return { kind: "done", tip, integrated: null };
    return null;
  }
  // Due, by local git alone. From here on a remote is talked to.
  if (remoteKey !== null && deps.offRound !== undefined) {
    deps.offRound.start(groupId, () => deliverOffRound({ ...deps, offRound: undefined }, groupId));
    return null;
  }
  try {
    if (readyOnly) return await finishWorkBranch(deps, repo, groupId, integration, scheme as Extract<Scheme, { delivery: "github-pr" }>, tip);
    if (scheme.delivery === "local" || scheme.delivery === "push-target") {
      const outcome = scheme.delivery === "local" ? await integrateLocal(deps, repo, groupId, integration, scheme, tip) : await integratePushTarget(deps, repo, groupId, integration, scheme, tip);
      if (outcome.kind !== "conflict") return outcome;
      // spec §7: the conflict is re-created for an agent and pinned; nothing is dispatched until an owner approves.
      const attempt = nextAttempt(deps.store, groupId, integration);
      return { ...outcome, attempt, materialised: await materialiseIntegrationConflict({ roots: deps.roots, repo }, groupId, outcome.base, outcome.tip, scheme.method, attempt, integration.lastIntegrated) };
    }
    return await integrateWorkBranch(deps, repo, groupId, integration, scheme, tip);
  } catch (error) {
    return failureOutcome(error, scheme, remoteKey, unreachable);
  }
}

/** A failure of a delivery's git children, by name (or rethrown for the pass's handler, which backs it off). */
function failureOutcome(error: unknown, scheme: Scheme, remoteKey: string | null, unreachable: Set<string>): Outcome {
  // A child that timed out is left to the pass's own handler, which backs it off like any transient; one that was
  // talking to the remote marks the remote unreachable for the rest of this round.
  // Only a git child talks to the remote; a gh timeout says nothing about it (fix round 1, M1).
  if (error instanceof ChildTimeout && error.bin === "git" && remoteKey !== null && "remote" in scheme && error.args.includes(scheme.remote)) unreachable.add(remoteKey);
  // Fix round 1 (I2): a configured remote that answers with anything but the network refuses like a push, with git's
  // words; integration-remote-missing is only a remote that is not configured.
  if (error instanceof RemoteFailure) return error.transient ? { kind: "transient", message: error.message } : { kind: "blocked", reason: `integration-push-refused:${error.message}` };
  if (error instanceof BranchMissing) return { kind: "blocked", reason: "integration-target-missing" };
  throw error;
}

export async function remoteConfigured(repo: string, remote: string): Promise<boolean> {
  return (await remoteUrl(repo, remote)) !== null;
}

/** spec §6.1 step 2: a write-ahead record of this scheme whose `new` the target already holds is finished, not redone. */
function reentry(integration: GroupIntegration): NonNullable<GroupIntegration["pending"]> | null {
  return integration.pending !== null && integration.pending.schemeHash === integration.schemeHash ? integration.pending : null;
}

/** `push-branch` (and the push half of `github-pr`): `orca/<g>` itself goes to the remote, never forced. */
async function integrateWorkBranch(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration, scheme: Extract<Scheme, { delivery: "push-branch" | "github-pr" }>, tip: string): Promise<Outcome> {
  if (!(await remoteConfigured(repo, scheme.remote))) return { kind: "blocked", reason: "integration-remote-missing" };
  const branch = `orca/${groupId}`;
  const pending = reentry(integration);
  if (pending !== null && await remoteHas(repo, scheme.remote, branch, pending.new, fetchedRefOf(groupId, "work"))) {
    return finishWorkBranch(deps, repo, groupId, integration, scheme, pending.tip);
  }
  if (!recordPending(deps, groupId, integration.schemeHash, { schemeHash: integration.schemeHash, tip, base: tip, new: tip })) return { kind: "dropped" };
  crash(deps, "after-pending");
  await deps.beforePublish?.();
  // A remote that already has the tip answers "up to date", which is success like any other accepted push.
  const pushed = await pushPorcelain(repo, scheme.remote, `${tip}:refs/heads/${branch}`);
  if (pushed === "moved") return { kind: "blocked", reason: "integration-work-branch-diverged" };
  const failed = pushFailure(pushed);
  if (failed !== null) return failed;
  crash(deps, "after-publish");
  return finishWorkBranch(deps, repo, groupId, integration, scheme, tip);
}

/** spec §6.1 step 5: for `github-pr`, the group's PR (§6.4); `push-branch` is done once its branch is pushed. */
async function finishWorkBranch(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration, scheme: Extract<Scheme, { delivery: "push-branch" | "github-pr" }>, tip: string): Promise<Outcome> {
  if (scheme.delivery !== "github-pr") return { kind: "done", tip, integrated: tip };
  // The raw configured URL names the repository (not `remote get-url`, which applies insteadOf); confirm checked it,
  // and a remote re-pointed since is refused by name rather than letting gh guess.
  const github = githubRepoOf((await remoteUrl(repo, scheme.remote)) ?? "");
  if (github === null) return { kind: "blocked", reason: `integration-pr-refused:remote ${scheme.remote} no longer names a GitHub repository` };
  const firstLine = groupGoalSchema.parse(readGroup(deps.store, groupId)).plan.goal.split(/\r?\n/)[0]!;
  const synced = await syncGroupPr({
    ghBin: deps.ghBin, repo: `${github.host}/${github.slug}`, head: `orca/${groupId}`, base: scheme.target, cwd: repo,
    // A goal whose first line is blank still gives the PR a title (fix round 1, M3).
    title: firstLine.trim() === "" ? `orca/${groupId}` : firstLine.slice(0, 256), body: prBody(deps.store, groupId, scheme.target),
    draft: scheme.trigger === "task", complete: groupComplete(deps.store, groupId), pr: integration.pr,
    onStep: (step) => crash(deps, step),
  });
  if ("pr" in synced) return { kind: "done", tip, integrated: tip, pr: synced.pr };
  if ("blocked" in synced) return { kind: "blocked", reason: synced.blocked };
  return { kind: "transient", message: synced.transient };
}

const groupGoalSchema = z.object({ plan: z.object({ goal: z.string().min(1) }).passthrough() }).passthrough();

/** The PR body: what Orca knows about the group, nothing secret (no paths, no tokens). */
function prBody(store: ControlStore, groupId: string, target: string): string {
  const tasks = store.db.prepare("SELECT body FROM work_items WHERE group_id=?").all(groupId)
    .map((row) => JSON.parse(String(row.body)) as { kind?: string; status?: string }).filter((work) => work.kind === "task");
  return `Opened by Orca for group \`${groupId}\`: its landed work on \`orca/${groupId}\`, into \`${target}\`.\n\n`
    + `Tasks landed: ${tasks.filter((work) => work.status === "done").length} of ${tasks.length}.\n`;
}

function pushFailure(pushed: Awaited<ReturnType<typeof pushPorcelain>>): Outcome | null {
  if (pushed === "ok" || pushed === "moved") return null;
  if ("refused" in pushed) return { kind: "blocked", reason: `integration-push-refused:${pushed.refused}` };
  return pushed.transient ? { kind: "transient", message: pushed.failed } : { kind: "blocked", reason: `integration-push-refused:${pushed.failed}` };
}

/** The squash commit's subject: how many landings (first-parent commits of the work branch) it carries. */
async function squashMessage(repo: string, groupId: string, integration: GroupIntegration, base: string, tip: string): Promise<string> {
  const mergeBase = integration.lastIntegrated ?? (await gitOk(repo, ["merge-base", tip, base])).trim();
  const landings = (await gitOk(repo, ["rev-list", "--count", "--first-parent", `${mergeBase}..${tip}`])).trim();
  return `orca: integrate ${groupId} (${landings} landings)`;
}

type Computed = { kind: "new"; commit: string } | { kind: "conflict"; paths: string[] };

/**
 * spec §6.2: `new` on top of `base`. `merge` merges the tip --no-ff in the integration workspace (parents base, tip);
 * `squash` is one commit whose tree is the three-way merge of the new work with `lastIntegrated` as merge base, so work
 * an earlier integration already carried is never re-applied over what the person did since.
 */
export async function computeNew(deps: Pick<IntegrationDeps, "roots">, repo: string, groupId: string, integration: GroupIntegration, method: "merge" | "squash", base: string, tip: string): Promise<Computed> {
  if (method === "squash") {
    const mergeBase = integration.lastIntegrated ?? (await gitOk(repo, ["merge-base", tip, base])).trim();
    const merged = await gitChild(repo, ["merge-tree", "--write-tree", "--name-only", `--merge-base=${mergeBase}`, base, tip]);
    if (merged.code === 1) return { kind: "conflict", paths: conflictedNames(merged.stdout) };
    if (merged.code !== 0) throw new Error(`git merge-tree: ${oneLine(merged.stderr)}`);
    const tree = merged.stdout.split("\n")[0]!.trim();
    const commit = (await gitOk(repo, [...ORCA_IDENTITY, "commit-tree", tree, "-p", base, "-m", await squashMessage(repo, groupId, integration, base, tip)])).trim();
    return { kind: "new", commit };
  }
  const workspace = integrationPathOf(deps.roots, groupId);
  await removeOwnPath(repo, deps.roots, workspace);
  try {
    await gitOk(repo, ["worktree", "add", "--detach", workspace, base]);
    const merged = await gitChild(workspace, [...ORCA_IDENTITY, "merge", "--no-ff", "-m", `orca: integrate ${groupId}`, tip]);
    if (merged.code !== 0) {
      const unmerged = (await gitOk(workspace, ["diff", "--name-only", "--diff-filter=U"])).split("\n").filter((line) => line.length > 0);
      if (unmerged.length === 0) throw new Error(`git merge: ${oneLine(merged.stderr || merged.stdout)}`);
      await gitChild(workspace, ["merge", "--abort"]);
      return { kind: "conflict", paths: unmerged };
    }
    return { kind: "new", commit: await revParse(workspace, "HEAD") };
  } finally { await removeOwnPath(repo, deps.roots, workspace); }
}

type Published = "ok" | "moved" | Outcome;

/** Where a delivery that computes `new` on a base reads that base and publishes `new` (spec §6.1 steps 3-4, §6.3). */
export interface Delivery { readBase(): Promise<string>; publish(next: string, base: string): Promise<Published> }

/**
 * spec §6.1 steps 3-4: write-ahead, publish; a base that moved in between clears the record and answers "moved".
 */
async function writeAheadAndPublish(deps: IntegrationDeps, groupId: string, integration: GroupIntegration, tip: string, base: string, next: string, delivery: Delivery, history?: HistoryChain): Promise<Outcome | "moved"> {
  if (!recordPending(deps, groupId, integration.schemeHash, { schemeHash: integration.schemeHash, tip, base, new: next, ...(history === undefined ? {} : { history }) })) return { kind: "dropped" };
  crash(deps, "after-pending");
  await deps.beforePublish?.();
  const published = await delivery.publish(next, base);
  if (published === "moved") return recordPending(deps, groupId, integration.schemeHash, null) ? "moved" : { kind: "dropped" };
  if (published !== "ok") return published;
  crash(deps, "after-publish");
  return { kind: "done", tip, integrated: next };
}

/**
 * spec §6.1 steps 3-4 for the deliveries that compute `new` on a base: on a base that moved in between, fetch again and
 * recompute once at once; moved again backs off (TARGET_MOVED).
 */
async function computeAndPublish(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration, method: "merge" | "squash", tip: string, delivery: Delivery): Promise<Outcome> {
  for (let attempt = 0; ; attempt += 1) {
    const base = await delivery.readBase();
    // The target already contains the tip: nothing to carry, and what was integrated stays as it was.
    if (await isAncestor(repo, tip, base)) return { kind: "done", tip, integrated: integration.integratedCommit };
    const computed = await computeNew(deps, repo, groupId, integration, method, base, tip);
    if (computed.kind === "conflict") return { kind: "conflict", base, tip, paths: computed.paths };
    const published = await writeAheadAndPublish(deps, groupId, integration, tip, base, computed.commit, delivery);
    if (published !== "moved") return published;
    if (attempt > 0) return TARGET_MOVED;
  }
}

/** `local`: `refs/heads/<target>` of the target repository moves to `new` (spec §6.3 when a worktree has it checked out). */
export function localDelivery(repo: string, scheme: Extract<Scheme, { delivery: "local" }>): Delivery {
  const ref = `refs/heads/${scheme.target}`;
  return {
    readBase: async () => { const at = await refTip(repo, ref); if (at === null) throw new BranchMissing(scheme.target); return at; },
    publish: async (next, base) => {
      const checkedOut = await worktreeOf(repo, ref);
      if (checkedOut === null) {
        if ((await gitChild(repo, ["update-ref", ref, next, base])).code === 0) return "ok";
        if ((await refTip(repo, ref)) !== base) return "moved";
        throw new Error(`update-ref ${ref}: refused while still at ${base}`);
      }
      // H5: only a clean worktree, and only a fast-forward of its HEAD; the person's files are otherwise not touched.
      // --no-optional-locks: the check never writes the person's index back (a stale stat cache would make it).
      if ((await gitOk(checkedOut, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"])).trim().length > 0) return { kind: "blocked", reason: "integration-worktree-dirty" };
      // `next` descends from `base`, so the only thing that can stop the fast-forward is a branch that moved.
      if (await revParse(checkedOut, "HEAD") !== base) return "moved";
      await gitOk(checkedOut, ["merge", "--ff-only", "--quiet", next]);
      return "ok";
    },
  };
}

async function integrateLocal(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration, scheme: Extract<Scheme, { delivery: "local" }>, tip: string): Promise<Outcome> {
  const pending = reentry(integration);
  if (pending !== null) {
    const current = await refTip(repo, `refs/heads/${scheme.target}`);
    if (current !== null && (current === pending.new || await isAncestor(repo, pending.new, current))) return { kind: "done", tip: pending.tip, integrated: pending.new };
  }
  return computeAndPublish(deps, repo, groupId, integration, scheme.method, tip, localDelivery(repo, scheme));
}

/** An exact-parent group is one target CAS, even when it names many source branches. */
async function integrateHistory(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration,
  scheme: Extract<Scheme, { delivery: "local" }>, tip: string): Promise<Outcome | null> {
  const delivery = localDelivery(repo, scheme);
  const published = integration.historyPublished;
  if (published !== undefined) {
    if (published.groupTip !== tip) return { kind: "blocked", reason: "history-group-tip-moved-after-publication" };
    const current = await delivery.readBase();
    if (current === (integration.historyReconciledTargetTip ?? published.targetTip)) return null;
    return { kind: "blocked", reason: "history-target-moved-after-publication" };
  }
  const bindingsMatch = (chain: HistoryChain): boolean => chain.contractHash === integration.schemeHash && chain.groupTip === tip
    && chain.merges.length === (integration.historyBindings?.length ?? 0)
    && chain.merges.every(merge => integration.historyBindings?.some(binding => binding.taskId === merge.taskId
      && binding.runId === merge.runId && binding.sourceRef === merge.sourceRef && binding.sourceSha === merge.sourceSha));
  const pending = reentry(integration);
  if (pending !== null) {
    if (pending.history === undefined || pending.tip !== tip || pending.base !== pending.history.base
      || pending.new !== pending.history.targetTip || !(await verifyHistoryChain(repo, pending.history)))
      return { kind: "blocked", reason: "history-pending-invalid" };
    const current = await delivery.readBase();
    if (current === pending.new) return bindingsMatch(pending.history) ? { kind: "done", tip, integrated: pending.new }
      : { kind: "blocked", reason: "history-source-moved-after-publication" };
    if (await isAncestor(repo, pending.new, current)) return { kind: "blocked", reason: "history-target-moved-after-publication" };
    if (current === pending.base && bindingsMatch(pending.history)) {
      const answer = await delivery.publish(pending.new, pending.base);
      if (answer === "ok") { crash(deps, "after-publish"); return { kind: "done", tip, integrated: pending.new }; }
      if (answer !== "moved") return answer;
    } else if (current !== pending.base && !(await isAncestor(repo, pending.base, current))) {
      return { kind: "blocked", reason: "history-target-diverged" };
    }
    if (!recordPending(deps, groupId, integration.schemeHash, null)) return { kind: "dropped" };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const base = await delivery.readBase();
    const built = await buildHistoryChain(repo, groupId, base, tip, integration);
    if (built.kind === "blocked") return built;
    if (!(await verifyHistoryChain(repo, built.chain))) return { kind: "blocked", reason: "history-generated-chain-invalid" };
    const result = await writeAheadAndPublish(deps, groupId, integration, tip, base, built.chain.targetTip, delivery, built.chain);
    if (result !== "moved") return result;
  }
  return TARGET_MOVED;
}

/** The worktree of the target repository that has `ref` checked out, if any. */
export async function worktreeOf(repo: string, ref: string): Promise<string | null> {
  let path: string | null = null;
  for (const line of (await gitOk(repo, ["worktree", "list", "--porcelain"])).split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
    else if (line === `branch ${ref}` && path !== null) return path;
  }
  return null;
}

/** `push-target`: `new` computed on the freshly fetched `<remote>/<target>` and pushed there, never forced. */
export function pushTargetDelivery(repo: string, groupId: string, scheme: Extract<Scheme, { delivery: "push-target" }>): Delivery {
  return {
    readBase: () => fetchInto(repo, scheme.remote, scheme.target, fetchedRefOf(groupId, "target")),
    publish: async (next) => {
      const pushed = await pushPorcelain(repo, scheme.remote, `${next}:refs/heads/${scheme.target}`);
      if (pushed === "moved") return "moved";
      return pushFailure(pushed) ?? "ok";
    },
  };
}

async function integratePushTarget(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration, scheme: Extract<Scheme, { delivery: "push-target" }>, tip: string): Promise<Outcome> {
  if (!(await remoteConfigured(repo, scheme.remote))) return { kind: "blocked", reason: "integration-remote-missing" };
  const pending = reentry(integration);
  if (pending !== null && await remoteHas(repo, scheme.remote, scheme.target, pending.new, fetchedRefOf(groupId, "target"))) return { kind: "done", tip: pending.tip, integrated: pending.new };
  return computeAndPublish(deps, repo, groupId, integration, scheme.method, tip, pushTargetDelivery(repo, groupId, scheme));
}

/**
 * spec §7, a resolution that finished with no markers: `new` is the resolved tree as a merge (parents base, tip) or as
 * one squash commit on base, then §6.1 from step 3. A base that moved since the conflict discards it (the integration
 * starts over at idle and may conflict again). Answers whether the record moved.
 */
export async function finishResolvedIntegration(deps: IntegrationDeps, repo: string, groupId: string, integration: GroupIntegration, tree: string): Promise<boolean> {
  const scheme = integration.scheme as Extract<Scheme, { delivery: "local" | "push-target" }>, conflict = integration.conflict!;
  const delivery = scheme.delivery === "local" ? localDelivery(repo, scheme) : pushTargetDelivery(repo, groupId, scheme);
  let outcome: Outcome;
  try {
    const base = await delivery.readBase();
    if (base !== conflict.base) outcome = { kind: "discarded" };
    else {
      const next = scheme.method === "merge"
        ? (await gitOk(repo, [...ORCA_IDENTITY, "commit-tree", tree, "-p", base, "-p", conflict.tip, "-m", `orca: integrate ${groupId}`])).trim()
        : (await gitOk(repo, [...ORCA_IDENTITY, "commit-tree", tree, "-p", base, "-m", await squashMessage(repo, groupId, integration, base, conflict.tip)])).trim();
      const published = await writeAheadAndPublish(deps, groupId, integration, conflict.tip, base, next, delivery);
      outcome = published === "moved" ? { kind: "discarded" } : published;
    }
  } catch (error) {
    // A crash (Crashed) is rethrown by failureOutcome like anything else it does not name.
    outcome = failureOutcome(error, scheme, null, new Set());
  }
  const settled = await settleAndNote(deps, groupId, integration.schemeHash, outcome);
  // Kanban spec 2026-10-20 §9a.2: an integration conflict an agent resolved is reported to the person as a flagged
  // decision once it is integrated. It has no ledger line, so the flag is keyed by the conflict's attempt.
  if (settled && outcome.kind === "done") {
    write(deps, () => flagDecision(deps.store, {
      decisionId: `integration-conflict:${groupId}:${conflict.attempt}`, groupId, runId: null, source: "integration-conflict",
      reason: `an agent resolved the conflict integrating ${groupId} in ${conflict.paths.join(", ") || "(no paths named)"}`.slice(0, 2048),
      evidence: [`conflict ${conflict.key}`, `base ${conflict.base}`, `tip ${conflict.tip}`, ...conflict.paths.slice(0, 29)],
      by: ORCHESTRATION_ACTOR, at: new Date(deps.now()).toISOString(),
    }));
  }
  return settled;
}

/** settle, then (ruling C22) a debug group's correction closed by what a success carried. Both settling paths use it. */
async function settleAndNote(deps: IntegrationDeps, groupId: string, hash: string, outcome: Outcome): Promise<boolean> {
  if (!settle(deps, groupId, hash, outcome)) return false;
  if (outcome.kind === "done") await noteCorrectionClosed(deps, groupId);
  return true;
}

/** The write-ahead record (null clears it), only while the group still has this scheme. */
function recordPending(deps: IntegrationDeps, groupId: string, hash: string, pending: GroupIntegration["pending"], still: (group: ReturnType<typeof readGroup>) => boolean = () => true): boolean {
  return write(deps, () => {
    const group = readGroup(deps.store, groupId);
    const current = readGroupIntegration(group);
    if (current === null || current.schemeHash !== hash || !still(group)) return false;
    saveGroup(deps.store, { ...group, integration: { ...current, pending } } as typeof group);
    return true;
  });
}

/**
 * spec §6.1 step 6 and §6.5: one write that re-reads the group; a record whose scheme changed meanwhile is dropped (the
 * new scheme starts over). Answers whether the record moved to a new state.
 */
function settle(deps: IntegrationDeps, groupId: string, hash: string, outcome: Outcome): boolean {
  if (outcome.kind === "dropped") return false;
  return write(deps, () => {
    const group = readGroup(deps.store, groupId);
    const current = readGroupIntegration(group);
    if (current === null || current.schemeHash !== hash) return false;
    let next: GroupIntegration;
    switch (outcome.kind) {
      case "done":
        // A success ends any conflict: the record and its resolution go (and the pass then removes its copies, spec §7).
        if (current.pending?.history && (current.pending.history.targetTip !== outcome.integrated || current.pending.history.groupTip !== outcome.tip))
          throw new ControlError("recovery-blocked", "history-pending-invalid");
        next = { ...current, lastIntegrated: outcome.tip, integratedCommit: outcome.integrated, pending: null, state: "idle", reason: null, retryAfter: null, transient: 0, transientReason: null,
          // Delivery tail Correction 1.3: which tip a newly published commit was made for; kept when nothing new was published.
          integratedFor: outcome.integrated !== null && outcome.integrated !== current.integratedCommit ? outcome.tip : (current.integratedFor ?? null),
          conflict: null, resolution: null, ...(current.pending?.history === undefined ? {} : { historyPublished: current.pending.history }),
          ...(outcome.pr === undefined ? {} : { pr: outcome.pr }) };
        break;
      case "blocked":
        // A finished resolution's record goes with it (fix round 1, F1): it must not outlive a retry or the next conflict.
        next = { ...current, state: "blocked", reason: outcome.reason,
          // A history CAS may already have published its whole chain; never discard its sole re-entry evidence on a block.
          // Working-tree delivery spec §4.4 step 11: a working-tree write-ahead stays too -- paths an attempt already wrote
          // to its tip must stay writable for the next one (`was` holds `pending.tip`).
          pending: current.pending?.history || current.scheme.delivery === "working-tree" ? current.pending : null,
          retryAfter: null, transient: 0, transientReason: null, resolution: null };
        break;
      case "conflict": {
        // spec §7: recorded with its materialised copy, and nothing is dispatched until an owner approves.
        const attempt = outcome.attempt ?? nextAttempt(deps.store, groupId, current);
        next = { ...current, state: "conflict", reason: outcome.materialised === null ? "integration-conflict-unreproducible" : "integration-conflict", pending: null,
          retryAfter: null, transient: 0, transientReason: null, attempts: Math.max(current.attempts, attempt),
          conflict: outcome.materialised ?? { attempt, key: `integrate-${groupId}-${attempt}`, base: outcome.base, tip: outcome.tip, paths: outcome.paths } };
        break;
      }
      case "discarded":
        // spec §7: the base moved while the resolution ran; the next round computes the integration again. A write-ahead
        // record is kept: a target already holding its `new` is then finished, not redone (§6.1 step 2).
        next = { ...current, state: "idle", reason: null, resolution: null };
        break;
      case "transient":
        next = { ...current, retryAfter: deps.now() + backoffMs(current.transient), transient: current.transient + 1,
          transientReason: Buffer.from(outcome.message, "utf8").subarray(0, 500).toString("utf8") };
        break;
    }
    saveGroup(deps.store, { ...group, integration: next } as typeof group);
    // Issue-fixes spec §5.2: a result the pass records; a transient retry only schedules the next try and is not one.
    if (outcome.kind !== "transient") recordActivity(deps.store, { groupId, kind: "integration", body: { state: next.state, reason: next.reason } });
    // Delivery tail spec D5 (#333): a backoff is not a result, but it is said -- what failed and when it is tried again.
    else recordActivity(deps.store, { groupId, kind: "integration-backoff", body: { message: next.transientReason, retryAfter: next.retryAfter, transient: next.transient } });
    return outcome.kind !== "transient";
  });
}
