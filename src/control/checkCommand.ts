import { dispatchedEnv, type DispatchedAs } from "./commandClient.js";
import { git } from "../scheduler/gitExec.js";
import { ChildTimeout, spawnRunChild } from "./integrationGit.js";
import type { CheckRunCommand } from "./driveRecord.js";
import { parseFailureSummary } from "./failureNames.js";
import { cutUtf8 } from "./noChange.js";
import type { AcceptanceFailureAttempt, AcceptanceFailureIdentity, FailureIdentityParseStatus } from "./acceptanceFailureIdentity.js";
import { sameSuiteRetryBranches } from "./fullSuiteRecognition.js";
import { recordSetupTree, restoreSetupTree } from "ccloop/setup-tree";
import { judgeObservations, parseTestOutcomes, type JudgedClassification } from "ccloop/test-outcomes";

/**
 * One command Orca runs itself the way ccloop runs a contract's required checks (runLoop.js runRequiredChecks): `sh -c` in
 * the workspace with the environment inherited unchanged (no profile runs, so nothing reorders its PATH: spec 2026-12-24 P4), `as` the run Orca dispatched (CLI v2 spec §15.3-§15.4:
 * ORCA_DISPATCHED_RUN and ORCA_PERSON_DIR over the inherited variables). Human ruling 2026-11-05 (session e2ad4802, "按你的
 * 建议抽公共函数"): the criteria base run, the reproduce-first check and the integration check all run their setup and
 * check commands through here, so the bound, the environment and what a timeout means cannot drift apart.
 */
export interface CheckFailure {
  command: string; exit: string; tail: string;
  /**
   * Tester #391: the failing test names a node:test output gives (failureNames.ts), for a non-zero exit that printed any.
   * Optional so records written before it still parse; `tail` stays as it always was.
   */
  failures?: string[];
  /** Parsed only from complete, supported TAP output; never from the bounded display tail. */
  failureIdentities?: AcceptanceFailureIdentity[];
  failureIdentityStatus?: FailureIdentityParseStatus;
  identityAttempts?: AcceptanceFailureAttempt[];
  /**
   * Spec 2026-12-02 (test outcomes, Revision 1, V1-b): present only when the check was judged and its first run was red.
   * `exit` stays the first run's exit; `verdict` is what the site acts on (`checkPassed`).
   */
  verdict?: "pass" | "fail";
  judgment?: CheckJudgment;
}

/** What the whole re-runs showed, for the record and the views; bounded (20 tests, 240 bytes a name). */
export interface CheckJudgment {
  classification: JudgedClassification;
  /** Every run's exit: the first run, then each whole re-run of the unchanged command. */
  exits: string[];
  tests: Array<{ file: string; testPath: string[] }>;
  /** The failing tests in files the change touched (`intermittent-introduced`). */
  owned?: Array<{ file: string; testPath: string[] }>;
  /** The test and support files the change touched, when they decided the verdict. */
  touchedTestFiles?: string[];
}

/** The verdict a site acts on: a judged check's `verdict`, else its exit. */
export function checkPassed(answer: Pick<CheckFailure, "exit" | "verdict">): boolean {
  return answer.verdict === undefined ? answer.exit === "0" : answer.verdict === "pass";
}

/**
 * Opt-in judgment for one check (V1-b). `changedPaths` is the change's own paths -- the group's diff from its base, or the
 * task's own diff for post-merge and accept-attempt; it is read only after a re-run came back green. Never passed for a
 * setup command, a base run or the reproduce-first check.
 */
export interface CheckJudge { changedPaths: () => Promise<readonly string[]> }

/** The task's own change: its attempt's base and commit. A judged check's ownership is this diff, not the group's (spec Revision 1). */
export interface TaskChange { base: string; attemptSha: string }

/** The judge a task-level check uses: the paths the task's own attempt changed, read in `cwd` (both commits are reachable). */
export function taskChangeJudge(cwd: string, change: TaskChange | null): CheckJudge | undefined {
  return change === null ? undefined : {
    changedPaths: async () => (await git(cwd, ["diff", "--name-only", "-z", change.base, change.attemptSha])).split("\0").filter((line) => line.length > 0),
  };
}

/** Whole re-runs of the unchanged command after a red first run (spec Revision 1: k = 2, each with the full bound). */
export const WHOLE_RERUNS = 2;

