import { realpathSync } from "node:fs";
import { z } from "zod";
import { sha256Canonical } from "./canonicalJson.js";
import { reconcileRecordSchema } from "./driveRecord.js";
import { ControlError } from "./errors.js";
import { safeInteger } from "./schema.js";
import type { ControlStore } from "./store.js";
import { historyExpectationSchema, integrationSchemeSchema } from "./webProtocol.js";
import { historyBindingSchema, historyChainSchema } from "./historyExpectation.js";
import { ChildSpawnFailed, ChildTimeout, runChild } from "./integrationGit.js";
import { readRepositorySettingsBody } from "./repositorySettingsRecord.js";

/** Integration spec §3: what happens to a group's work once it lands on `orca/<g>`. The schema is the protocol's. */
export { integrationSchemeSchema };
export type IntegrationScheme = z.infer<typeof integrationSchemeSchema>;
export type HistoryExpectation = z.infer<typeof historyExpectationSchema>;
export type Trigger = Extract<IntegrationScheme, { trigger: unknown }>["trigger"];

/** The declared order must also be the plan's dependency order, or tasks could land in the wrong order. */
export function validateHistoryTasks(expectation: HistoryExpectation, tasks: ReadonlyArray<{ taskId: string; dependencyTaskIds: readonly string[] }>): void {
  const byId = new Map(tasks.map(task => [task.taskId, task]));
  for (const { taskId } of expectation.sourceRefs) if (!byId.has(taskId)) throw new ControlError("integration-history-invalid", `task:${taskId}`);
  const dependsOn = (taskId: string, before: string, seen = new Set<string>()): boolean => {
    if (seen.has(taskId)) return false;
    seen.add(taskId);
    return (byId.get(taskId)?.dependencyTaskIds ?? []).some(id => id === before || dependsOn(id, before, seen));
  };
  for (let i = 1; i < expectation.sourceRefs.length; i++) {
    const previous = expectation.sourceRefs[i - 1]!.taskId, current = expectation.sourceRefs[i]!.taskId;
    if (!dependsOn(current, previous)) throw new ControlError("integration-history-invalid", `order:${previous}:${current}`);
  }
}
export type Method = Extract<IntegrationScheme, { method: unknown }>["method"];

/** Integration spec §3.1: the repository default; absent is keep (ruling R5), at the settings body's revision. */
export function readIntegrationDefault(store: ControlStore, repoId: string): { scheme: IntegrationScheme; revision: number } {
  const body = readRepositorySettingsBody(store, repoId);
  return { scheme: body?.integration ?? { delivery: "keep" }, revision: body?.revision ?? 0 };
}

/**
 * Working-tree delivery spec §4.2: whether a person stored a default for the repository (a stored `keep` included);
 * absent is "never chosen", which the first-use question reads.
 */
export function integrationChosen(store: ControlStore, repoId: string): boolean {
  return readRepositorySettingsBody(store, repoId)?.integration !== undefined;
}

/**
 * §8, the pattern half: git's own check-ref-format is the other half (checkBranchName). The spec's "no `@{`" needs no
 * clause of its own: the pattern admits neither `@` nor `{`.
 */
export function validBranchName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(name)
    && !name.includes("..") && !name.includes("//")
    && !name.endsWith("/") && !name.endsWith(".") && !name.endsWith(".lock");
}

export function validRemoteName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name);
}

export function schemeHash(scheme: IntegrationScheme): string {
  return sha256Canonical(scheme);
}

/**
 * The checks a scheme can fail that are not about the scheme: git could not answer (it could not be started, or it
 * outlived ORCA_INTEGRATION_TIMEOUT_MS), or the repository's trusted path could not be resolved. They are refused as
 * integration-preflight-failed naming the check, never as a bad name or a missing remote.
 */
export const GIT_CHECK = "git";
export const REPOSITORY_CHECK = "repository";
export const ENVIRONMENT_CHECKS: ReadonlySet<string> = new Set([GIT_CHECK, REPOSITORY_CHECK]);

/** git did not answer; the check it was serving is reported as GIT_CHECK. */
class GitUnanswered extends Error {}

