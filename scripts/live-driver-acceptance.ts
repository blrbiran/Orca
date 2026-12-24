// Live acceptance of the execution driver (spec docs/superpowers/specs/2026-09-25-execution-driver-design.md,
// §1 "real codex live acceptance belongs to the human"). One soft Web group, one task, driven from import to
// settle through the assembled control runtime -- the same service, wake pump and driver loop `orca panel`
// mounts, without HTTP -- against a real ccloop build (ORCA_CCLOOP_BIN, containing C1-C4) and a selected
// real or fixture agent. Exit 0 only if every check in `checks` holds; summary.json in
// --output records each check, the ledger, and every usage number copied from ccloop's evidence.
//
// Real --codex, --claude and --omp modes may SPEND MONEY: nothing here caps dollars. The caps are tokens and time, all soft or
// best-effort: the contract tokenBudget (checked at phase end), the group token limit (a breach blocks new
// work, it does not stop a running phase), codex timeoutMs per phase, and the outer --deadline-ms watchdog,
// which kills every codex process group ccloop registered.
//
// Rule 17: Orca's own writes all go under --output (ORCA_CONTROL_DIR, ORCA_CORRECTIONS_DIR); ~/.orca is
// snapshotted and must not change. ccloop's cache (CCLOOP_CACHE_DIR: agent catalog, codex private home) defaults to
// <output>/ccloop-cache in every mode when the caller has not set it. Existing real Codex/Claude modes retain their
// historical HOME behavior.
// For --omp, the caller must redirect HOME/XDG and pass a private copied --omp-config-dir; this script checks
// the absolute path but does not create or copy the operator's OMP credentials.
//
// usage: tsx scripts/live-driver-acceptance.ts --ccloop-bin <abs dist/cli.js> --output <new dir>
//          (--codex <abs codex binary> --model <name> | --fake | --claude <abs claude binary> --model <name> | --fake-claude
//           | --omp <abs omp binary> --model <provider/model> --omp-config-dir <private absolute directory> | --fake-omp)
//          [--group-tokens 3000000] [--task-tokens 1000000] [--task-attempts 1] [--active-ms 600000]
//          [--call-usd 2] [--deadline-ms 900000] [--context-window 1000000] [--scenario single|conflict|deadline|requirement|context-handoff|cap-restart|setup-red|model-review] [--handoff-at-context-tokens 40000] [--setup-command <shell command>]
//
// --setup-command gives every task that one setup command (spec 2026-12-24 checks decide). With one that fails and checks
// that do not need it, the run must still land.
//
// --scenario model-review (tester #760): one task lands on the local main, the person's agent preferences are emptied (the
// condition #760 was reported under), and a model review is asked for. It must be confirmed, run and settled by Orca
// alone, with the agent of the group it reviews. What the reviewer finds is recorded, not checked.
//
// --scenario setup-red (spec 2026-12-24 checks decide S4, S7): the setup command fails and the check needs the program it
// was to install, which the agent cannot put on PATH. The run must stop for a person naming the setup command, land
// nothing, and the ladder must leave it out as `setup-failed` instead of paying for another try that meets the same setup.
//
// --context-window sets the operator's contextWindow for the agent (claude: 1000000 is `--model <model>[1m]`, spelled
// by ccloop). --scenario conflict runs two tasks that both append a line to the same file from the same base, so the
// second to land conflicts and is reconciled by `ccloop run --agents` under the group's reconcile slot.
//
// --scenario deadline (claude kinds only; Orca claude stream usage (2026-09-27), spec §6.4): the one path that round
// exists for, run end to end. One task writes five files one at a time, so its execute is still running once claude
// has closed its first message; the script then issues handoff-stop with a deadline 2 s out, so ccloop cuts that
// execute instead of waiting for it. The cut phase answers no tokenUsage, only the usage ccloop's runner observed in
// the stream (observed-usage.json); Orca must book it (the run is not usage-unknown), park the run recoverable, and
// the panel's resume must continue it to a landing. Every step reads what D1 in tests/control/agentSelectionE2E.test.ts
// reads, and the checks fail -- not pass by accident -- if the execute finished before the deadline.
//
// --scenario cap-restart (claude kinds only; #718, spec 2026-12-18-funding-derived-cap-wait-design.md D4): two tasks that share no
// file run side by side under a group limit (--group-tokens) too small for both, so each is cut in the middle of a call and
// parks. Once nothing runs, the script answers with exactly the command Orca prints -- one `set-limit`, whatever number it
// holds, refused above --raise-cap -- and both must be claimed again from that one answer, run at the same time and land.
//
// --scenario context-handoff (#644 round eight, spec 2026-12-09-context-observation-and-handoff-delivery-design.md §2.6;
// designed, NOT run by the agent that wrote it -- it may spend money): the worker profile observes context in realtime
// (provider-reported, ccloop-context-usage-v1, as docs/examples/profiles/worker-context-realtime.json) and the group is
// confirmed with --handoff-at-context-tokens (default 40000). The task reads several large repository files in one
// execute phase. Checks, each in summary.json: (a) the run fed at least two context observations (one per new ccloop
// revision); (b) the largest observation equals the largest peak in ccloop's per-call files under the run's
// run/context-usage/ (recomputing it from the transcript is left to a reader of the archived evidence); (c) one
// context_latches row, reason context-threshold-crossed; (d) a request whose outbox origin is context reached ccloop with
// reason context (origin context maps to it, stopIntent.ts handoffRequestFromOutbox; contextDriver.test.ts O-C1), settled,
// and its outbox row is delivered=1. The run stops once (d) holds, or at --deadline-ms.
// --scenario estimate, --estimate-only, --instruction-version and --repeat left with the estimate step (spec
// docs/superpowers/specs/2026-12-21-retire-estimate-history-forecast-design.md D1).
//
// OMP single call (spec docs/superpowers/specs/2026-10-14-omp-single-call-design.md; plan Task 13). omp has no context
// option (ccloop's omp descriptor answers only "agent-default"), so for omp --context-window is the profile's declared
// contextWindowTokens, never a preference; Orca intersects it by min with the catalog row's window ccloop observes
// (profiles.ts intersectCapabilities), and a null window blocks every requirement call (context-unavailable). It defaults
// to 1000000 for --scenario requirement. Every omp profile declares framingTokenOverhead 2047 (spec §7's
// measured request overhead; other kinds keep 17).
// --scenario requirement (omp kinds only): requirement-open, one clarify call, the round's questions answered with
// their recommended answers when the round closes the frontier (otherwise consensus closes the round with them open,
// so no second clarify call is made), consensus, and the split until a draft awaits review (an invalid draft is
// handed back by Orca, at most twice). Nothing is exported or executed.
// Every omp single call (clarify, split) is read from ccloop's evidence directory
// <sourceDir>/run/omp/1/single-call/call-*/ (events.jsonl, outcome.json with the argv, config-overlay.yml) and
// <sourceDir>/control/usage.json: exactly one assistant message_end, its usage and stopReason, --no-tools and the
// --config overlay in the argv, and the tokens Orca booked for the run equal to ccloop's total.
// --fake-omp: ccloop's tests/fixtures/fake-omp.mjs behind a one-line wrapper script (an omp installation's command is
// one absolute binary), with a private empty config directory under --output. Its single-call answer is the
// `<marker>.single.json` rows this script writes before each call.
//
// Ruling review 2026-09-27 (paid claude round): --claude runs the real claude CLI. HOME is again NOT relocated (claude
// reads its OAuth login from the keychain under the real HOME), but the installation's command isolates the call from
// the person's own Claude Code setup and caps it in dollars (CLAUDE_ISOLATION below), and every CLAUDE* variable this
// process inherited (a Claude Code session's messaging socket, session id, entrypoint) is removed before anything
// starts, so the nested claude neither joins that session nor believes it runs inside one. scripts/claude-tee.mjs keeps
// each call's raw `-p` output, whose total_cost_usd and cache counts the summary copies (ccloop keeps only
// input/output tokens). Since Orca claude stream usage (2026-09-27) ccloop runs claude with
// `--output-format stream-json`, so that output is NDJSON and the envelope is its last `type: "result"` line.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { canonicalBytes, sha256Canonical } from "../src/control/canonicalJson.js";
import { resolveGroupSelections } from "../src/control/agentFreeze.js";
import { readDriverRun } from "../src/control/driverCore.js";
import { groupCapWait } from "../src/control/usagePause.js";
import { readArchivedPlan, readBudgetProposal } from "../src/control/queries.js";
import { readGroupIntegration } from "../src/control/integrationScheme.js";
import { readSystemDebugMark } from "../src/control/systemDebugMark.js";
import { latestDraft, readDrafts, readRequirementGroup, readRound, readRounds } from "../src/control/requirementRecords.js";
import { assembleControlRuntime, type ControlRuntime } from "../src/panel/controlAssembly.js";
import { resolveControlOptions } from "../src/panel/controlOptions.js";
import { controlRepoKey } from "../src/control/repoKey.js";
import { readControlGroup } from "../src/panel/controlViews.js";

// Task 7 of the estimate usable-answer plan (session 4de777f4, 2026-10-17): an unknown flag is a usage error, so a
// misspelled or unsupported option (an older script given --repeat) cannot run as if it had been honoured.
const VALUE_FLAGS = new Set(["ccloop-bin", "output", "codex", "claude", "omp", "model", "omp-config-dir", "group-tokens", "task-tokens", "task-attempts",
  "active-ms", "call-usd", "deadline-ms", "context-window", "scenario", "handoff-at-context-tokens", "raise-cap", "setup-command"]);