const TAIL_CHARS = 2048;
const tail = (text: string): string => text.length <= TAIL_CHARS ? text : text.slice(text.length - TAIL_CHARS);

/**
 * Reviewed acceptance (spec 2026-11-11 §7): the same run, answering every command's exit and output tail -- a passing one
 * too, because an operator-reviewed acceptance records what each setup and check command printed. `exit` is "0" on a pass.
 */
async function executeCheck(cwd: string, command: string, timeoutMs: number, as: DispatchedAs, signal?: AbortSignal): Promise<ExecutedCommand> {
  try {
    const child = await spawnRunChild("sh", ["-c", command], { cwd, timeoutMs, inheritEnv: true, env: dispatchedEnv(as), ...(signal ? { signal } : {}) });
    const output = `${child.stdout}\n${child.stderr}`.trim();
    const exit = String(child.code);
    const parsed = parseTestOutcomes(output, cwd);
    const attempt: AcceptanceFailureAttempt = {
      exit, reportedFailures: parsed.reportedFailures, blockCount: parsed.blockCount, tests: parsed.tests, tail: tail(output),
      ...(exit === "0" ? {} : { failureIdentityStatus: parsed.parseStatus, failureIdentities: parsed.identities }),
    };
    const summaryNames = exit === "0" ? [] : parseFailureSummary(output).failures;
    // vitest, jest and pytest print no `not ok`/`✖` line; their parsed identities name the tests instead.
    const names = summaryNames.length > 0 ? summaryNames : exit === "0" ? [] : parsed.identities.map((identity) => [identity.file, ...identity.testPath].join(" > "));
    const failures = names.slice(0, 20).map((name) => cutUtf8(name, 240));
    return { output, answer: { command, exit, tail: tail(output), ...(failures.length === 0 ? {} : { failures }),
      ...(exit === "0" ? {} : { failureIdentities: parsed.identities, failureIdentityStatus: parsed.parseStatus }), identityAttempts: [attempt] } };
  } catch (error) {
    if (!(error instanceof ChildTimeout)) throw error;
    const exit = `timeout ${timeoutMs} ms`;
    const attempt: AcceptanceFailureAttempt = { exit, failureIdentityStatus: "unsupported", failureIdentities: [], reportedFailures: null, blockCount: 0, tests: null };
    return { output: "", answer: { command, exit, tail: "", identityAttempts: [attempt] } };
  }
}

interface ExecutedCommand { answer: CheckFailure; output: string }

/**
 * Reviewed acceptance (spec 2026-11-11 §7): the same run, answering every command's exit and output tail -- a passing one
 * too, because an operator-reviewed acceptance records what each setup and check command printed. `exit` is "0" on a pass.
 */
export async function runCheckRecorded(cwd: string, command: string, timeoutMs: number, as: DispatchedAs, signal?: AbortSignal, judge?: CheckJudge): Promise<CheckFailure> {
  return (await runCheckObserved(cwd, command, timeoutMs, as, signal, judge)).answer;
}

/** One check as the sites need it: the recorded answer, every run's attempts (with counts) and each run's exit and time. */
export interface ObservedCheck {
  answer: CheckFailure;
  attempts: AcceptanceFailureAttempt[];
  runs: Array<{ exit: string; ms: number }>;
  /** The test count of the run that decided a pass (the first run, or the green re-run); null when none or not printed. */
  passedTests: number | null;
}

