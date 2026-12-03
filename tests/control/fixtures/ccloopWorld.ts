import { complex1mDefaults } from "../../../src/control/estimator.js";
import { importControlPlanAsync } from "../../../src/control/planImport.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import { canonicalBytes } from "../../../src/control/canonicalJson.js";
import { resolveGroupSelections } from "../../../src/control/agentFreeze.js";
import type { PartialSelection } from "../../../src/control/agentSelection.js";
import type { CrashPoint } from "../../../src/control/executionDriver.js";
import type { ExecutionPort } from "../../../src/control/executionPort.js";
import { readArchivedPlan, readBudgetProposal } from "../../../src/control/queries.js";
import { assembleControlRuntime, type ControlRuntime } from "../../../src/panel/controlAssembly.js";
import { controlRepoKey, resolveControlOptions } from "../../../src/panel/controlOptions.js";
import { readControlGroup } from "../../../src/panel/controlViews.js";
import { profileSnapshot, seedHistoricalFiniteBudget } from "./web.js";
import { describeBudget, scaledBudget } from "../../helpers/loadScale.js";

/**
 * The lines of a log a fake CLI appends to, one per call. A fake's `appendFileSync` creates the file before
 * it writes the line, so a poll can read it empty; that read is "no line yet", not a line "" (it once turned
 * estimateE2E E2 red with `JSON.parse("")`, session 6a4dd7f3).
 */
export const logLines = (path: string): string[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "") : [];

/**
 * The real-ccloop world shared by executionDriverE2E.test.ts (execution driver spec §7.2) and
 * handoffE2E.test.ts (handoff delivery spec §9.2), moved here from the former so the latter imports it
 * rather than copying it (handoff delivery preflight I11). A target repository, a scripted fake codex
 * from the ccloop build ORCA_CCLOOP_BIN points at, a plan, a profile and control options, all under a
 * temporary root; `boot` assembles a control runtime over them.
 *
 * Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the fake codex is an
 * installation in an agents table (`<root>/agents.json`, spec §4.2) handed over as ORCA_AGENTS_TABLE, and every
 * configHash comes from ccloop's own resolution of a selection against that table (spec I3) -- the local copy of
 * ccloop's canonical hash this file used to carry is gone.
 */
export const realBinary = process.env.ORCA_CCLOOP_BIN;