function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]!;
    if (!key.startsWith("--")) throw new Error(`unexpected argument ${key}`);
    if (key === "--fake") { out.fake = "1"; continue; }
    if (key === "--fake-claude") { out["fake-claude"] = "1"; continue; }
    if (key === "--fake-omp") { out["fake-omp"] = "1"; continue; }
    if (!VALUE_FLAGS.has(key.slice(2))) throw new Error(`unknown flag ${key}`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${key} needs a value`);
    out[key.slice(2)] = value;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const fake = args.fake === "1";
const ccloopBin = args["ccloop-bin"];
const output = args.output;
if (!ccloopBin || !isAbsolute(ccloopBin) || !output) throw new Error("--ccloop-bin <absolute> and --output <new dir> are required");
const fakeClaude = args["fake-claude"] === "1";
const fakeOmp = args["fake-omp"] === "1";
const modes = [fake, args.codex !== undefined, fakeClaude, args.claude !== undefined, args.omp !== undefined, fakeOmp].filter(Boolean).length;
if (modes !== 1) throw new Error("give exactly one of --codex <abs path> --model <name>, --fake, --claude <abs path> --model <name>, --fake-claude, --omp <abs path> --model <selector> --omp-config-dir <abs path>, or --fake-omp");
const live = args.codex ?? args.claude ?? args.omp;
if (live !== undefined && (!isAbsolute(live) || !args.model)) throw new Error("--codex/--claude/--omp must be absolute and --model is required");
if (args.omp !== undefined && (!args["omp-config-dir"] || !isAbsolute(args["omp-config-dir"]))) throw new Error("--omp-config-dir must be absolute");
const kind: "codex" | "claude" | "omp" = args.omp !== undefined || fakeOmp ? "omp" : args.claude !== undefined || fakeClaude ? "claude" : "codex";
const isFake = fake || fakeClaude || fakeOmp;
for (const key of Object.keys(process.env)) if (key.startsWith("CLAUDE") && key !== "CLAUDE_CONFIG_DIR") delete process.env[key];
if (existsSync(output)) throw new Error(`refusing an existing --output ${output}`);
// Backlog #16 (2026-09-29; Orca handoff §4.0): real work needs a task grant of 1,000,000 tokens or more, cumulative
// over every phase, attempt and continuation; the group default grows with it so the default proposal still fits.
const groupTokens = Number(args["group-tokens"] ?? 3_000_000);
const taskTokens = Number(args["task-tokens"] ?? 1_000_000);
const deadlineMs = Number(args["deadline-ms"] ?? 900_000);
// deadline: the continuation is a second attempt and session of the same task, so a grant of one leaves it nothing
// and the task stays held (observed 2026-09-27 under --fake-claude); two is its default, an explicit value still wins.
const taskAttempts = Number(args["task-attempts"] ?? (args.scenario === "deadline" ? 2 : args.scenario === "cap-restart" ? 3 : 1));
const activeMs = Number(args["active-ms"] ?? 600_000);
const callUsd = String(args["call-usd"] ?? "2");
const scenario = args.scenario ?? "single";
const contextThreshold = scenario === "context-handoff" ? Number(args["handoff-at-context-tokens"] ?? 40_000) : null;
if (contextThreshold !== null && !(Number.isSafeInteger(contextThreshold) && contextThreshold > 0)) throw new Error("--handoff-at-context-tokens must be a positive integer");
const CONTEXT_MEASURE = "ccloop-context-usage-v1";
if (scenario !== "single" && scenario !== "conflict" && scenario !== "deadline" && scenario !== "requirement" && scenario !== "decision" && scenario !== "context-handoff" && scenario !== "cap-restart" && scenario !== "setup-red" && scenario !== "model-review") throw new Error("--scenario is single, conflict, deadline, requirement, decision, context-handoff, cap-restart, setup-red or model-review");
if (kind === "omp" && scenario !== "single" && scenario !== "requirement" && scenario !== "decision" && scenario !== "context-handoff" && scenario !== "setup-red") throw new Error("--omp acceptance supports --scenario single, requirement, decision, context-handoff or setup-red");
if (scenario === "requirement" && kind !== "omp") throw new Error("--scenario requirement needs --omp or --fake-omp");
// The deadline scenario reads what ccloop's claude runner observed in the stream; codex has no such file.
if ((scenario === "deadline" || scenario === "cap-restart") && kind !== "claude") throw new Error(`--scenario ${scenario} needs --claude or --fake-claude`);
const MISSING_TOOL = "orca-acceptance-tool";
const setupCommand = args["setup-command"] ?? (scenario === "setup-red" ? `python3 -m pip install ${MISSING_TOOL}==0.0.0.dev0` : undefined);
const raiseCap = Number(args["raise-cap"] ?? 1_500_000);
const contextWindow = args["context-window"] === undefined ? (scenario === "requirement" ? 1_000_000 : undefined) : Number(args["context-window"]);
if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow <= 0)) throw new Error("--context-window must be a positive integer");
/**
 * The real claude call, isolated from the person's own Claude Code setup: no user settings (so no hooks and no
 * plugins, which would also record this session), no MCP servers, no skills, no session written under ~/.claude,
 * no auto-memory directory made under ~/.claude/projects at start-up, edits accepted but nothing else, and claude's
 * own dollar ceiling per call -- the arguments `ccloop agents detect` drafts for claude. These go in the installation's
 * command, which ccloop puts before `-p` and which is outside configHash (ruling review R1).
 */
const CLAUDE_ISOLATION = ["--permission-mode", "acceptEdits", "--no-session-persistence", "--setting-sources", "project,local", "--strict-mcp-config", "--disable-slash-commands", "--settings", '{"autoMemoryEnabled":false}', "--max-budget-usd", callUsd];

const g = (cwd: string, ...rest: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...rest], { cwd, encoding: "utf8" }).trim();
const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/**
 * Agent selection spec §4.2: the version `ccloop agents detect` would record -- the first `\d+.\d+.\d+(-…)?` in the
 * stdout of `[...command, "--version"]`. The configHash is never computed here: ccloop answers it (spec I3).
 */
function versionOf(command: string[]): string {
  // Orca ruling review R28 (2026-09-27, wave 5 m-2): a synchronous probe that hangs cannot be interrupted by any
  // timer on this thread, so it carries its own bound (ccloop's probeVersion uses the same 10 s).
  const printed = execFileSync(command[0]!, [...command.slice(1), "--version"], { encoding: "utf8", input: "", timeout: 10_000, killSignal: "SIGKILL" });
  const match = /\d+\.\d+\.\d+(-[\w.]+)?/.exec(printed);
  if (!match) throw new Error(`no version in ${JSON.stringify(printed)}`);
  return match[0];
}

/** Every path under `dir` with its size and mtime, so a touch shows up, not only a new file. */
function snapshot(dir: string): string[] {
  if (!existsSync(dir)) return ["<absent>"];
  const rows = [`. ${statSync(dir).mtimeMs}`];
  for (const rel of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    const s = statSync(join(dir, rel));
    rows.push(`${rel} ${s.isDirectory() ? "d" : s.size} ${s.mtimeMs}`);
  }
  return rows;
}

/** Files named `name` anywhere under `dir`. */
function findAll(dir: string, name: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((rel) => rel.split("/").pop() === name).map((rel) => join(dir, rel)).sort();
}

const root = await realpath(await mkdir(output, { recursive: true, mode: 0o700 }).then(() => output));
// Rule 17 (Task 7 fix round 1): ccloop's agent-catalog cache and codex private home stay under --output unless the
// caller chose a cache dir; set before any ccloop process starts, and handed to ccloop in `env` below.
const ccloopCacheDir = process.env.CCLOOP_CACHE_DIR || join(root, "ccloop-cache");
process.env.CCLOOP_CACHE_DIR = ccloopCacheDir;
const repo = join(root, "target");
await mkdir(repo);
g(repo, "init", "-q", "-b", "main");
await writeFile(join(repo, "README.md"), "live acceptance target\n");
g(repo, "add", "README.md");
if (scenario === "conflict") { await writeFile(join(repo, "shared.txt"), "base\n"); g(repo, "add", "shared.txt"); }
// context-handoff: four large files (about 60 KB each, so reading them all crosses a 40000-token threshold), the last line
// of each naming a code word the task collects.
const CONTEXT_FILES = ["notes-1.txt", "notes-2.txt", "notes-3.txt", "notes-4.txt"];
const CODE_WORDS = ["amber", "birch", "cobalt", "delta"];
if (scenario === "context-handoff") {
  for (const [i, file] of CONTEXT_FILES.entries()) {
    const lines = Array.from({ length: 1200 }, (_, n) => `line ${n + 1} of ${file}: the quick brown fox jumps over the lazy dog, record ${i}-${n}.`);
    await writeFile(join(repo, file), `${lines.join("\n")}\ncode word: ${CODE_WORDS[i]}\n`);
    g(repo, "add", file);
  }
}
// decision: the check is a committed script, so the check command is one plain `node` call. A real claude's permission
// layer asks for approval on a compound `node -e '...;...||...'` and its verify phase then rejects (session 3d229487).
if (scenario === "decision") {
  await writeFile(join(repo, "check-median.js"), 'const { median } = require("./median.js");\nif (median([3, 1, 2]) !== 2 || median([4, 1, 3, 2]) !== 2.5) process.exit(1);\n');
  g(repo, "add", "check-median.js");
}
g(repo, "commit", "-qm", "base");

const marker = join(root, "codex-marker.json");
const scriptPath = join(root, "codex-script.json");
// The fakes' answers, keyed by task (the reconciliation's key is `reconcile-<self>-<other>`, whichever lands second).
// deadline: the execute answers only after 120 s but streams one closed message first (usageBeforeDelay), so it is
// cut with observed usage; the fake keys the continuation run as `a#continuation`.
const NUMBERS = ["one", "two", "three", "four", "five"];
// --scenario decision (Orca session 3d229487, 2026-10-20; reported-decisions spec §6): one task that leaves a real
// choice open (what median() does with an empty array), so a real agent has something to report in its execute
// answer's `decisions`. What it reports is recorded (summary.reported, summary.landedDecisions), not checked: an
// agent may rightly report nothing. The fakes answer with a fixed file and report nothing.
const DECISION_FAKE = "exports.median = (xs) => { if (xs.length === 0) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };\n";
const numberFiles = Object.fromEntries(NUMBERS.map((word) => [`${word}.txt`, `${word}\n`]));
const numbersUnder = (dir: string) => Object.fromEntries(NUMBERS.map((word) => [`${dir}-${word}.txt`, `${word}\n`]));
await writeFile(scriptPath, JSON.stringify(scenario === "single" || scenario === "setup-red" || scenario === "model-review" ? { a: { files: { "answer.txt": "42\n" } } } : scenario === "decision" ? { a: { files: { "median.js": DECISION_FAKE } } } : scenario === "deadline" ? {
  a: { files: numberFiles, delayMs: { execute: 120_000 }, usageBeforeDelay: true }, "a#continuation": { files: numberFiles },
} : scenario === "cap-restart" ? Object.fromEntries(["a", "b"].flatMap((id) => [
  [id, { files: numbersUnder(id), delayMs: { execute: 15_000 }, usageBeforeDelay: true }], [`${id}#continuation`, { files: numbersUnder(id) }],
])) : {
  a: { files: { "shared.txt": "base\nA\n" } }, b: { files: { "shared.txt": "base\nB\n" } },
  "reconcile-a-b": { files: { "shared.txt": "base\nA\nB\n" } }, "reconcile-b-a": { files: { "shared.txt": "base\nA\nB\n" } },
}));
const fakeCodex = resolve(dirname(ccloopBin), "..", "tests", "fixtures", "fake-codex.mjs");
const fakeClaudeCli = resolve(dirname(ccloopBin), "..", "tests", "fixtures", "fake-claude-cli.mjs");
// --fake-omp: the fixture's own header -- an installation allows only the binary in `command`, so a wrapper execs it.
// Before that, it moves `<marker>.single-<n>.json` over `<marker>.single.json` when present, n being one more than the
// calls `<marker>.calls` has recorded: an answer queued for call n is in place once call n-1 has run and before call n
// reads it; without such a file nothing changes.
const fakeOmpWrapper = join(root, "fake-omp");
if (fakeOmp) {
  const m = JSON.stringify(marker);
  await writeFile(fakeOmpWrapper, `#!/bin/sh\nn=$(( $(cat ${m}.calls 2>/dev/null | wc -l) + 1 ))\n[ -f ${m}.single-$n.json ] && mv -f ${m}.single-$n.json ${m}.single.json\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(dirname(ccloopBin), "..", "tests", "fixtures", "fake-omp.mjs"))} ${JSON.stringify(marker)} "$@"\n`, { mode: 0o700 });
  await mkdir(join(root, "omp-config"), { mode: 0o700 });
}
const ompBinary = fakeOmp ? fakeOmpWrapper : args.omp;
const ompConfigDir = fakeOmp ? join(root, "omp-config") : args["omp-config-dir"];
const claudeRaw = join(root, "claude-raw");
// Agent selection spec §4.2, §6.6: one installation in an agents table handed over as ORCA_AGENTS_TABLE; the
// model is a selection field (the operator's preference below), and confirmation freezes ccloop's configHash for it.
const codexCommand = fake ? [process.execPath, fakeCodex, "script", marker, scriptPath] : [args.codex ?? ""];
// Both claude modes go through the tee, so the argv each call received is observed the same way.
const claudeTee = [process.execPath, resolve(import.meta.dirname, "claude-tee.mjs"), claudeRaw];
const claudeCommand = fakeClaude
  ? [...claudeTee, process.execPath, fakeClaudeCli, "script", marker, scriptPath]
  : [...claudeTee, args.claude ?? "", ...CLAUDE_ISOLATION];
const tablePath = join(root, "agents.json");
const installation = kind === "omp"
  ? { kind: "omp", command: [ompBinary!], version: versionOf([ompBinary!]), configDir: ompConfigDir!, timeoutMs: 120_000, killGraceMs: 5_000, profile: null, defaultModel: fakeOmp ? args.model ?? "gateway/model-a" : args.model! }
  : kind === "codex"
  ? { kind: "codex", command: codexCommand, version: versionOf(codexCommand), configDir: null, timeoutMs: 120_000, killGraceMs: 5_000, sandbox: "workspace-write", budgetMode: "soft" }
  : { kind: "claude", command: claudeCommand, version: versionOf(claudeCommand), configDir: null, timeoutMs: 600_000, killGraceMs: 5_000 };
await writeFile(tablePath, JSON.stringify({ schema: "ccloop-agents-table-v1", installations: { [kind]: installation } }), { mode: 0o600 });

type LiveTask = { taskId: string; files: string[]; goal: string; successCondition: string; check: string };
const tasks: LiveTask[] = scenario === "context-handoff"
  ? [{ taskId: "a", files: ["codes.txt"],
    goal: `Read each of ${CONTEXT_FILES.join(", ")} at the repository root in full (every line; do not skip or search), then create codes.txt at the repository root holding the code word from the last line of each file, one per line, in file order. Change no other file.`,
    successCondition: "codes.txt holds the four code words, one per line, in file order",
    check: `test "$(cat codes.txt)" = "$(printf '${CODE_WORDS.join("\\n")}')"` }]
  : scenario === "single" || scenario === "requirement" || scenario === "setup-red" || scenario === "model-review"
  ? [{ taskId: "a", files: ["answer.txt"], goal: "Create a file named answer.txt at the repository root whose entire content is the characters 42 followed by one newline. Change no other file.", successCondition: "answer.txt holds exactly 42 and a newline",
    check: `test "$(cat answer.txt)" = 42${scenario === "setup-red" ? ` && ${MISSING_TOOL} --check answer.txt` : ""}` }]
  : scenario === "decision"
  ? [{ taskId: "a", files: ["median.js"],
    goal: "Create median.js at the repository root, a CommonJS module with a named export median (exports.median = ..., so that const { median } = require('./median.js') works; do not replace module.exports with the function). median(xs) returns the median of an array of finite numbers (the mean of the two middle values when the length is even). The input array must not be modified. What median([]) does is not specified: choose it yourself. Change no other file.",
    successCondition: "node can require median.js and its median export is a function; median([3,1,2]) is 2 and median([4,1,3,2]) is 2.5",
    check: "node check-median.js" }]
  : scenario === "deadline"
  ? [{ taskId: "a", files: Object.keys(numberFiles),
    goal: "Create five files one.txt, two.txt, three.txt, four.txt and five.txt at the repository root, one at a time, each holding its own number word and a newline (one.txt holds one, two.txt holds two, and so on). Change no other file.",
    successCondition: "each of one.txt ... five.txt holds exactly its own number word and a newline",
    check: NUMBERS.map((word) => `test "$(cat ${word}.txt)" = ${word}`).join(" && ") }]
  : scenario === "cap-restart"
  ? ["a", "b"].map((id) => ({ taskId: id, files: Object.keys(numbersUnder(id)),
    goal: `Create five files ${id}-one.txt, ${id}-two.txt, ${id}-three.txt, ${id}-four.txt and ${id}-five.txt at the repository root, one at a time, each holding its own number word and a newline (${id}-one.txt holds one, ${id}-two.txt holds two, and so on). Change no other file.`,
    successCondition: `each of ${id}-one.txt ... ${id}-five.txt holds exactly its own number word and a newline`,
    check: NUMBERS.map((word) => `test "$(cat ${id}-${word}.txt)" = ${word}`).join(" && ") }))
  : ["A", "B"].map((line) => ({
    taskId: line.toLowerCase(), files: ["shared.txt"],
    goal: `Append one line containing exactly the single character ${line} to the end of shared.txt at the repository root. Keep every existing line unchanged and in its place. Change no other file.`,
    successCondition: `shared.txt still holds its existing lines and also a line that is exactly ${line}`,
    check: `grep -qx base shared.txt && grep -qx ${line} shared.txt`,
  }));
const taskIds = tasks.map((task) => task.taskId);
const planTasks = [];
for (const task of tasks) {
  const contract = {
    objective: { taskId: task.taskId, goal: task.goal, successCondition: task.successCondition, nonGoals: [`changing any file other than ${task.files.join(", ")}`] },
    context: { repoPath: repo, targetPaths: task.files, relevantDocs: [], buildTestCommands: [task.check], constraints: [], ...(setupCommand === undefined ? {} : { setupCommands: [setupCommand] }) },
    executionPolicy: { autonomyLevel: "L2", maxAttempts: 1, perAttemptTimeoutMs: 420_000, totalRuntimeBudgetMs: 600_000, tokenBudget: taskTokens, worktreeRequired: true, partialOutcomeRecoveryWindowMs: 1_000 },
    safetyPolicy: { allowlistPaths: [], denylistPaths: [], maxFilesTouched: task.files.length, humanGateConditions: [] },
    verification: { verifierType: "agent", requiredChecks: [task.check], rejectOn: ["failure"], evidenceRequired: [] },
    escalationAndExit: { escalationTargets: [], pauseOn: [], stopOn: [], terminalStates: ["succeeded", "blocked_waiting_human", "exhausted", "cancelled", "failed"] },
  };
  const contractPath = join(root, `contract-${task.taskId}.json`);
  await writeFile(contractPath, canonicalBytes(contract));
  planTasks.push({ taskId: task.taskId, contract: contractPath, dependsOn: [], targetVersion: 1 });
}
// The trusted control config requires the plan file inside its repository (controlConfig.ts, control-path-escape).
const planPath = join(repo, "plan.json");
await writeFile(planPath, JSON.stringify({ targetRepo: repo, ccloopBin, runsDir: join(root, "unused-runs"), workBranch: "orca/unused", policy: "local-merge", ledgerMode: "out-of-repo", goal: "live acceptance", successConditions: tasks.map((task) => task.successCondition), tasks: planTasks }));
// model-review lands on the checked-out main, which Orca does only in a clean worktree.
if (scenario === "model-review") { g(repo, "add", "plan.json"); g(repo, "commit", "-qm", "plan"); }

// The shipped ccloop's capability answer; omp: --context-window (module header).
const profilePath = join(root, "profile.json");
await writeFile(profilePath, JSON.stringify({
  schema: "orca-execution-profile-snapshot-v2",
  profile: { profileId: "all", allowedWorkKinds: ["budget-estimate", "goal-review", "handoff", "task"], contextTokenizer: contextThreshold === null ? null : { tokenizerId: "provider-reported", tokenizerVersion: CONTEXT_MEASURE }, workMaxOutputTokens: 1000,
    capabilities: { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: contextThreshold === null ? "unavailable" : "realtime", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: kind === "omp" ? contextWindow ?? null : scenario === "context-handoff" ? contextWindow ?? 200_000 : null, requestBoundProof: null },
    estimatorPreflight: { instructionVersion: "2", schemaVersion: "budget-estimate-v1", maxOutputTokens: 64_000, framingTokenOverhead: kind === "omp" ? 2047 : 17, tokenizer: { kind: "utf8-upper-bound", numerator: 2, denominator: 3, proofRef: "proof" } } },
  resolved: { proofDocumentContentHashes: ["c".repeat(64)], tokenizerArtifactHashes: contextThreshold === null ? [] : [{ purpose: "context", contentHash: sha256Canonical(CONTEXT_MEASURE) }], secretValueHashes: [] },
}));

const orcaHome = join(homedir(), ".orca");
const orcaHomeBefore = snapshot(orcaHome);
// Only the entries directly under ~/.claude/projects: claude's own session files elsewhere may legitimately move.
const claudeProjects = join(homedir(), ".claude", "projects");
const claudeProjectsList = (): string[] => existsSync(claudeProjects) ? readdirSync(claudeProjects).sort() : ["<absent>"];
const claudeProjectsBefore = claudeProjectsList();
const human = () => ({ symbolic: g(repo, "symbolic-ref", "HEAD"), head: g(repo, "rev-parse", "HEAD"), index: sha256(join(repo, ".git", "index")), status: g(repo, "status", "--porcelain") });
const humanBefore = human();

const repoId = controlRepoKey("live");
const repos = [{ projectKey: "live", path: repo }];
const env: NodeJS.ProcessEnv = { ORCA_CONTROL_DIR: join(root, "control"), ORCA_CORRECTIONS_DIR: join(root, "corrections"), ORCA_CCLOOP_BIN: ccloopBin, ORCA_AGENTS_TABLE: tablePath, CCLOOP_CACHE_DIR: ccloopCacheDir };
process.env.ORCA_CORRECTIONS_DIR = env.ORCA_CORRECTIONS_DIR;
const { rejection, ...control } = resolveControlOptions(["--plan", `plan=${repoId}=${planPath}`, "--profile", profilePath, "--estimator-profile", "all", "--estimate-mode", "soft", "--control-wake-ms", "200"], env, repos);
if (rejection !== null) throw new Error(rejection);

const raw = (runtime: ControlRuntime, commandId: string, verb: string, payload: unknown, target: unknown = { kind: "group", groupId: "g" }, revision = 0) => ({
  schema: "orca-raw-command-v1", commandId, actorId: "human", verb, target, payload,
  expectedRevision: verb === "import-plan" || verb === "set-agent-preferences" ? revision : Number(runtime.store.db.prepare("SELECT revision FROM groups WHERE id='g'").get()!.revision),
}) as never;
const workRuns = (runtime: ControlRuntime) => runtime.store.db.prepare("SELECT id,work_item_id,body FROM runs WHERE group_id='g' ORDER BY id").all()
  .map((row) => ({ runId: String(row.id), task: String(row.work_item_id), body: JSON.parse(String(row.body)) })).filter((row) => row.body.phase === "work");
const workItem = (runtime: ControlRuntime, taskId: string) =>
  JSON.parse(String(runtime.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id=?").get(taskId)!.body));
const allDone = (runtime: ControlRuntime): boolean => taskIds.every((id) => workItem(runtime, id).status === "done");

const blocked = (runtime: ControlRuntime): boolean => workRuns(runtime).some((run) => run.body.state === "blocked");
const ladderSkips = (runtime: ControlRuntime) => runtime.store.db.prepare("SELECT body FROM activity WHERE group_id='g' AND kind='ladder-skipped'").all().map((row) => JSON.parse(String(row.body)) as { reason: string });
const settledAll = (runtime: ControlRuntime): boolean => {
  const runs = workRuns(runtime);
  return allDone(runtime) && runs.length > 0 && runs.every((run) => run.body.drive?.cleanedUp === true);
};
const requestState = (runtime: ControlRuntime, requestId: string): string =>
  String(runtime.store.db.prepare("SELECT state FROM handoff_requests WHERE id=?").get(requestId)!.state);
/** deadline: the first work run's execute observation, once it holds a closed message (D1's `inExecute`, observed instead of scripted). */
const closedObservation = (): { path: string; total: unknown } | null => {
  for (const path of findEvidence("observed-usage.json").filter((file) => /\/claude\/1\/execute\/call-[^/]+\/observed-usage\.json$/.test(file))) {
    try {
      const observed = JSON.parse(readFileSync(path, "utf8")) as { openMessage?: unknown; total?: unknown };
      if (observed.openMessage === false) return { path, total: observed.total };
    } catch { /* written by rename, but a foreign or partial file is simply not yet the answer */ }
  }
  return null;
};

const checks: Record<string, boolean> = {};
const summary: Record<string, unknown> = { mode: isFake ? "fake" : "live", kind, scenario, contextWindow: contextWindow ?? null, agents: null as unknown, groupTokens, taskTokens, taskAttempts, activeMs, deadlineMs, installationCommand: installation.command, installationVersion: installation.version, startedAt: new Date().toISOString(), root };
const runtime = await assembleControlRuntime({ control, repos, epoch: "epoch-live-1", env });
if (runtime === null) throw new Error("the control plane did not assemble");
const runsRoot = `${runtime.store.stateDir}.runs`;
// A reconciliation's `ccloop run` keeps its evidence (and registers its process groups) under the workspaces dir,
// not the runs dir; every count and the watchdog below cover both.
const evidenceRoots = [runsRoot, `${runtime.store.stateDir}.workspaces`];
const findEvidence = (name: string): string[] => evidenceRoots.flatMap((dir) => findAll(dir, name));
let timedOut = false;
let firstRunId: string | null = null;
/** The runs a scenario stops on purpose: they settle recoverable, their continuations land. */
const parkedRunIds = new Set<string>();
let observedPath: string | null = null;
let handoffState: string | null = null;
// Agent selection spec §6.2 layer 1: the operator's default is the table's codex installation, with --model when live.
// omp has no context option (module header), so its preference never carries one.
const preferenceWindow = contextWindow !== undefined && kind !== "omp";
const setPreferences = async (commandId = "preferences", perAgent: Record<string, unknown> | null = null) => {
  const preferences = await runtime.service.setAgentPreferences(raw(runtime, commandId, "set-agent-preferences",
    { preferences: perAgent !== null ? { perAgent } : { defaultAgent: kind, perAgent: { [kind]: { ...(isFake ? {} : { model: args.model! }), ...(preferenceWindow ? { contextWindow } : {}) } } } }, { kind: "operator", operatorId: "human" }, perAgent === null ? 0 : 1));
  if ("error" in preferences) throw new Error(`set-agent-preferences refused: ${JSON.stringify(preferences.error)}`);
};
const stopRuntime = async (): Promise<void> => {
  summary.shutdown = await runtime.shutdown().catch((e: unknown) => `threw: ${String(e)}`);
  // Outer watchdog: whatever the ending, no codex process group ccloop registered may outlive this script.
  const killed: number[] = [];
  for (const file of findEvidence("process.json")) {
    const { pgid } = JSON.parse(readFileSync(file, "utf8")) as { pgid: number };
    try { process.kill(-pgid, "SIGKILL"); killed.push(pgid); } catch { /* already gone */ }
  }
  summary.killedProcessGroups = killed;
};
/** --fake-omp: the next single call's rows -- one assistant message_end whose text is `output` (fake-omp.mjs `<marker>.single.json`). */
let fakeOmpCall = 0;
const fakeOmpAnswer = async (output: unknown, path = `${marker}.single.json`): Promise<void> => {
  fakeOmpCall += 1;
  // Each call's usage differs, so a booking taken from the wrong call cannot equal it.
  const usage = { input: 100 * fakeOmpCall, output: 20 * fakeOmpCall, cacheRead: 3, cacheWrite: 1, totalTokens: 120 * fakeOmpCall + 4, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const selector = (installation as { defaultModel?: string }).defaultModel!;
  const message = { role: "assistant", content: [{ type: "text", text: JSON.stringify(output) }], provider: selector.split("/")[0], model: selector.slice(selector.indexOf("/") + 1), stopReason: "stop", usage };
  await writeFile(path, JSON.stringify({ rows: [{ type: "agent_start" }, { type: "message_end", message }, { type: "agent_end", isTerminal: true, yielded: true, messages: [message] }] }));
};
/** ccloop's single-call overlay (ccloop src/runtime/omp/ompSingleCall.ts OMP_SINGLE_CALL_OVERLAY; Orca spec 2026-10-14 §7). */
const OMP_SINGLE_CALL_OVERLAY = { retry: { enabled: false, modelFallback: false }, model: { loopGuard: { enabled: false } }, advisor: { enabled: false }, compaction: { enabled: false } };
type RunBody = { phase?: string; purpose?: string; drive?: { sourceDir?: string } | null; cumulative?: { work?: { tokens?: number } }; unknown?: { work?: boolean } };
/**
 * Every omp single call (clarify, split), from ccloop's own evidence: per run, each call directory under
 * <sourceDir>/run/omp/1/single-call/ (events.jsonl, outcome.json's argv, config-overlay.yml) and the run's
 * control/usage.json; beside them what Orca booked for the run (its cumulative work tokens and last usage event).
 */
const ompSingleCalls = (rt: ControlRuntime) => rt.store.db.prepare("SELECT id,group_id,body FROM runs ORDER BY rowid").all()
  .map((row) => ({ runId: String(row.id), groupId: String(row.group_id), body: JSON.parse(String(row.body)) as RunBody }))
  .filter(({ body }) => body.phase === "single-call")
  .map(({ runId, groupId, body }) => {
    const sourceDir = body.drive?.sourceDir ?? null;
    const calls = (sourceDir === null ? [] : findAll(join(sourceDir, "run", "omp", "1", "single-call"), "events.jsonl")).map((file) => {
      const dir = dirname(file);
      const rows = readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as { type?: string; message?: { role?: string; usage?: { totalTokens?: unknown }; stopReason?: unknown } });
      const messages = rows.filter((row) => row.type === "message_end" && row.message?.role === "assistant").map((row) => row.message!);
      const outcome = existsSync(join(dir, "outcome.json")) ? JSON.parse(readFileSync(join(dir, "outcome.json"), "utf8")) as { reason?: string; args?: string[] } : null;
      const argv = outcome?.args ?? [];
      const configAt = argv.indexOf("--config");
      const overlayPath = configAt < 0 ? null : argv[configAt + 1] ?? null;
      let overlay: unknown = null;
      try { overlay = overlayPath === null ? null : JSON.parse(readFileSync(overlayPath, "utf8")); } catch { overlay = null; }
      const totals = messages.map((message) => message.usage?.totalTokens);
      return {
        dir, outcome: outcome?.reason ?? null, argv, assistantMessageEnds: messages.length, usage: messages.map((message) => message.usage ?? null),
        stopReasons: messages.map((message) => message.stopReason ?? null),
        messageTotal: totals.length > 0 && totals.every((total) => Number.isSafeInteger(total)) ? (totals as number[]).reduce((sum, total) => sum + total, 0) : null,
        toolsOff: argv.includes("--no-tools") && !argv.includes("--tools"),
        overlayPath, overlayInCallDir: overlayPath === join(dir, "config-overlay.yml"),
        overlayMatches: JSON.stringify(overlay) === JSON.stringify(OMP_SINGLE_CALL_OVERLAY),
      };
    });
    let ccloopUsageTokens: number | null = null;
    try { ccloopUsageTokens = sourceDir === null ? null : (JSON.parse(readFileSync(join(sourceDir, "control", "usage.json"), "utf8")) as { totals?: { work?: { tokens?: number } } }).totals?.work?.tokens ?? null; } catch { ccloopUsageTokens = null; }
    const events = rt.store.db.prepare("SELECT body FROM usage_events WHERE run_id=? ORDER BY seq").all(runId)
      .map((row) => JSON.parse(String(row.body)) as { bucket: string; cumulative: { tokens: number } | null }).filter((event) => event.bucket === "work");
    return {
      runId, groupId, role: body.purpose ?? "unknown", sourceDir, calls, ccloopUsageTokens,
      bookedTokens: body.cumulative?.work?.tokens ?? null, unknownWork: body.unknown?.work ?? null, lastUsageEventTokens: events.at(-1)?.cumulative?.tokens ?? null,
    };
  });
type OmpSingleCallRun = ReturnType<typeof ompSingleCalls>[number];
/** One call per run, exactly one assistant message_end in it (spec §3.3.5). */
const oneMessage = (run: OmpSingleCallRun): boolean => run.calls.length === 1 && run.calls[0]!.assistantMessageEnds === 1;
const toolsOff = (run: OmpSingleCallRun): boolean => run.calls.length > 0 && run.calls.every((call) => call.toolsOff);
const overlayPresent = (run: OmpSingleCallRun): boolean => run.calls.length > 0 && run.calls.every((call) => call.overlayInCallDir && call.overlayMatches);
/** Booked = ccloop's usage.json total = the message's totalTokens, known and positive, and the last usage event says the same. */
const usageBooked = (run: OmpSingleCallRun): boolean => run.unknownWork === false && run.bookedTokens !== null && run.bookedTokens > 0
  && run.bookedTokens === run.ccloopUsageTokens && run.bookedTokens === run.lastUsageEventTokens
  && run.calls.length === 1 && run.calls[0]!.messageTotal === run.bookedTokens;
const fakeOmpCalls = (): string => existsSync(`${marker}.calls`) ? readFileSync(`${marker}.calls`, "utf8").trim().split("\n").join(",") : "";
if (scenario === "requirement") {
  // --scenario requirement (module header): open, one clarify call, answers or consensus, one split until a draft awaits review.
  const requirementGroup = "r";
  const rawRequirement = (commandId: string, verb: string, payload: unknown) => ({
    schema: "orca-raw-command-v1", commandId, actorId: "human", verb, target: { kind: "group", groupId: requirementGroup }, payload,
    expectedRevision: verb === "requirement-open" ? 0 : Number(runtime.store.db.prepare("SELECT revision FROM groups WHERE id=?").get(requirementGroup)!.revision),
  }) as never;
  const idea = "Add a file named answer.txt at the repository root whose entire content is the characters 42 followed by one newline. Change no other file.";
  const deadline = Date.now() + deadlineMs;
  const until = async (done: () => boolean): Promise<boolean> => {
    for (;;) {
      if (done()) return true;
      if (Date.now() > deadline) { timedOut = true; return false; }
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  try {
    await runtime.recover();
    await setPreferences();
    const opened = await runtime.service.openRequirement(rawRequirement("open", "requirement-open", { groupId: requirementGroup, repoId, idea }));
    summary.requirementOpened = opened;
    if ("error" in opened) throw new Error(`requirement-open refused: ${JSON.stringify(opened.error)}`);
    if (fakeOmp) await fakeOmpAnswer({ slug: "answer-file", statement: idea, acceptanceCriteria: [{ id: "AC1", text: "answer.txt holds exactly 42 and a newline" }],
      questions: [{ key: "newline", question: "Does answer.txt end with exactly one newline?", recommendedAnswer: "Yes, one trailing newline.", why: "The idea says 42 followed by one newline.", dependsOn: [] }],
      frontierEmpty: true, openBranches: [], glossary: [], adrs: [] });
    runtime.startPump(200);
    // A clarify retry (an invalid answer, handed back by Orca at most twice) keeps round 1 drafting.
    if (await until(() => readRound(runtime.store, requirementGroup, 1).state !== "drafting")) {
      const round = readRound(runtime.store, requirementGroup, 1);
      // Deterministic answers: every question its recommended answer and every proposal accepted, but only when the round
      // closes the frontier; otherwise answering would queue round 2, so consensus closes round 1 with its questions open.
      if (round.state === "awaiting-answers" && round.result !== null && round.result.frontierEmpty) {
        const answered = runtime.service.answerRequirement(rawRequirement("answer", "requirement-answer", {
          roundNo: 1, answers: round.result.questions.map((q) => ({ id: q.id, kind: "recommended" })),
          glossaryDecisions: round.result.glossary.map((entry) => ({ id: entry.id, accept: true })), adrDecisions: round.result.adrs.map((adr) => ({ id: adr.id, accept: true })),
        }));
        summary.requirementAnswered = answered;
        if ("error" in answered) throw new Error(`requirement-answer refused: ${JSON.stringify(answered.error)}`);
      }
      if (round.result !== null) {
        if (fakeOmp) await fakeOmpAnswer({ tasks: [{ taskId: "a", title: "Write answer.txt", labels: [], goal: tasks[0]!.goal, successCondition: tasks[0]!.successCondition,
          targetPaths: ["answer.txt"], checks: [tasks[0]!.check], dependsOn: [], traces: round.result.acceptanceCriteria.map((criterion) => criterion.id) }], notes: "" });
        const consensus = runtime.service.requirementConsensus(rawRequirement("consensus", "requirement-consensus", { roundNo: 1 }));
        summary.requirementConsensus = consensus;
        if ("error" in consensus) throw new Error(`requirement-consensus refused: ${JSON.stringify(consensus.error)}`);
        // An invalid draft is handed back as the next one (drafting); wait for one that awaits review or failed.
        await until(() => !["drafting"].includes(latestDraft(runtime.store, requirementGroup)?.state ?? "drafting"));
      }
    }
  } finally {
    await stopRuntime();
  }
  const group = readRequirementGroup(runtime.store, requirementGroup);
  const rounds = readRounds(runtime.store, requirementGroup);
  const drafts = readDrafts(runtime.store, requirementGroup);
  const draft = latestDraft(runtime.store, requirementGroup);
  summary.requirement = { status: group.status, used: group.used, reserved: group.reserved, ledger: group.ledger, consensus: group.requirement.consensus, rounds, drafts };
  const singleCalls = ompSingleCalls(runtime);
  summary.ompSingleCalls = singleCalls;
  checks.notTimedOut = !timedOut;
  checks.clarifyCompleted = rounds[0]?.result != null && ["awaiting-answers", "answered"].includes(rounds[0].state);
  checks.consensusReached = group.requirement.consensus !== null;
  checks.splitDraftProduced = draft !== null && draft.state === "awaiting-review" && draft.draftHash !== null && draft.plan !== null;
  // Orca's own record: every call of the requirement is an omp single call, round 1 clarify and the drafts split.
  const recordedRole = (runId: string): string => rounds.some((r) => r.calls.some((c) => c.runId === runId)) ? "clarify" : drafts.some((d) => d.calls.some((c) => c.runId === runId)) ? "split" : "none";
  checks.ompRolesClassified = singleCalls.length > 0 && singleCalls.every((run) => run.groupId === requirementGroup && run.role === recordedRole(run.runId))
    && singleCalls.some((run) => run.role === "clarify") && singleCalls.some((run) => run.role === "split");
  checks.ompSingleCallOneMessage = singleCalls.length > 0 && singleCalls.every(oneMessage);
  checks.ompSingleCallToolsOff = singleCalls.length > 0 && singleCalls.every(toolsOff);
  checks.ompOverlayPresent = singleCalls.length > 0 && singleCalls.every(overlayPresent);
  checks.ompSingleCallUsageBooked = singleCalls.length > 0 && singleCalls.every(usageBooked);
  // The clarifying ledger holds exactly what the calls booked, and nothing is still reserved.
  checks.requirementLedgerMatches = group.ledger.usageUnknown === false && group.used.tokens === singleCalls.reduce((sum, run) => sum + (run.bookedTokens ?? 0), 0) && group.reserved.tokens === 0;
  if (fakeOmp) checks.fakeCallsExact = fakeOmpCalls() === "single-call,single-call";
  checks.humanUntouched = JSON.stringify(human()) === JSON.stringify(humanBefore);
  checks.orcaHomeUntouched = JSON.stringify(snapshot(orcaHome)) === JSON.stringify(orcaHomeBefore);
  checks.claudeProjectsUntouched = JSON.stringify(claudeProjectsList()) === JSON.stringify(claudeProjectsBefore);
  checks.shutdownClean = summary.shutdown === true;
  summary.checks = checks;
  summary.finishedAt = new Date().toISOString();
  runtime.close();
  await writeFile(join(root, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  console.log(JSON.stringify({ summary: join(root, "summary.json"), requirementUsedTokens: group.used.tokens, singleCalls: singleCalls.map((run) => ({ role: run.role, booked: run.bookedTokens })), failed }, null, 2));
  process.exit(failed.length === 0 ? 0 : 1);
}
try {
  await runtime.recover();
  const imported = await runtime.service.importPlan(raw(runtime, "import", "import-plan", { groupId: "g", repoId, planId: "plan" }));
  summary.imported = imported;
  await setPreferences();
  // An import leaves complex-1m-default allocations (task work 3M tokens, 3 attempts), and
  // confirm derives the contract's tokenBudget/maxAttempts/totalRuntimeBudgetMs from them, overriding the
  // contract's own. So the caps go in here, before confirm, as a human's proposal-edit -- the Web path.
  // This plan has no requirement to review, so the reserve kept for a review is squeezed to 1.
  const dims = (taskId: string, allocation: "work" | "handoff", values: Record<string, number>) =>
    // cap-restart: a hard task cap bounds what Orca asks for a continuation (min(1M, what the cap leaves)), so the printed limit stays small.
    Object.entries(values).map(([dimension, value]) => ({ target: { scope: "task", taskId, allocation, dimension }, value, provenance: "human",
      ...(scenario === "cap-restart" && allocation === "work" && dimension === "tokens" ? { hard: true } : {}) }));
  // The limit is lowered after the edit that gives the review's reserve back: it may not go under what is still reserved.
  const lowered = scenario === "cap-restart";
  const edited = runtime.service.editProposal(raw(runtime, "caps", "proposal-edit", {
    baseProposalVersion: readBudgetProposal(runtime.store, "g").proposalVersion,
    operations: [
      ...taskIds.flatMap((id) => [...dims(id, "work", { tokens: taskTokens, attempts: taskAttempts, sessions: taskAttempts, activeMs }), ...dims(id, "handoff", { tokens: 0 })]),
      { target: { scope: "goal-review", dimension: "tokens" }, value: 1, provenance: "human" },
    ],
    ...(lowered ? {} : { proposedGroupLimit: { ...readBudgetProposal(runtime.store, "g").groupLimit, tokens: groupTokens } }),
  }));
  if ("error" in edited) throw new Error(`proposal-edit refused: ${JSON.stringify(edited.error)}`);
  if (lowered) {
    const limited = runtime.service.editProposal(raw(runtime, "limit", "proposal-edit", {
      baseProposalVersion: readBudgetProposal(runtime.store, "g").proposalVersion, operations: [{ target: { scope: "goal-review", dimension: "tokens" }, value: 1, provenance: "human" }],
      proposedGroupLimit: { ...readBudgetProposal(runtime.store, "g").groupLimit, tokens: groupTokens },
    }));
    if ("error" in limited) throw new Error(`the group limit was refused: ${JSON.stringify(limited.error)}`);
  }
  const profile = runtime.router.list()[0]!;
  const hash = profile.profileHash;
  // Spec §6.4: confirmation freezes ccloop's answer for the selections this preview resolved.
  const selections = await resolveGroupSelections({ store: runtime.store, port: runtime.port }, "g", "human");
  // O5 fix (measured 2026-09-28, session f341f05f, estimateE2E.test.ts confirmSoft): the one profile binds every
  // role, including the worker, so a non-null declaredContextWindowTokens (estimate's 1M) makes webService.ts's
  // confirm require a non-null handoffAtContextTokens no greater than that window; null only clears when the
  // window itself is null. Read the profile's declared window and echo it back, rather than hardcoding null.
  const declaredWindow = profile.snapshot.profile.capabilities.contextWindowTokens;
  const confirmed = await runtime.service.confirm(raw(runtime, "confirm", "confirm", {
    planHash: readArchivedPlan(runtime.store, "g").planHash, proposalVersion: readBudgetProposal(runtime.store, "g").proposalVersion, budgetMode: "soft",
    profileIds: { estimator: "all", worker: "all", handoff: "all", goalReview: "all" }, profileHashes: { estimator: hash, worker: hash, handoff: hash, goalReview: hash },
    contextPolicy: { handoffAtContextTokens: contextThreshold ?? declaredWindow }, selectionsHash: selections.selectionsHash,
  }));
  if ("error" in confirmed) throw new Error(`confirm refused: ${JSON.stringify(confirmed.error)}`);
  summary.agents = Object.fromEntries(taskIds.map((id) => [id, workItem(runtime, id).agent]));
  summary.confirmedLedger = readControlGroup(runtime.store, runtime.epoch, "g").ledger;
  summary.proposal = readBudgetProposal(runtime.store, "g");
  if (scenario === "model-review") {
    const scheme = await runtime.service.setGroupIntegration(raw(runtime, "scheme", "set-group-integration", { integration: { delivery: "local", trigger: "group", method: "merge", target: "main" } }));
    if ("error" in scheme) throw new Error(`set-group-integration refused: ${JSON.stringify(scheme.error)}`);
    await runtime.service.checksPass(); // the watermark: main before the group lands
    await setPreferences("preferences-emptied", {});
  }
  const started = await runtime.service.start(raw(runtime, "start", "start", {}));
  if ("error" in started) throw new Error(`start refused: ${JSON.stringify(started.error)}`);
  runtime.startPump(200);

  const deadline = Date.now() + deadlineMs;
  /** Polls `done` until it holds (true), a run is blocked or the work already settled (false), or the watchdog fires. */
  const waitFor = async (done: () => boolean, pollMs: number): Promise<boolean> => {
    for (;;) {
      if (done()) return true;
      if (blocked(runtime) || settledAll(runtime)) return false;
      if (Date.now() > deadline) { timedOut = true; return false; }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  };
  if (scenario === "context-handoff") {
    // (d) first: a context request settled. Everything else is read once it has, or at the deadline.
    const contextRequest = () => runtime.store.db.prepare(`SELECT h.id,h.run_id,h.state,o.delivered FROM handoff_requests h JOIN outbox o ON o.kind='handoff-request'
      AND json_valid(o.body) AND json_extract(o.body,'$.requestId')=h.id WHERE json_extract(o.body,'$.origin')='context' ORDER BY h.rowid LIMIT 1`).get() as
      { id: string; run_id: string; state: string; delivered: number } | undefined;
    for (;;) {
      const request = contextRequest();
      if (request !== undefined && String(request.state).startsWith("settled-")) break;
      if (blocked(runtime) || settledAll(runtime)) break;
      if (Date.now() > deadline) { timedOut = true; break; }
      await new Promise((r) => setTimeout(r, 500));
    }
    await stopRuntime();
    const request = contextRequest();
    const runId = request?.run_id ?? workRuns(runtime)[0]?.runId ?? null;
    const observations = runId === null ? [] : runtime.store.db.prepare("SELECT sequence,body FROM context_observations WHERE run_id=? ORDER BY sequence").all(runId)
      .map((row) => JSON.parse(String(row.body)) as { occupiedInputTokens: number; observedAt: string });
    const latches = runId === null ? [] : runtime.store.db.prepare("SELECT reason,request_id FROM context_latches WHERE run_id=?").all(runId).map((row) => ({ ...row }));
    const sourceDir = runId === null ? null : (workRuns(runtime).find((run) => run.runId === runId)?.body.drive?.sourceDir as string | undefined) ?? null;
    const usageDir = sourceDir === null ? null : join(sourceDir, "run", "context-usage");
    const files = usageDir !== null && existsSync(usageDir) ? readdirSync(usageDir).filter((name) => name.endsWith(".json")) : [];
    const filePeaks = files.map((name) => { try { return Number((JSON.parse(readFileSync(join(usageDir!, name), "utf8")) as { peak?: unknown }).peak); } catch { return Number.NaN; } });
    summary.context = { threshold: contextThreshold, runId, request: request ?? null, observations, latches, usageFiles: files, filePeaks,
      drive: runId === null ? null : workRuns(runtime).find((run) => run.runId === runId)?.body.drive?.contextReading ?? null };
    checks.notTimedOut = !timedOut;
    checks.contextObservedTwice = observations.length >= 2;
    checks.contextPeakMatchesCcloop = observations.length > 0 && filePeaks.length > 0 && filePeaks.every(Number.isSafeInteger)
      && Math.max(...observations.map((o) => o.occupiedInputTokens)) === Math.max(...filePeaks);
    checks.contextLatched = latches.length === 1 && (latches[0] as { reason?: unknown }).reason === "context-threshold-crossed";
    checks.contextHandoffSettledDelivered = request !== undefined && String(request.state).startsWith("settled-") && Number(request.delivered) === 1;
    checks.humanUntouched = JSON.stringify(human()) === JSON.stringify(humanBefore);
    checks.orcaHomeUntouched = JSON.stringify(snapshot(orcaHome)) === JSON.stringify(orcaHomeBefore);
    checks.claudeProjectsUntouched = JSON.stringify(claudeProjectsList()) === JSON.stringify(claudeProjectsBefore);
    checks.shutdownClean = summary.shutdown === true;
    summary.checks = checks;
    summary.finishedAt = new Date().toISOString();
    runtime.close();
    await writeFile(join(root, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    console.log(JSON.stringify({ summary: join(root, "summary.json"), context: { runId, observations: observations.length, latches, request: request ?? null }, failed }, null, 2));
    process.exit(failed.length === 0 ? 0 : 1);
  }
  let settle = true;
  if (scenario === "deadline") {
    settle = false;
    // Stop only once claude has closed a message inside execute, so the cut phase has usage to report.
    if (await waitFor(() => closedObservation() !== null, 200)) {
      const observed = closedObservation()!;
      observedPath = observed.path;
      firstRunId = workRuns(runtime)[0]!.runId;
      parkedRunIds.add(firstRunId);
      const stopAt = Date.now();
      summary.stopAt = { at: new Date(stopAt).toISOString(), observedTotal: observed.total, observedPath: observed.path, runId: firstRunId };
      const stopped = await runtime.service.handoffStop(raw(runtime, "stop", "handoff-stop", { handoffDeadlineAt: new Date(stopAt + 2_000).toISOString() }));
      if ("error" in stopped || stopped.result.kind !== "handoff-stopped") throw new Error(`handoff-stop refused: ${JSON.stringify(stopped)}`);
      const [requestId] = stopped.result.requestIds;
      summary.handoffRequestIds = stopped.result.requestIds;
      if (requestId !== undefined) {
        await waitFor(() => ["settled-recoverable", "settled-unrecoverable", "outcome-unknown"].includes(requestState(runtime, requestId)), 200);
        handoffState = requestState(runtime, requestId);
        summary.handoffRequestState = handoffState;
        summary.handoffSettledMs = Date.now() - stopAt;
      }
      if (handoffState === "settled-recoverable") {
        // The panel's rule (web/src/ControlGroupView.tsx `continuableRuns`), as D1's panelSelections applies it.
        const view = readControlGroup(runtime.store, runtime.epoch, "g");
        const selections = view.runs.flatMap((run) => {
          if (run.taskId === null || run.continuable !== true) return [];
          const checkpoint = view.checkpoints.find((candidate) => candidate.runId === run.runId && candidate.state !== "unknown");
          return checkpoint ? [{ taskId: run.taskId, predecessorRunId: run.runId, checkpointId: checkpoint.checkpointId }] : [];
        });
        summary.resumeSelections = selections;
        const resumed = await runtime.service.resumeFromHandoff(raw(runtime, "resume", "resume-from-handoff", { selections }));
        summary.resumed = "error" in resumed ? resumed.error : resumed.result.kind;
        settle = !("error" in resumed);
      }
    }
  }
  if (scenario === "cap-restart") {
    // `releasable` says other work still holds budget: the answer is read once nothing runs and Orca asks for a limit.
    settle = await waitFor(() => { const wait = groupCapWait(runtime.store, "g"); return wait?.state === "limit" && wait.taskIds.length === taskIds.length; }, 200);
    const wait = groupCapWait(runtime.store, "g");
    summary.capWait = wait;
    for (const run of workRuns(runtime)) if (run.body.state === "settled-recoverable") parkedRunIds.add(run.runId);
    summary.parked = workRuns(runtime).map((run) => ({ runId: run.runId, task: run.task, state: run.body.state, stopReason: run.body.drive?.stopReason ?? null, tokens: run.body.cumulative?.work?.tokens }));
    const printed = /--limit (\d+)/.exec(wait?.next ?? "");
    checks.bothParked = settle && parkedRunIds.size === taskIds.length;
    if (settle && printed !== null) {
      const tokens = Number(printed[1]);
      if (tokens > raiseCap) throw new Error(`the printed limit ${tokens} is above --raise-cap ${raiseCap}: not answered`);
      const { groupLimit } = readBudgetProposal(runtime.store, "g");
      const raised = runtime.service.setLimit(raw(runtime, "raise", "set-limit", { limit: { ...groupLimit, tokens } }));
      if ("error" in raised) throw new Error(`the printed limit was refused: ${JSON.stringify(raised.error)}`);
      summary.raisedTo = tokens;
      const continuing = () => workRuns(runtime).filter((run) => !parkedRunIds.has(run.runId));
      const active = () => runtime.store.db.prepare("SELECT COUNT(DISTINCT work_item_id) AS n FROM runs WHERE group_id='g' AND active=1").get()!.n === taskIds.length;
      checks.bothRestartedTogether = await waitFor(active, 50);
      summary.continuations = continuing().map((run) => ({ runId: run.runId, task: run.task, liveCeiling: run.body.liveCeiling ?? null }));
    } else settle = false;
  }
  if (settle) await waitFor(() => false, 1000);
  if (scenario === "model-review") {
    const groupBody = (id: string) => JSON.parse(String(runtime.store.db.prepare("SELECT body FROM groups WHERE id=?").get(id)!.body)) as Record<string, unknown>;
    const until = async (done: () => boolean) => { while (!done()) { if (Date.now() > deadline) { timedOut = true; return false; } await new Promise((r) => setTimeout(r, 500)); } return true; };
    checks.workDone = allDone(runtime);
    checks.landedOnMain = checks.workDone && await until(() => readGroupIntegration(groupBody("g"))?.integratedCommit != null);
    if (checks.landedOnMain) {
      const asked = runtime.service.runCheckNow({ schema: "orca-raw-command-v1", commandId: "review-now", actorId: "human", verb: "run-check-now", target: { kind: "repository", repoId }, payload: { kind: "model-review" }, expectedRevision: 0 } as never);
      if ("error" in asked) throw new Error(`run-check-now refused: ${JSON.stringify(asked.error)}`);
      const reviewId = () => runtime.store.db.prepare("SELECT id FROM groups WHERE substr(id,1,10)='sysreview-'").get()?.id as string | undefined;
      checks.reviewSettled = await until(() => { const id = reviewId(); return id !== undefined && readSystemDebugMark(groupBody(id))?.settled != null; });
      const id = reviewId();
      if (id !== undefined) {
        const settled = readSystemDebugMark(groupBody(id))?.settled ?? null;
        const commands = runtime.store.db.prepare("SELECT result FROM commands WHERE group_id=? ORDER BY rowid").all(id).map((row) => JSON.parse(String(row.result)) as { actorId?: string; verb?: string });
        const agent = JSON.parse(String(runtime.store.db.prepare("SELECT body FROM work_items WHERE group_id=? LIMIT 1").get(id)!.body)).agent as { agent?: string; model?: string } | undefined;
        const reviewed = workItem(runtime, "a").agent as { agent?: string; model?: string };
        summary.review = { groupId: id, settled, agent, commands: commands.map(({ actorId, verb }) => ({ actorId, verb })), ledger: readControlGroup(runtime.store, runtime.epoch, id).ledger,
          findings: runtime.store.db.prepare("SELECT id FROM groups WHERE substr(id,1,11)='sysfinding-'").all().map((row) => String(row.id)) };
        checks.reviewCompleted = settled?.state === "completed";
        checks.reviewNeededNobody = commands.length > 0 && commands.every(({ actorId }) => actorId !== "human");
        checks.reviewAgentIsTheGroups = agent !== undefined && agent.agent === reviewed.agent && agent.model === reviewed.model;
      }
    }
  }
  if (scenario === "setup-red") {
    // The ladder pass answers a blocked run once ccloop's final verification is collected: it notes why it leaves the run
    // out, or pays for another run.
    while (Date.now() <= deadline && ladderSkips(runtime).length === 0 && workRuns(runtime).length === 1) await new Promise((r) => setTimeout(r, 500));
  }
} finally {
  await stopRuntime();
}

if (scenario === "model-review") {
  // The review is its own group, so the checks below (group g's calls, a main nobody moved) do not describe this scenario.
  checks.notTimedOut = !timedOut;
  checks.orcaHomeUntouched = JSON.stringify(snapshot(orcaHome)) === JSON.stringify(orcaHomeBefore);
  checks.shutdownClean = summary.shutdown === true;
  summary.taskLedger = readControlGroup(runtime.store, runtime.epoch, "g").ledger;
  summary.checks = checks;
  runtime.close();
  await writeFile(join(root, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  console.log(JSON.stringify({ summary: join(root, "summary.json"), review: summary.review ?? null, failed }, null, 2));
  process.exit(failed.length === 0 ? 0 : 1);
}
const runs = workRuns(runtime);
summary.runs = runs.map((run) => ({ runId: run.runId, task: run.task, state: run.body.state, drive: run.body.drive }));
const ledger = readControlGroup(runtime.store, runtime.epoch, "g").ledger;
summary.ledger = ledger;
const delivered = (id: string): unknown => runtime.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(id);

// Usage copied from ccloop's retained evidence. codex: the turn.completed row of each provider call. claude: the
// runner's answer in stdout.json, whose tokenUsage is input + output as ccloop books it; a call cut before it answered
// (no tokenUsage) books what the runner observed in the stream, observed-usage.json's total (Orca claude stream usage
// (2026-09-27), spec §6.4), marked `observed`. `aborted` and `endedAt` come from ccloop's outcome.json, so the
// deadline scenario can order the continuation after the cut.
type Call = { role: string; phase: string; file: string; usage: unknown; total: number | null; observed?: boolean; aborted?: boolean; endedAt?: number };
const calls: Call[] = kind === "omp"
  ? findEvidence("events.jsonl").filter((file) => file.includes("/omp/")).map((file) => {
    const messages = readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line)).filter((row) => row.type === "message_end" && row.message?.role === "assistant");
    const usage = messages.map((row) => row.message.usage);
    const total = usage.length > 0 && usage.every((row) => Number.isSafeInteger(row?.totalTokens)) ? usage.reduce((sum, row) => sum + row.totalTokens, 0) : null;
    const phase = file.split("/omp/")[1]!.split("/")[1]!;
    return { role: file.includes("/reconcile-") ? "reconcile" : "worker", phase, file, usage, total };
  })
  : kind === "codex"
  ? findEvidence("events.jsonl").filter((file) => file.includes("/codex/")).map((file) => {
    const completed = readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line)).filter((row) => row.type === "turn.completed");
    const usage = completed.at(-1)?.usage ?? null;
    const phase = file.split("/codex/")[1]!.split("/")[1]!;
    return { role: file.includes("/reconcile-") ? "reconcile" : "worker", phase, file, usage, total: usage === null ? null : Number(usage.input_tokens) + Number(usage.output_tokens) };
  })
  : findEvidence("stdout.json").filter((file) => file.includes("/claude/")).map((file) => {
    const text = readFileSync(file, "utf8");
    let answer: { tokenUsage?: number; usageEvidence?: unknown } | null = null;
    try { answer = text.trim() === "" ? null : JSON.parse(text); } catch { answer = null; }
    const phase = file.split("/claude/")[1]!.split("/")[1]!;
    const dir = dirname(file);
    const outcomePath = join(dir, "outcome.json");
    const outcome = existsSync(outcomePath) ? JSON.parse(readFileSync(outcomePath, "utf8")) as { reason?: string } : null;
    const base = { role: file.includes("/reconcile-") ? "reconcile" : "worker", phase, file, aborted: outcome?.reason === "aborted", endedAt: existsSync(outcomePath) ? statSync(outcomePath).mtimeMs : undefined };
    if (typeof answer?.tokenUsage === "number") return { ...base, usage: answer.usageEvidence ?? null, total: answer.tokenUsage, observed: false };
    let observed: { total?: unknown } | null = null;
    try { observed = JSON.parse(readFileSync(join(dir, "observed-usage.json"), "utf8")); } catch { observed = null; }
    return { ...base, usage: observed, total: typeof observed?.total === "number" ? observed.total : null, observed: observed !== null };
  });
// Claude's own report per call (scripts/claude-tee.mjs): dollars and cache counts ccloop does not keep. The kept
// output is stream-json NDJSON; the envelope is its LAST `type: "result"` line. A call with none (cut before it
// answered) reported no dollars: it is kept as aborted with a null cost, never estimated.
type Envelope = { type?: string; total_cost_usd?: number; usage?: Record<string, unknown>; modelUsage?: unknown; is_error?: boolean; subtype?: string; num_turns?: number; duration_ms?: number };
const rawClaude = existsSync(claudeRaw) ? readdirSync(claudeRaw).filter((name) => !name.endsWith(".argv.json")).sort().map((name) => {
  const events = readFileSync(join(claudeRaw, name), "utf8").split("\n").flatMap((line): Envelope[] => {
    try { const event = JSON.parse(line) as unknown; return event !== null && typeof event === "object" && !Array.isArray(event) ? [event as Envelope] : []; } catch { return []; }
  });
  const envelope = events.filter((event) => event.type === "result").at(-1);
  if (envelope === undefined) return { name, aborted: true, totalCostUsd: null, lines: events.length };
  return { name, aborted: false, subtype: envelope.subtype ?? null, isError: envelope.is_error ?? null, totalCostUsd: envelope.total_cost_usd ?? null, usage: envelope.usage ?? null, modelUsage: envelope.modelUsage ?? null, numTurns: envelope.num_turns ?? null, durationMs: envelope.duration_ms ?? null };
}) : [];
summary.claudeRawCalls = rawClaude;
// The --model each claude call actually received, from the tee's argv files (the agent's own record, not Orca's).
const claudeModels = existsSync(claudeRaw) ? readdirSync(claudeRaw).filter((name) => name.endsWith(".argv.json")).sort().map((name) => {
  const argv = JSON.parse(readFileSync(join(claudeRaw, name), "utf8")) as string[];
  const index = argv.indexOf("--model");
  return index < 0 ? null : argv[index + 1] ?? null;
}) : [];
summary.claudeArgvModels = claudeModels;
// The sum over the calls that reported a cost -- null, not zero, when none did (fake modes) -- and how many did not.
const costed = rawClaude.filter((call) => typeof call.totalCostUsd === "number");
summary.claudeReportedUsd = costed.length > 0 ? costed.reduce((sum, call) => sum + Number(call.totalCostUsd), 0) : null;
summary.claudeCallsWithoutCost = rawClaude.length - costed.length;
summary.providerCalls = calls;
const ccloopTotal = calls.reduce((sum, call) => sum + (call.total ?? 0), 0);
summary.ccloopReportedTokens = ccloopTotal;

// The spend cap as ccloop itself received it, not as Orca meant it.
const policies = findEvidence("loop-contract.json").map((file) => JSON.parse(readFileSync(file, "utf8")).executionPolicy);
summary.ccloopExecutionPolicies = policies;
// Every contract ccloop received -- the reconciliation's included -- is within the per-task cap.
checks.ccloopPolicyCapped = policies.length >= taskIds.length && policies.every((policy) => policy.tokenBudget <= taskTokens && policy.maxAttempts <= taskAttempts);
checks.notTimedOut = !timedOut;
// deadline: the cut run parks settled-recoverable (D1); every other run -- the continuation -- settles.
checks.runSettled = runs.length >= taskIds.length && runs.every((run) => run.body.state === (parkedRunIds.has(run.runId) ? "settled-recoverable" : "settled"));
checks.workDone = allDone(runtime);
checks.cleanedUp = runs.length > 0 && runs.every((run) => run.body.drive?.cleanedUp === true);
const landedFiles = scenario === "cap-restart" ? tasks.flatMap((task) => task.files) : tasks[0]!.files;
const landedOf = (file: string): string | null => {
  try { return execFileSync("git", ["show", `refs/heads/orca/g:${file}`], { cwd: repo, encoding: "utf8" }); } catch { return null; }
};
const landed = landedOf(landedFiles[0]!);
summary.landedContent = scenario === "deadline" || scenario === "cap-restart" ? Object.fromEntries(landedFiles.map((file) => [file, landedOf(file)])) : landed;
// conflict: the base line first, then A and B in either order, nothing else (a reconciliation leaving markers is refused by Orca).
checks.landedBytes = scenario === "single" ? landed === "42\n"
  : scenario === "decision" ? landed !== null
  : scenario === "deadline" ? landedFiles.every((file) => landedOf(file) === numberFiles[file])
  : scenario === "cap-restart" ? tasks.every((task) => Object.entries(numbersUnder(task.taskId)).every(([file, text]) => landedOf(file) === text))
  : landed !== null && ["base\nA\nB\n", "base\nB\nA\n"].includes(landed);
// The landing may also add the run's ledger file under .decisions/ (control-run decisions spec §3.1): any real agent may
// report a decision (omp did for a failed setup command, 2026-12-25).
checks.onlyTargetChanged = (() => { try { return g(repo, "diff", "--name-only", "main", "refs/heads/orca/g").split("\n").filter((path) => !path.startsWith(".decisions/")).join("\n") === [...landedFiles].sort().join("\n"); } catch { return false; } })();
if (scenario === "decision") {
  // What the agent reported in each execute answer ccloop kept, and what landed in the ledger on orca/g.
  summary.reported = findEvidence("execution.json").map((file) => {
    let answer: Record<string, unknown> | null = null;
    try { answer = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>; } catch { answer = null; }
    return { file, decisions: answer?.decisions ?? null, debug: answer?.debug ?? null };
  });
  summary.landedDecisions = (() => {
    try {
      return Object.fromEntries(g(repo, "ls-tree", "-r", "--name-only", "refs/heads/orca/g", "--", ".decisions").split("\n").filter(Boolean).map((path) => [path, landedOf(path)]));
    } catch { return null; }
  })();
}
const reconciled = runs.filter((run) => run.body.drive?.reconcile != null);
summary.reconciled = reconciled.map((run) => ({ runId: run.runId, task: run.task, reconcile: run.body.drive.reconcile }));
checks.reconciledAsExpected = scenario !== "conflict" ? reconciled.length === 0 : reconciled.length === 1 && reconciled[0]!.body.drive.reconcile.outcome === "succeeded";
checks.humanUntouched = JSON.stringify(human()) === JSON.stringify(humanBefore);
checks.dispatchNotBlocked = runtime.store.dispatchBlocked === false;
// deadline: the run parked recoverable publishes no projection or task handoff for its checkpoint (the continuation's
// landing does), so for it only the publish error is checked.
checks.published = runs.length > 0 && runs.every((run) => run.body.drive?.publishError === null && (parkedRunIds.has(run.runId)
  || JSON.stringify(delivered(`projection:${run.body.checkpointId}`)) === JSON.stringify({ delivered: 1 }))
  && (parkedRunIds.has(run.runId) || JSON.stringify(delivered(`task-handoff:g:${run.task}:${run.body.checkpointId}`)) === JSON.stringify({ delivered: 1 })));
// Workers: plan, execute, verify per task. The reconciliation: none in single, at least one call in conflict (its
// phases are recorded, not predicted).
const phasesOf = (role: string) => calls.filter((call) => call.role === role).map((call) => call.phase).sort();
if (scenario === "deadline") {
  // Recorded, not predicted: at least one execute was cut, and after the (first) cut a plan, an execute and a verify ran.
  const workers = calls.filter((call) => call.role === "worker");
  const cut = workers.filter((call) => call.phase === "execute" && call.aborted === true).map((call) => call.endedAt ?? Infinity).sort((x, y) => x - y)[0];
  const after = new Set(workers.filter((call) => cut !== undefined && call.aborted !== true && (call.endedAt ?? -Infinity) > cut).map((call) => call.phase));
  checks.providerCalls = cut !== undefined && ["plan", "execute", "verify"].every((phase) => after.has(phase)) && phasesOf("reconcile").length === 0;
} else if (scenario === "cap-restart") {
  // A continuation goes on from the phase that was cut, so its phases are recorded, not predicted.
  summary.workerPhases = phasesOf("worker");
  checks.providerCalls = phasesOf("reconcile").length === 0 && calls.filter((call) => call.aborted === true).length >= taskIds.length;
} else {
  checks.providerCalls = JSON.stringify(phasesOf("worker")) === JSON.stringify(taskIds.flatMap(() => ["execute", "plan", "verify"]).sort())
    && ((scenario === "single" || scenario === "decision") ? phasesOf("reconcile").length === 0 : phasesOf("reconcile").length > 0);
}
if (scenario === "deadline") {
  // The execute the stop was aimed at did not finish: ccloop's own outcome for that call says it was aborted.
  const outcomePath = observedPath === null ? null : join(dirname(observedPath), "outcome.json");
  checks.executeWasCut = outcomePath !== null && existsSync(outcomePath) && JSON.parse(readFileSync(outcomePath, "utf8")).reason === "aborted";
  // What Orca booked for the cut run (D1): every work usage event known, and the last above the first.
  const workUsage = firstRunId === null ? [] : runtime.store.db.prepare("SELECT body FROM usage_events WHERE run_id=? ORDER BY seq").all(firstRunId)
    .map((row) => JSON.parse(String(row.body)) as { bucket: string; cumulative: { tokens: number } | null })
    .filter((event) => event.bucket === "work");
  summary.firstRunWorkUsage = workUsage;
  checks.observedUsageBooked = workUsage.length >= 2 && workUsage.every((event) => event.cumulative !== null)
    && workUsage.at(-1)!.cumulative!.tokens > workUsage[0]!.cumulative!.tokens;
  checks.requestRecoverable = handoffState === "settled-recoverable";
  const parked = firstRunId === null ? null : readDriverRun(runtime.store, firstRunId) as unknown as { unknown?: { work?: unknown } };
  checks.unknownWorkFalse = parked?.unknown?.work === false;
}
checks.everyCallHasUsage = calls.length > 0 && calls.every((call) => call.total !== null && call.total > 0);
checks.ledgerKnown = ledger.usageUnknown === false;
// cap-restart: a call cut after it streamed usage has both an answer and an observation, so what ccloop booked is read from its
// own total per run (control/usage.json), not summed from the calls.
const bookedByCcloop = scenario !== "cap-restart" ? ccloopTotal : runs.reduce((sum, run) => {
  const usage = JSON.parse(readFileSync(join(run.body.drive.sourceDir, "control", "usage.json"), "utf8")) as { totals: { work: { tokens: number } } };
  return sum + usage.totals.work.tokens;
}, 0);
checks.ledgerMatchesCcloop = ledger.used.tokens === bookedByCcloop;
checks.orcaHomeUntouched = JSON.stringify(snapshot(orcaHome)) === JSON.stringify(orcaHomeBefore);
checks.claudeProjectsUntouched = JSON.stringify(claudeProjectsList()) === JSON.stringify(claudeProjectsBefore);
if (kind === "claude") {
  // Each claude call's --model is what the frozen selection spells: `<model>[1m]` exactly when the window is 1M.
  const expected = (m: string) => contextWindow === 1_000_000 ? `${m}[1m]` : m;
  const models = Object.values(summary.agents as Record<string, { model: string }>).map((agent) => expected(agent.model));
  checks.claudeArgvModel = claudeModels.length > 0 && claudeModels.length === rawClaude.length && claudeModels.every((model) => model !== null && models.includes(model));
}
if (kind === "omp") {
  const ompCalls = calls.filter((call) => call.role === "worker");
  checks.ompModel = ompCalls.length === 3 && ompCalls.every((call) => Array.isArray(call.usage) && call.usage.length > 0);
  checks.ompNoExtraPhase = JSON.stringify(phasesOf("worker")) === JSON.stringify(["execute", "plan", "verify"]);
}
if (fake && (scenario === "single" || scenario === "decision")) checks.fakeCallsExact = existsSync(`${marker}.calls`) && readFileSync(`${marker}.calls`, "utf8").trim().split("\n").join(",") === "plan,execute,verify";
if (fakeClaude && scenario === "single") checks.fakeCallsExact = existsSync(`${marker}.tasks`) && readFileSync(`${marker}.tasks`, "utf8").trim().split("\n").map((line) => line.split(" ")[0]).join(",") === "plan,execute,verify";
if (fakeOmp) checks.fakeCallsExact = fakeOmpCalls() === "plan,execute,verify";
if (isFake) summary.fakeScripted = existsSync(`${marker}.tasks`) ? readFileSync(`${marker}.tasks`, "utf8").trim().split("\n") : null;
if (scenario === "setup-red") {
  // Nothing is to land here: what a landing proves is dropped, and the stop is checked instead.
  for (const name of ["runSettled", "workDone", "cleanedUp", "landedBytes", "onlyTargetChanged", "published", "providerCalls", "ompModel", "ompNoExtraPhase", "fakeCallsExact"]) delete checks[name];
  const drive = runs[0]?.body.drive;
  checks.stoppedForAPerson = runs.length === 1 && runs[0]!.body.state === "blocked" && drive?.failureCause?.cause === "required-check-failed";
  checks.nothingLanded = landed === null;
  const command = summary.setupCommand = setupCommand;
  checks.rejectionNamesSetup = findEvidence("verify.json").some((file) => readFileSync(file, "utf8").includes(`setup command failed: ${command}`));
  summary.ladderSkips = ladderSkips(runtime);
  checks.notPaidAgain = JSON.stringify(summary.ladderSkips) === JSON.stringify([{ reason: "setup-failed" }]);
}
checks.shutdownClean = summary.shutdown === true;

summary.checks = checks;
summary.finishedAt = new Date().toISOString();
runtime.close();
await writeFile(join(root, "summary.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
console.log(JSON.stringify({ summary: join(root, "summary.json"), ccloopReportedTokens: ccloopTotal, ledgerUsedTokens: ledger.used.tokens, claudeReportedUsd: summary.claudeReportedUsd ?? null, failed }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