export async function runCheckObserved(cwd: string, command: string, timeoutMs: number, as: DispatchedAs, signal?: AbortSignal, judge?: CheckJudge): Promise<ObservedCheck> {
  const runs: Array<{ exit: string; ms: number; answer: CheckFailure }> = [];
  const once = async (): Promise<void> => {
    const started = performance.now();
    const answer = await runOnce(cwd, command, timeoutMs, as, signal);
    runs.push({ exit: answer.exit, ms: Math.round(performance.now() - started), answer });
  };
  await once();
  const first = runs[0]!.answer;
  if (judge !== undefined && first.exit !== "0") {
    for (let rerun = 0; rerun < WHOLE_RERUNS && runs.at(-1)!.exit !== "0"; rerun += 1) await once();
  }
  const attempts = runs.flatMap((run) => run.answer.identityAttempts ?? []);
  const countOf = (answer: CheckFailure): number | null => answer.identityAttempts?.at(-1)?.tests ?? null;
  // An exact `a || a` keeps its branches' attempts on the answer, as it always did (#558); a plain command never had them.
  const { identityAttempts: _internalAttempts, ...stripped } = first;
  const recorded: CheckFailure = sameSuiteRetryBranches(command) === null ? stripped : first;
  if (judge === undefined || first.exit === "0") return { answer: recorded, attempts, runs: runs.map(({ exit, ms }) => ({ exit, ms })), passedTests: first.exit === "0" ? countOf(first) : null };
  const greenIndex = runs.findIndex((run, index) => index > 0 && run.exit === "0");
  let changed: readonly string[] | null = null;
  if (greenIndex > 0) { try { changed = await judge.changedPaths(); } catch { changed = null; } }
  const judged = judgeObservations(runs.map((run) => ({
    exit: run.exit, timedOut: run.exit.startsWith("timeout "),
    parse: { identities: run.answer.failureIdentities ?? [], parseStatus: run.answer.failureIdentityStatus ?? "unsupported", reportedFailures: null, blockCount: 0 },
  })), greenIndex > 0 ? changed : []);
  const bound = (identities: readonly AcceptanceFailureIdentity[]) => identities.slice(0, 20).map((identity) => ({ file: cutUtf8(identity.file, 240), testPath: identity.testPath.map((part) => cutUtf8(part, 240)) }));
  const judgment: CheckJudgment = { classification: judged.classification, exits: runs.map((run) => run.exit), tests: bound(judged.identities),
    ...(judged.owned.length === 0 ? {} : { owned: bound(judged.owned) }),
    ...(judged.touchedTestFiles.length === 0 ? {} : { touchedTestFiles: judged.touchedTestFiles.slice(0, 20).map((path) => cutUtf8(path, 240)) }) };
  return { answer: { ...recorded, verdict: judged.verdict, judgment }, attempts, runs: runs.map(({ exit, ms }) => ({ exit, ms })),
    passedTests: judged.verdict === "pass" && greenIndex > 0 ? countOf(runs[greenIndex]!.answer) : null };
}

/** One run of the command as written (an exact `a || a` runs as its two branches, #558). Keeps `identityAttempts`. */
async function runOnce(cwd: string, command: string, timeoutMs: number, as: DispatchedAs, signal?: AbortSignal): Promise<CheckFailure> {
  const branches = sameSuiteRetryBranches(command);
  if (branches === null) return (await executeCheck(cwd, command, timeoutMs, as, signal)).answer;

  const started = performance.now();
  const executions: ExecutedCommand[] = [];
  for (const branch of branches) {
    const remaining = timeoutMs - Math.ceil(performance.now() - started);
    if (remaining <= 0) {
      const exit = `timeout ${timeoutMs} ms`;
      executions.push({ output: "", answer: { command: branch, exit, tail: "", identityAttempts: [{ exit, failureIdentityStatus: "unsupported", failureIdentities: [], reportedFailures: null, blockCount: 0, tests: null }] } });
      break;
    }
    const execution = await executeCheck(cwd, branch, remaining, as, signal);
    executions.push(execution);
    if (execution.answer.exit === "0") break;
  }
  const attempts = executions.flatMap((execution) => execution.answer.identityAttempts ?? []);
  const red = attempts.filter((attempt) => attempt.exit !== "0");
  const identities = new Map<string, AcceptanceFailureIdentity>();
  for (const attempt of red) for (const identity of attempt.failureIdentities ?? []) identities.set(identity.key, identity);
  const bad = red.find((attempt) => attempt.failureIdentityStatus !== "complete" || (attempt.failureIdentities?.length ?? 0) === 0);
  const status = red.length === 0 ? undefined : bad?.failureIdentityStatus === "unsupported" ? "unsupported" : bad ? "ambiguous" : "complete";
  const failures = [...new Set(executions.filter((execution) => execution.answer.exit !== "0").flatMap((execution) => execution.answer.failures ?? []))].slice(0, 20);
  const final = executions.at(-1)!.answer;
  return {
    command, exit: final.exit, tail: tail(executions.map((execution) => execution.output).filter(Boolean).join("\n")), identityAttempts: attempts,
    ...(failures.length === 0 ? {} : { failures }),
    ...(red.length === 0 ? {} : { failureIdentities: [...identities.values()], failureIdentityStatus: status }),
  };
}