/** One quiet git child in the target repository on the shared integration runner (integrationGit.ts). */
async function runGit(repo: string, args: string[]): Promise<{ ok: boolean; code: number; stdout: string }> {
  try {
    const answer = await runChild("git", args, { cwd: repo, quiet: true });
    return { ok: answer.code === 0, code: answer.code, stdout: answer.stdout };
  } catch (error) {
    if (error instanceof ChildTimeout || error instanceof ChildSpawnFailed) throw new GitUnanswered(error.message);
    throw error;
  }
}

/** A check run whose git did not answer names GIT_CHECK. */
async function orGitCheck(check: () => Promise<string | null>): Promise<string | null> {
  try { return await check(); } catch (error) { if (error instanceof GitUnanswered) return GIT_CHECK; throw error; }
}

/**
 * §8: the pattern, and `git check-ref-format --branch <name>` printing the name unchanged. The pattern already refuses a
 * leading `-`, so the name cannot be read as an option (git 2.50 refuses a `--` separator for --branch).
 */
export async function checkBranchName(repo: string, name: string): Promise<boolean> {
  if (!validBranchName(name)) return false;
  const answer = await runGit(repo, ["check-ref-format", "--branch", name]);
  return answer.ok && answer.stdout === `${name}\n`;
}

/** The raw configured URL (not `git remote get-url`, which applies insteadOf); null when the remote is not configured. */
export async function remoteUrl(repo: string, remote: string): Promise<string | null> {
  const answer = await runGit(repo, ["config", "--get", `remote.${remote}.url`]);
  return answer.ok ? answer.stdout.trim() : null;
}

/**
 * Controller ruling (Task 7): the target a repository with no scheme yet is offered, as spec §3 names the default for
 * remote `origin` -- the branch refs/remotes/origin/HEAD points at, else the current branch, else none (a detached HEAD,
 * or git did not answer). Only local refs are read: no network.
 */