export const g = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * What `ccloop agents detect` would record as an installation's version: the first `\d+.\d+.\d+(-…)?` in the stdout
 * of `[...command, "--version"]` (agent selection plan T1's probeVersion rule). The fakes answer `--version` without
 * logging a call.
 */
export function versionOf(command: string[]): string {
  // Orca ruling review R28 (2026-09-27, wave 5 m-2): a synchronous probe that hangs cannot be interrupted by any
  // timer on this thread, so it carries its own bound (ccloop's probeVersion uses the same 10 s).
  const printed = execFileSync(command[0]!, [...command.slice(1), "--version"], { encoding: "utf8", input: "", timeout: 10_000, killSignal: "SIGKILL" });
  const match = /\d+\.\d+\.\d+(-[\w.]+)?/.exec(printed);
  if (!match) throw new Error(`no version in ${JSON.stringify(printed)}`);
  return match[0];
}

/** What the shipped ccloop answers (pinned in webCcloopSmoke.test.ts); a null window blocks the estimate (D1). */
const CCLOOP_CAPABILITIES = {
  usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable",
  handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null,
} as const;

export interface Task {
  taskId: string; dependsOn?: string[]; targetPaths: string[]; requiredChecks?: string[]; verifierType?: "agent" | "command"; agent?: PartialSelection;
  // Loop plans spec §3.1: a task that names a loop plan instead of a contract file.
  loop?: Record<string, unknown>;
}
/**
 * One fake codex script entry: the files execute writes; ccloop C5 adds how long each phase sleeps first,
 * and ccloop C-3 whether the phase reports its usage before that sleep.
 */
export interface ScriptEntry { files: Record<string, string>; reportedChangedFiles?: string[]; delayMs?: { plan?: number; execute?: number; verify?: number }; usageBeforeDelay?: boolean;
  /** Tester follow-up G §10.2 (ccloop C4): what execute writes into the prompt's "Handoff output directory". */
  handoff?: { "handoff.md"?: string; "summary.md"?: string } }
/**
 * Agent selection (plan T16): a world may also carry ccloop's CLI-level fake claude (tests/fixtures/fake-claude-cli.mjs) as a
 * `claude` installation beside the fake codex, with its own marker and script.
 */
/** Single-call estimate (F15, ccloop's fake claude): the answer to one single call, optionally after a delay, optionally streaming one closed message first. */
export interface SingleCallScriptEntry { output: unknown; delayMs?: { "single-call": number }; usageBeforeDelay?: boolean }
const optionalPolicyWorlds=new WeakSet<ControlRuntime>();
const preReleaseWorlds=new WeakSet<ControlRuntime>();
export interface WorldOptions { tokenPolicy?:"optional-v1";
  /**
   * Ruling (2026-11-12, tester follow-up H): 「这次批准改写所有必要的判据。」 -- a world whose group is created as one before the follow-up G release (no model marker:
   * finite task grants, token-allowance parking), imported in process with `modelVersion: null` -- the payload has no such
   * field, so no production path changes.
   */
  preRelease?: true; claudeScript?: Record<string, ScriptEntry | SingleCallScriptEntry>; /** Single-call estimate: the profile's declared context window (null otherwise, so the estimate stays blocked-capability). */ declaredContextWindowTokens?: number;
  /** Syncskill integration plan Task 6: more variables for the assembled runtime's env (ORCA_SYNCSKILL_BIN and what the fake syncskill reads). */
  env?: NodeJS.ProcessEnv;
  /** Spec 2026-10-15 criterion 4: the panel's estimate mode (soft when absent). */ estimateMode?: "strict" | "soft";
  /**
   * Flow engine spec §5.2 (vault-as-target probe, plan Task 2): the target is a bare repository made like a vault
   * (`git init --bare --shared=0600`), `shared.txt` committed by plumbing, HEAD left unborn, and `orca/g` created at
   * that commit as the explicit start point. The plan file is written into the bare directory (control config trusts
   * a plan file only inside its repository); it is no object of the repository.
   */
  bareTarget?: boolean;
  /**
   * Dir-requirements plan Task 4 (D5): more registered projects beside the world's repository, e.g. a `dir` project. With
   * two projects there is no default state directory, so the control state goes under `<root>/control/panel`.
   */
  extraRepos?: Array<{ projectKey: string; path: string; kind?: "dir" }>;
  /**
   * Multi-directory projects spec §7.1: a second real git repository beside the world's, registered as its own project
   * at `<root>/<dirName>` (a multi run's extra directory). Like `extraRepos`, it moves the state under `<root>/control/panel`.
   */
  multiRepo?: { projectKey: string; dirName: string } }
// *** ERRATUM (2026-10-16, Orca session a852f96a, every-agent requirement chain Task 10) *** on `declaredContextWindowTokens`
// above ("null otherwise, so the estimate stays blocked-capability"): measured on 06f15c53 (ccloop codex/every-agent-chain
// efcd5b3 built), a codex world's import-time estimate is blocked first by
// `agent-selection-rejected:estimator:agent-unselected` (planImport's layer resolution, which predates R7); the window is
// not reached in these worlds. Text above kept verbatim.

/** The codex installation's killGraceMs in every world; handoffE2E's G scenario tells it apart from HANDOFF_EXTRA_GRACE_MS alone. */
export const KILL_GRACE_MS = 5_000;

/**
 * How long each of three parallel predecessors sleeps in execute so that one handoff-stop reaches all three mid-execute
 * (handoffE2E H2, agentSelectionE2E C3). The driver dispatches them one after another, so the last enters execute
 * seconds after the first, and then delivers the three requests one run at a time in its round. Measured (Orca session
 * 9ec98639, 2026-10-21, load 20-30, two H2 at once, 8 runs): first-to-last stagger 3.2-5.5 s and the last delivery
 * 0.6-1.0 s after the stop, leaving 1.6-3.8 s of the former 8 s; under full-suite load the first predecessor finished
 * execute before its request arrived and the run landed or ran verify (the H2 shapes in docs/handoff/known-load-flakes.md).
 * 30 s is the window with headroom; parallelStopPremise names the case where even that is used up.
 */
export const PARALLEL_STOP_HOLD_MS = 30_000;

/**
 * The premise of a parallel stop, checked while its requests settle: no predecessor reached verify (with the agent verifier
 * nothing lands without it). A lost premise is a harness timing failure and is named as one, not waited out as a timeout.
 */
export function parallelStopPremise(scripted: string[]): void {
  if (scripted.some((line) => line.startsWith("verify "))) {
    throw new Error(`premise lost: a predecessor finished its execute before the stop reached it (dispatch stagger used up PARALLEL_STOP_HOLD_MS); scripted=${JSON.stringify(scripted)}`);
  }
}

export type World = Awaited<ReturnType<ReturnType<typeof ccloopWorlds>["world"]>>;

/**
 * One file's worlds: `rootPrefix` names their temporary roots, `epochPrefix` the epochs `boot` assembles
 * under. `removeRoots` is for the file's `afterAll`; `relocateHome` is called inside the file's describe.
 */
export function ccloopWorlds(options: { rootPrefix: string; epochPrefix: string }) {
  const roots: string[] = [];

  async function world(tasks: Task[], script: Record<string, ScriptEntry>, worldOptions: WorldOptions = {}) {
    const root = await realpath(await mkdtemp(join(tmpdir(), options.rootPrefix)));
    roots.push(root);
    const repo = join(root, "target");
    await mkdir(repo);
    // Multi-directory projects spec §7.1: an extra directory of its own, a real repository on main.
    const multiRepo = worldOptions.multiRepo === undefined ? null : join(root, worldOptions.multiRepo.dirName);
    if (multiRepo !== null) {
      await mkdir(multiRepo);
      g(multiRepo, "init", "-q", "-b", "main");
      await writeFile(join(multiRepo, "shared.txt"), "base\n");
      g(multiRepo, "add", "shared.txt");
      g(multiRepo, "commit", "-qm", "base");
    }
    if (worldOptions.bareTarget === true) {
      g(repo, "init", "-q", "--bare", "--shared=0600");
      const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo, input: "base\n", encoding: "utf8" }).trim();
      const tree = execFileSync("git", ["mktree"], { cwd: repo, input: `100644 blob ${blob}\tshared.txt\n`, encoding: "utf8" }).trim();
      g(repo, "update-ref", "refs/heads/orca/g", g(repo, "commit-tree", tree, "-m", "orca: import"), "");
    } else {
      g(repo, "init", "-q", "-b", "main");
      await writeFile(join(repo, "shared.txt"), "base\n");
      g(repo, "add", "shared.txt");
      g(repo, "commit", "-qm", "base");
    }
    const marker = join(root, "codex-marker.json");
    const scriptPath = join(root, "codex-script.json");
    await writeFile(scriptPath, JSON.stringify(script));
    const fakeCodex = resolve(dirname(realBinary!), "..", "tests", "fixtures", "fake-codex.mjs");
    const codexCommand = [process.execPath, fakeCodex, "script", marker, scriptPath];
    const table = join(root, "agents.json");
    // Plan P13: the table object is a value of its own (returned with the world), so a later scenario can add an
    // installation to `agentsTable.installations` and rewrite `table` from it.
    const agentsTable = { schema: "ccloop-agents-table-v1", installations: {
      codex: { kind: "codex", command: codexCommand, version: versionOf(codexCommand), configDir: null, timeoutMs: 120_000, killGraceMs: KILL_GRACE_MS, sandbox: "workspace-write", budgetMode: "soft" },
    } as Record<string, Record<string, unknown>> };
    const claudeMarker = join(root, "claude-marker.json");
    if (worldOptions.claudeScript !== undefined) {
      const claudeScriptPath = join(root, "claude-script.json");
      await writeFile(claudeScriptPath, JSON.stringify(worldOptions.claudeScript));
      const fakeClaude = resolve(dirname(realBinary!), "..", "tests", "fixtures", "fake-claude-cli.mjs");
      const claudeCommand = [process.execPath, fakeClaude, "script", claudeMarker, claudeScriptPath];
      agentsTable.installations.claude = { kind: "claude", command: claudeCommand, version: versionOf(claudeCommand), configDir: null, timeoutMs: 120_000, killGraceMs: KILL_GRACE_MS };
    }
    await writeFile(table, JSON.stringify(agentsTable), { mode: 0o600 });
    const contracts = join(root, "contracts");
    await mkdir(contracts);
    const planTasks = [];
    for (const task of tasks) {
      if (task.loop !== undefined) {
        // Loop plans spec §3.1: the plan file names a loop plan; import expands it (planFile.ts).
        planTasks.push({ taskId: task.taskId, loop: task.loop, dependsOn: task.dependsOn ?? [], targetVersion: 1, ...(task.agent === undefined ? {} : { agent: task.agent }) });
        continue;
      }
      const checks = task.requiredChecks ?? ["true"];
      // Agent by default, so the verify phase's provider call is exercised; E1's task c and T1 use a
      // command verifier, whose verify phase calls no provider. Before ccloop C4 (9a91d2b) that phase
      // reported null usage, Orca booked it as unknown work usage and the run could not settle
      // (settle-incomplete, measured against ccloop 5c05ed3); C4 reports 0.
      const contract = {
        objective: { taskId: task.taskId, goal: `write ${task.targetPaths.join(", ")}`, successCondition: "the files hold the scripted text", nonGoals: [] },
        context: { repoPath: repo, targetPaths: task.targetPaths, relevantDocs: [], buildTestCommands: checks, constraints: [] },
        executionPolicy: { autonomyLevel: "L2", maxAttempts: 1, perAttemptTimeoutMs: 120_000, totalRuntimeBudgetMs: 240_000, tokenBudget: 100_000, worktreeRequired: true, partialOutcomeRecoveryWindowMs: 1_000 },
        safetyPolicy: { allowlistPaths: [], denylistPaths: [], maxFilesTouched: 2, humanGateConditions: [] },
        verification: { verifierType: task.verifierType ?? "agent", requiredChecks: checks, rejectOn: ["failure"], evidenceRequired: [] },
        escalationAndExit: { escalationTargets: [], pauseOn: [], stopOn: [], terminalStates: ["succeeded", "blocked_waiting_human", "exhausted", "cancelled", "failed"] },
      };
      const path = join(contracts, `${task.taskId}.json`);
      await writeFile(path, canonicalBytes(contract));
      planTasks.push({ taskId: task.taskId, contract: path, dependsOn: task.dependsOn ?? [], targetVersion: 1, ...(task.agent === undefined ? {} : { agent: task.agent }) });
    }
    const planPath = join(repo, "plan.json");
    await writeFile(planPath, JSON.stringify({ targetRepo: repo, ccloopBin: realBinary, runsDir: join(root, "unused-runs"), workBranch: "orca/unused", policy: "local-merge", ledgerMode: "out-of-repo", goal: "ship", successConditions: ["the files hold the scripted text"], tasks: planTasks }));
    const snapshot = profileSnapshot();
    snapshot.profile.capabilities = { ...CCLOOP_CAPABILITIES, contextWindowTokens: worldOptions.declaredContextWindowTokens ?? null };
    const profilePath = join(root, "profile.json");
    await writeFile(profilePath, JSON.stringify(snapshot));
    const repoId = controlRepoKey("e2e");
    const repos: Array<{ projectKey: string; path: string; kind?: "dir" }> = [{ projectKey: "e2e", path: repo },
      ...(multiRepo === null ? [] : [{ projectKey: worldOptions.multiRepo!.projectKey, path: multiRepo }]), ...(worldOptions.extraRepos ?? [])];
    const env: NodeJS.ProcessEnv = { ORCA_CONTROL_DIR: join(root, "control"), ORCA_CCLOOP_BIN: realBinary!, ORCA_AGENTS_TABLE: table, ...worldOptions.env };
    const stateDir = worldOptions.extraRepos === undefined && multiRepo === null ? [] : ["--control-state-dir", join(root, "control", "panel")];
    const { rejection, ...control } = resolveControlOptions(["--plan", `plan=${repoId}=${planPath}`, "--profile", profilePath, "--estimator-profile", "all", "--estimate-mode", worldOptions.estimateMode ?? "soft", "--control-wake-ms", "50", ...stateDir], env, repos);
    if (rejection !== null) throw new Error(rejection);
    let epoch = 0;
    // Every runtime this world booted and has not closed; `teardown` shuts each down and closes it, so a
    // failing scenario leaves no pump or driver running into the next one.
    const live = new Set<ControlRuntime>();
    const boot = async (driverCrash?: (point: CrashPoint) => void, wrapPort?: (port: ExecutionPort) => ExecutionPort, seams: { handoffExtraGraceMs?: number } = {}): Promise<ControlRuntime> => {
      const runtime = await assembleControlRuntime({ control, repos, epoch: `${options.epochPrefix}${++epoch}`, env, driverCrash, wrapPort, handoffExtraGraceMs: seams.handoffExtraGraceMs });
      if (runtime === null) throw new Error("the control plane did not assemble");
      live.add(runtime);
      if(worldOptions.tokenPolicy==="optional-v1")optionalPolicyWorlds.add(runtime);
      if(worldOptions.preRelease===true)preReleaseWorlds.add(runtime);
      await runtime.recover();
      return runtime;
    };
    /** A process death: no shutdown, just the store let go. */
    const die = (runtime: ControlRuntime): void => { live.delete(runtime); runtime.close(); };
    const teardown = async (): Promise<void> => {
      for (const runtime of live) {
        live.delete(runtime);
        try { await runtime.shutdown(); } finally { runtime.close(); }
      }
    };
    const lines = logLines;
    /** One line per provider call, the phase only (fake codex's own log). */
    const calls = (): string[] => lines(`${marker}.calls`);
    /** One `<phase> <script key>` line per provider call (ccloop C5): which entry answered it. */
    const scripted = (): string[] => lines(`${marker}.tasks`);
    /** Tester follow-up G (ccloop C4): every script-mode call's phase and full prompt, in call order. */
    const prompts = (): Array<{ phase: string; prompt: string }> => lines(`${marker}.prompts`).map((line) => JSON.parse(line) as { phase: string; prompt: string });
    // Agent selection (plan T16): the same logs per CLI. `.argv` is one JSON array per invocation (ccloop T3); neither
    // fake writes it for a `--version` probe, so nothing is filtered here.
    const markerOf = (kind: "claude" | "codex"): string => (kind === "claude" ? claudeMarker : marker);
    const argv = (kind: "claude" | "codex"): string[][] => lines(`${markerOf(kind)}.argv`).map((line) => JSON.parse(line) as string[]);
    const scriptedOf = (kind: "claude" | "codex"): string[] => lines(`${markerOf(kind)}.tasks`);
    const human = () => ({ symbolic: g(repo, "symbolic-ref", "HEAD"), head: g(repo, "rev-parse", "HEAD"), index: sha256(join(repo, ".git", "index")), file: readFileSync(join(repo, "shared.txt"), "utf8"), status: g(repo, "status", "--porcelain") });
    const worktrees = (): string[] => g(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree "));
    /** Commits orca/g gained over main along its first parent: one per landing. */
    const landings = (): number => Number(g(repo, "rev-list", "--first-parent", "--count", "main..refs/heads/orca/g"));
    const show = (path: string): string => g(repo, "show", `refs/heads/orca/g:${path}`);
    const tip = (): string => g(repo, "rev-parse", "refs/heads/orca/g");
    return { root, repo, repoId, multiRepo, multiRepoId: worldOptions.multiRepo === undefined ? null : controlRepoKey(worldOptions.multiRepo.projectKey),
      table, agentsTable, boot, die, teardown, calls, scripted, prompts, argv, scriptedOf, human, worktrees, landings, show, tip, claudeScriptPath: join(root, "claude-script.json"), claudeMarker };
  }

  const removeRoots = async (): Promise<void> => {
    for (const root of roots) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  /**
   * Rule 17: every ccloop child (control calls, its detached worker, the reconciliation `ccloop run`,
   * fake codex, git) inherits this worker's environment, so HOME and the XDG roots are moved to an
   * empty temporary directory for the whole describe, and each scenario must leave it empty. Call it
   * inside the describe.
   */
  function relocateHome(homePrefix: string): void {
    const saved: Record<string, string | undefined> = {};
    const HOME_KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"] as const;
    let fakeHome = "";
    beforeAll(async () => {
      fakeHome = await realpath(await mkdtemp(join(tmpdir(), homePrefix)));
      roots.push(fakeHome);
      for (const key of HOME_KEYS) saved[key] = process.env[key];
      process.env.HOME = fakeHome;
      for (const key of HOME_KEYS.slice(1)) process.env[key] = join(fakeHome, key.toLowerCase());
    });
    afterAll(() => { for (const key of HOME_KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
    afterEach(() => { expect(tree(fakeHome)).toEqual([]); });
  }

  return { world, removeRoots, relocateHome };
}

export const raw = (runtime: ControlRuntime, commandId: string, verb: string, payload: unknown, target: unknown = { kind: "group", groupId: "g" }) => ({
  schema: "orca-raw-command-v1", commandId, actorId: "human", verb, target, payload,
  // A new group, and a repository setting or operator preferences nobody has set yet, are all at revision 0.
  expectedRevision: verb === "import-plan" || verb === "set-workspace-mode" || verb === "set-agent-preferences" ? 0 : Number(runtime.store.db.prepare("SELECT revision FROM groups WHERE id='g'").get()!.revision),
}) as never;

/**
 * Import, choose the world's installation as the operator's default agent, confirm soft (freezing ccloop's own answer
 * for that selection onto every task, agent selection spec §6.4), optionally widen the token ceiling, start -- through
 * the assembled service.
 */
export async function startGroup(runtime: ControlRuntime, repoId: string, raiseTokens = 0, beforeStart?: () => Promise<void>): Promise<void> {
  const command = raw(runtime, "import", "import-plan", { groupId: "g", repoId, planId: "plan" });
  const imported = preReleaseWorlds.has(runtime)
    ? await (async () => { const release = runtime.service.deps.admissionGate?.enter(); try { return await importControlPlanAsync(runtime.service.deps, command, { modelVersion: null }); } finally { release?.(); } })()
    : await runtime.service.importPlan(command);
  // Ruling (session 3cfc2e73 R3): 「这次批准改写所有必要的判据。」 A planId import has no token limit, so it queues no
  // estimate at all (spec 2026-11-05 §3.3); these worlds never used the import-time estimate (it was blocked-capability).
  expect(imported).toMatchObject({ result: { kind: "imported", estimateId: null, estimateState: "none" } });
  if(!optionalPolicyWorlds.has(runtime))seedHistoricalFiniteBudget(runtime.store,"g");
  // Agent selection spec §6.2 layer 1: the operator's default worker is the world's installation (set after the
  // import, which queued no estimate, as asserted above).
  const preferences = await runtime.service.setAgentPreferences(raw(runtime, "preferences", "set-agent-preferences", { preferences: { defaultAgent: "codex", perAgent: {} } }, { kind: "operator", operatorId: "human" }));
  expect("error" in preferences ? preferences.error : "set").toBe("set");
  const selections = await resolveGroupSelections({ store: runtime.store, port: runtime.port }, "g", "human");
  const hash = runtime.router.list()[0]!.profileHash;
  const confirmed = await runtime.service.confirm(raw(runtime, "confirm", "confirm", {
    planHash: readArchivedPlan(runtime.store, "g").planHash, proposalVersion: readBudgetProposal(runtime.store, "g").proposalVersion, budgetMode: "soft",
    profileIds: { estimator: "all", worker: "all", handoff: "all", goalReview: "all" }, profileHashes: { estimator: hash, worker: hash, handoff: hash, goalReview: hash },
    contextPolicy: { handoffAtContextTokens: null }, selectionsHash: selections.selectionsHash,
    // Ruling: human approved rewriting all necessary criteria (Orca session 9ec98639, 2026-10-21). These worlds start the
    // group by hand below, so it is confirmed "only": a person drives it, and Orca's escalation ladder (system debug
    // task spec 2026-10-21 §3.1) adds no run of its own to a failed task -- R-F's person's retry stays the only one.
    hold: true,
  }));
  expect("error" in confirmed ? confirmed.error : "confirmed").toBe("confirmed");
  if (raiseTokens > 0) {
    const limit = readControlGroup(runtime.store, runtime.epoch, "g").ledger.groupLimit;
    const raised = runtime.service.setLimit(raw(runtime, "raise", "set-limit", { limit: { ...limit, tokens: (limit.tokens??complex1mDefaults(readArchivedPlan(runtime.store,"g").plan.tasks.length).limit.tokens)+raiseTokens } }));
    expect("error" in raised ? raised.error : "raised").toBe("raised");
  }
  // Ruling review R3: a criterion may change the world between confirmation and start (a CLI upgrading itself).
  await beforeStart?.();
  const started = await runtime.service.start(raw(runtime, "start", "start", {}));
  expect("error" in started ? started.error : "started").toBe("started");
}

export interface RunRow { runId: string; task: string; body: Record<string, any> }
export const workRuns = (runtime: ControlRuntime): RunRow[] => runtime.store.db.prepare("SELECT id,work_item_id,body FROM runs WHERE group_id='g' ORDER BY id").all()
  .map((row) => ({ runId: String(row.id), task: String(row.work_item_id), body: JSON.parse(String(row.body)) }))
  .filter((row) => row.body.phase === "work");

/**
 * Polls `predicate` until it holds. `ms` is the budget written for an idle machine; it is stretched by the load read at
 * the start of the wait (tests/helpers/loadScale.ts: never shortened, at most LOAD_SCALE_CAP times), so a gate under heavy
 * load does not go red on a wait that only ran out, while a predicate that never holds still throws within the cap. The
 * message names the time waited, the polls and the budget with its load, and keeps "before the deadline" so
 * scripts/failureBuckets.mjs files it as a timeout.
 */
export async function until(predicate: () => boolean, ms: number, what: string, poll = 100): Promise<void> {
  const budget = scaledBudget(ms);
  const started = Date.now();
  const deadline = started + budget.ms;
  let polls = 0;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what} before the deadline: waited ${Date.now() - started} ms over ${polls} polls, ${describeBudget(budget)}`);
    await new Promise((resolve) => setTimeout(resolve, poll));
    polls += 1;
  }
}

/** A run that stopped moving on its own is a failure to report by its reason, not a timeout to wait out. */
export function noBlocked(runtime: ControlRuntime): void {
  const blocked = workRuns(runtime).filter((run) => run.body.state === "blocked");
  if (blocked.length > 0) throw new Error(`blocked: ${blocked.map((run) => `${run.task}=${run.body.drive?.blockedReason}`).join(", ")}`);
}

/** Every file and directory under `dir`, relative, sorted. */
function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}