/** Null when the command exits 0; a timeout is a failure and an abort is thrown. Never judged (integration, debug repro). */
export async function runAsCheck(cwd: string, command: string, timeoutMs: number, as: DispatchedAs, signal?: AbortSignal): Promise<CheckFailure | null> {
  const outcome = await runCheckRecorded(cwd, command, timeoutMs, as, signal);
  return outcome.exit === "0" ? null : outcome;
}

/** The name a preparation's failure carries when it is the tree, not a command, that could not be recorded or put back. */
export const SETUP_RESTORE = "(put the worktree back)";

/**
 * What a task's setup did before its checks (spec 2026-12-24 checks decide, S1-S3). `failure`: the first command that
 * failed, by its own name -- what a red check after it is called, never a verdict by itself. `ready` false: the tree could
 * not be recorded or put back, so no check may run in it; `failure` says so.
 */
export interface Preparation { failure: CheckFailure | null; ready: boolean; steps: Array<{ answer: CheckFailure; ms: number }> }

/**
 * The one way Orca prepares a directory for a task's checks, at every site that runs them itself: each setup command runs
 * as a check runs, also after one that failed, and what they changed that Git can see is put back (ignored files stay). An
 * abort is thrown; the caller removes or restores its own directory then.
 */
export async function prepareForChecks(cwd: string, setup: readonly string[], timeoutMs: number, as: DispatchedAs, signal?: AbortSignal): Promise<Preparation> {
  const steps: Preparation["steps"] = [];
  if (setup.length === 0) return { failure: null, ready: true, steps };
  const unready = (error: unknown): Preparation => {
    const answer = { command: SETUP_RESTORE, exit: "restore-failed", tail: tail(error instanceof Error ? error.message : String(error)) };
    return { failure: answer, ready: false, steps: [...steps, { answer, ms: 0 }] };
  };
  let before: Awaited<ReturnType<typeof recordSetupTree>>;
  try { before = await recordSetupTree(cwd); } catch (error) { return unready(error); }
  for (const command of setup) {
    const started = performance.now();
    const answer = await runCheckRecorded(cwd, command, timeoutMs, as, signal);
    steps.push({ answer, ms: Math.round(performance.now() - started) });
  }
  try { await restoreSetupTree(cwd, before); } catch (error) { return unready(error); }
  return { failure: steps.find((step) => step.answer.exit !== "0")?.answer ?? null, ready: true, steps };
}

/** A preparation's steps as a record lists them, and its failure named `setup: <cmd>`. */
export const setupRuns = (prepared: Preparation, prefix = "setup: "): CheckRunCommand[] =>
  prepared.steps.map(({ answer, ms }) => ({ command: `${prefix}${answer.command}`, exit: answer.exit, ms }));
export const setupFailureOf = (prepared: Preparation): CheckFailure | null =>
  prepared.failure === null ? null : { ...prepared.failure, command: `setup: ${prepared.failure.command}` };

/**
 * What a sequence of setup and check commands did: the first failure (null when all passed) and every command that ran --
 * a judged check once per run, so its re-runs are listed with their own exits. `intermittent`: the judged checks that
 * passed only on a re-run, absent when none did.
 */
export interface PostMergeOutcome { failure: CheckFailure | null; commands: CheckRunCommand[]; intermittent?: IntermittentCheck[] }

/** A check that was red first and passed on a whole re-run (V1-b), as records and views carry it. */
export interface IntermittentCheck { command: string; classification: "intermittent" | "intermittent-unidentified"; exits: string[]; tests: Array<{ file: string; testPath: string[] }> }

/**
 * One clause for a block reason or a refusal: why a judged red stayed red, naming the tests or files that decided it.
 * Empty for an unjudged check, or a judged one that was red in every run (the exit already says that).
 */
export function judgmentLine(answer: Pick<CheckFailure, "judgment">): string {
  const judgment = answer.judgment;
  if (judgment === undefined || judgment.classification === "consistent") return "";
  const names = (items: ReadonlyArray<{ file: string; testPath: string[] }>) => items.slice(0, 5).map((item) => [item.file, ...item.testPath].join(" > ")).join("; ");
  const exits = `exits ${judgment.exits.join(", ")}`;
  switch (judgment.classification) {
    case "intermittent-introduced": return ` (${exits}: intermittent, and the change owns it -- ${judgment.owned !== undefined ? `failing tests in files it changed: ${names(judgment.owned)}` : `it changed test support: ${(judgment.touchedTestFiles ?? []).slice(0, 5).join(", ")}`}; make the test deterministic)`;
    case "intermittent-unidentified-touched": return ` (${exits}: intermittent; the failing tests could not be read and the change touched test files: ${(judgment.touchedTestFiles ?? []).slice(0, 5).join(", ")})`;
    case "unobserved": return ` (${exits}: a re-run hit the time bound before any came back green)`;
    case "ownership-unavailable": return ` (${exits}: a re-run was green, but the change's own paths could not be read)`;
    default: return "";
  }
}