export async function suggestedTarget(repo: string): Promise<string | null> {
  const prefix = "refs/remotes/origin/";
  try {
    const remoteHead = await runGit(repo, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
    const pointed = remoteHead.stdout.trim();
    if (remoteHead.ok && pointed.startsWith(prefix)) return pointed.slice(prefix.length);
    const head = await runGit(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    return head.ok ? head.stdout.trim() : null;
  } catch (error) {
    if (error instanceof GitUnanswered) return null;
    throw error;
  }
}

/** Target diagnostics use local refs only; remote-tracking refs are not proof of the current remote state. */
export async function targetFailureDetail(repo: string, scheme: Exclude<IntegrationScheme, { delivery: "keep" | "working-tree" }>, groupId: string): Promise<string> {
  let branches: string[] | null = null;
  try {
    const refs = await runGit(repo, ["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"]);
    if (refs.ok) branches = refs.stdout.split("\n").filter(Boolean);
  } catch (error) { if (!(error instanceof GitUnanswered)) throw error; }
  const suggested = await suggestedTarget(repo);
  const local = branches === null ? "local branches unavailable (git failed)" : branches.length === 0 ? "local branches: none" : `local branches: ${branches.join(", ")}`;
  const remote = "remote" in scheme ? `; remote ${JSON.stringify(scheme.remote)} target was not found; remote branches unknown` : "; local target could not be verified";
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const history = scheme.delivery === "local" && scheme.historyExpectation
    ? scheme.historyExpectation.sourceRefs.map(source => ` --history-source ${quote(`${source.taskId}=${source.ref}`)}`).join("")
      + (scheme.historyExpectation.artifactPaths ?? []).map(path => ` --history-artifact ${quote(path)}`).join("") : "";
  const flags = `--delivery ${scheme.delivery} --trigger ${scheme.trigger}${"method" in scheme ? ` --method ${scheme.method}` : ""} --target ${quote("<existing-target>")}${"remote" in scheme ? ` --remote ${quote(scheme.remote)}` : ""}${history}`;
  return `target: ${scheme.delivery}/target ${JSON.stringify(scheme.target)} in ${JSON.stringify(repo)}; ${local}${remote}; suggestedTarget: ${suggested === null ? "unknown" : JSON.stringify(suggested)}; replace <existing-target> with your chosen branch\norca group set-integration ${quote(groupId)} ${flags} --as-person`;
}

/** §3.3, the setters' check: null when the scheme may be stored, else the name of the check it failed. */
export function checkScheme(repo: string, scheme: IntegrationScheme): Promise<string | null> {
  return orGitCheck(() => schemeCheck(repo, scheme));
}

async function schemeCheck(repo: string, scheme: IntegrationScheme): Promise<string | null> {
  if (scheme.delivery === "keep") return null;
  if (scheme.delivery === "working-tree") return workingTreeCheck(repo);
  if ("remote" in scheme && !validRemoteName(scheme.remote)) return "remote-name";
  // Final review Minor 5: `orca/` is Orca's own namespace (every group's work branch); a target there is refused.
  if (scheme.target.startsWith("orca/") || !(await checkBranchName(repo, scheme.target))) return "target-name";
  if (!("remote" in scheme)) return null;
  const url = await remoteUrl(repo, scheme.remote);
  if (url === null) return "remote-missing";
  if (scheme.delivery === "github-pr" && githubRepoOf(url) === null) return "remote-not-github";
  return null;
}

/**
 * Working-tree delivery spec §4.1: the registered path must be the top level of a non-bare work tree -- git answers
 * `--is-inside-work-tree` with `true` and `--show-toplevel` is the registered path's realpath. Else working-tree-missing.
 */
async function workingTreeCheck(repo: string): Promise<string | null> {
  let real: string;
  try { real = realpathSync(repo); } catch { return "working-tree-missing"; }
  const inside = await runGit(repo, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") return "working-tree-missing";
  const top = await runGit(repo, ["rev-parse", "--show-toplevel"]);
  return top.ok && top.stdout.replace(/\n$/, "") === real ? null : "working-tree-missing";
}

/** The GitHub repository a remote URL names: https, scp-like and ssh:// shapes on github.com; anything else is null. */
export function githubRepoOf(remoteUrl: string): { host: string; slug: string } | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(remoteUrl);
  return match === null ? null : { host: "github.com", slug: `${match[1]}/${match[2]}` };
}

/**
 * §3.3, confirm's preflight: the setters' check, then the target branch exists (the local ref for `local`; otherwise
 * `ls-remote` of it, which also tells a remote that does not answer), `squash` needs git 2.40
 * (`merge-tree --merge-base`), `github-pr` needs `gh auth status` for the remote's host. Null when every check passed,
 * else the name of the first that failed.
 */
export function preflightScheme(repo: string, scheme: IntegrationScheme, ghBin: string): Promise<string | null> {
  return orGitCheck(() => preflight(repo, scheme, ghBin));
}

async function preflight(repo: string, scheme: IntegrationScheme, ghBin: string): Promise<string | null> {
  const failed = await schemeCheck(repo, scheme);
  if (failed !== null || scheme.delivery === "keep" || scheme.delivery === "working-tree") return failed;
  if (scheme.delivery === "local") {
    if (!(await runGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${scheme.target}`])).ok) return "target";
  } else {
    // Final review Minor 2: ls-remote, not fetch -- nothing of the person's (FETCH_HEAD, refs/remotes/*) is written. It
    // exits 2 when the remote answers without the branch, anything else non-zero when the remote does not answer.
    const listed = await runGit(repo, ["ls-remote", "--quiet", "--exit-code", scheme.remote, `refs/heads/${scheme.target}`]);
    if (!listed.ok) return listed.code === 2 ? "target" : "remote";
  }
  if ("method" in scheme && scheme.method === "squash" && !gitAtLeast((await runGit(repo, ["--version"])).stdout, 2, 40)) return "git-version";
  if (scheme.delivery === "github-pr") {
    // schemeCheck has just parsed this URL as a GitHub one; a remote changed since is judged again here.
    const github = githubRepoOf((await remoteUrl(repo, scheme.remote)) ?? "");
    if (github === null) return "remote-not-github";
    const authenticated = await runChild(ghBin, ["auth", "status", "--hostname", github.host], { cwd: repo }).then((answer) => answer.code === 0, () => false);
    if (!authenticated) return "gh-auth";
  }
  return null;
}

function gitAtLeast(versionOutput: string, major: number, minor: number): boolean {
  const match = /^git version (\d+)\.(\d+)/.exec(versionOutput);
  return match !== null && (Number(match[1]) > major || (Number(match[1]) === major && Number(match[2]) >= minor));
}

const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
/** §4: the group's integration record, in the group body only for a non-keep scheme. */
const groupIntegrationSchema = z.object({
  scheme: integrationSchemeSchema, schemeHash: z.string().regex(/^[a-f0-9]{64}$/), frozen: z.boolean(),
  /** Bound source identities; absent on every ordinary integration. */
  historyBindings: z.array(historyBindingSchema).optional(),
  /** Reopening a no-change source withdraws its active binding without deleting the historical proof. */
  historyWithdrawnBindings: z.array(z.object({ binding: historyBindingSchema,
    withdrawal: z.object({ commandId: z.string().min(1), by: z.string().min(1), at: safeInteger }).strict() }).strict()).optional(),
  /** One fully published chain; a later target may advance, but only append-only and recorded separately. */
  historyPublished: historyChainSchema.optional(),
  historyReconciledTargetTip: commit.optional(),
  lastIntegrated: commit.nullable(), integratedCommit: commit.nullable(),
  /**
   * Delivery tail spec 2026-11-17 (Correction 1.3): the tip `integratedCommit` was made for -- written only when a delivery
   * published a new commit, so a pass that found the tip already in the target leaves it naming the earlier tip. Absent
   * on records written before it.
   */
  integratedFor: commit.nullable().optional(),
  state: z.enum(["idle", "blocked", "conflict", "resolving"]), reason: z.string().nullable(),
  pending: z.object({ schemeHash: z.string().regex(/^[a-f0-9]{64}$/), tip: commit, base: commit, new: commit,
    history: historyChainSchema.optional() }).strict().nullable(),
  conflict: z.object({ attempt: safeInteger, key: z.string(), base: commit, tip: commit, paths: z.array(z.string()) }).strict().nullable(),
  resolution: reconcileRecordSchema.nullable(),
  pr: z.object({ url: z.string(), number: safeInteger, ready: z.boolean() }).strict().nullable(),
  retryAfter: safeInteger.nullable(),
  /** Consecutive transient failures; drives the backoff, 0 after any success. */
  transient: safeInteger,
  /** Delivery tail spec D5 (#333): the last transient failure's message (cut at 500 bytes), null after any other outcome. */
  transientReason: z.string().nullable().optional(),
  /**
   * Final review C1: the conflict attempts this record has numbered so far. Never reset (a success or a scheme change
   * clears `conflict`, not this), so an attempt's key, copy, runs directory and outbox entry are never reused. A record
   * stored before the counter existed reads 0.
   */
  attempts: safeInteger.default(0),
}).strict();
export type GroupIntegration = z.infer<typeof groupIntegrationSchema>;

/** §3.1: the group's record; null is keep (no field, ruling R5). A record that does not parse blocks the group by name. */
export function readGroupIntegration(group: unknown): GroupIntegration | null {
  if (typeof group !== "object" || group === null || !Object.hasOwn(group, "integration")) return null;
  const parsed = groupIntegrationSchema.safeParse((group as { integration: unknown }).integration);
  if (!parsed.success) throw new ControlError("recovery-blocked", "group-integration-invalid");
  return parsed.data;
}

/** §3.1, §4: a fresh record for a scheme copied into a group (unfrozen until confirm); null for keep. */
export function newGroupIntegration(scheme: IntegrationScheme): GroupIntegration | null {
  if (scheme.delivery === "keep") return null;
  return {
    scheme, schemeHash: schemeHash(scheme), frozen: false, lastIntegrated: null, integratedCommit: null, state: "idle", reason: null,
    pending: null, conflict: null, resolution: null, pr: null, retryAfter: null, transient: 0, attempts: 0,
  };
}