export function intermittentOf(answer: CheckFailure): IntermittentCheck | null {
  const judgment = answer.judgment;
  if (answer.verdict !== "pass" || judgment === undefined) return null;
  if (judgment.classification !== "intermittent" && judgment.classification !== "intermittent-unidentified") return null;
  return { command: answer.command, classification: judgment.classification, exits: judgment.exits, tests: judgment.tests };
}

/**
 * Setup commands (prepareForChecks), then checks, each as ccloop runs a required check; the first check that is red stops
 * it, and after a failed setup that red is the setup's failure, never the check's (spec 2026-12-24 S3). Every
 * command that ran is recorded with its exit and wall-clock time (tester follow-up E §4, #245); a setup command is named
 * `setup: <cmd>` there and in the failure.
 */
export async function runCheckSequence(cwd: string, setup: readonly string[], checks: readonly string[], timeoutMs: number, as: Parameters<typeof runCheckRecorded>[3], signal?: AbortSignal, judge?: CheckJudge): Promise<PostMergeOutcome> {
  const prepared = await prepareForChecks(cwd, setup, timeoutMs, as, signal);
  const setupFailure = setupFailureOf(prepared);
  const commands = setupRuns(prepared);
  const intermittent: IntermittentCheck[] = [];
  if (!prepared.ready) return { failure: setupFailure, commands };
  for (const command of checks) {
    const observed = await runCheckObserved(cwd, command, timeoutMs, as, signal, judge);
    for (const run of observed.runs) commands.push({ command, exit: run.exit, ms: run.ms });
    const answer = observed.answer;
    const passed = intermittentOf(answer);
    if (passed !== null) intermittent.push(passed);
    if (!checkPassed(answer)) return { failure: setupFailure ?? answer, commands, ...(intermittent.length === 0 ? {} : { intermittent }) };
  }
  return { failure: null, commands, ...(intermittent.length === 0 ? {} : { intermittent }) };
}

/**
 * Tester follow-up G §6.2 (#269): every check's outcome, not only the first failure's; `tail` only for a non-zero exit.
 * `setupFailure` (spec 2026-12-24 S3): set when setup failed and a check was red after it, or the tree could not be put
 * back. Those red checks are left out of `commands`: they say nothing about the tree.
 */
export interface EveryCheckOutcome { setupFailure: CheckFailure | null; commands: Array<{ command: string; exit: string; ms: number; tail?: string }> }

/**
 * The landing watch's run: setup commands (prepareForChecks), then every check, red or green, so each one's state is known. A setup command is named `setup: <cmd>`.
 */
export async function runEveryCheck(cwd: string, setup: readonly string[], checks: readonly string[], timeoutMs: number, as: Parameters<typeof runCheckRecorded>[3], signal?: AbortSignal): Promise<EveryCheckOutcome> {
  const prepared = await prepareForChecks(cwd, setup, timeoutMs, as, signal);
  const setupFailure = setupFailureOf(prepared);
  const line = (command: string, answer: CheckFailure, ms: number) => ({ command, exit: answer.exit, ms, ...(answer.exit === "0" ? {} : { tail: answer.tail }) });
  const commands: EveryCheckOutcome["commands"] = prepared.steps.map(({ answer, ms }) => line(`setup: ${answer.command}`, answer, ms));
  if (!prepared.ready) return { setupFailure, commands };
  let unreadable = false;
  for (const command of checks) {
    const started = performance.now();
    const answer = await runCheckRecorded(cwd, command, timeoutMs, as, signal);
    if (setupFailure !== null && answer.exit !== "0") { unreadable = true; continue; }
    commands.push(line(command, answer, Math.round(performance.now() - started)));
  }
  return { setupFailure: unreadable ? setupFailure : null, commands };
}
