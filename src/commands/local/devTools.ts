import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { EntryRejection } from "../../entry/envelope.js";
import { answered } from "../output.js";
import type { CommandIo, LocalIo, LocalResult, ParsedArgs } from "../types.js";

/**
 * CLI v2 plan Task 7: the ledger and dev tools, moved verbatim out of src/cli.ts so the registry rows
 * (`orca decision validate|metrics|compact-reviews`, `orca plan preview`, `orca dev …`) call this code; the old
 * top-level arms are gone (plan Task 14). Each loads its modules on demand (Review Focus 1).
 */
export async function collectLedgerFiles(paths: string[]): Promise<{ files: string[]; errors: string[] }> {
  const files: string[] = [];
  const errors: string[] = [];

  for (const path of paths) {
    let info;
    try {
      info = await stat(path);
    } catch {
      errors.push(`cannot stat: ${path}`);
      continue;
    }
    if (info.isDirectory()) {
      // Top-level only: spec §3.0 says .decisions/ has no subdirectories, and
      // §3.7.1's archive/ should not be scanned by default.
      const entries = await readdir(path, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith(".jsonl")) {
          files.push(join(path, entry.name));
        }
      }
    } else {
      files.push(path);
    }
  }

  return { files, errors };
}

/** Every finding is one stderr line as it is found, and one row of the body. */
export async function runValidate(args: ParsedArgs, io: LocalIo): Promise<LocalResult> {
  const paths = args.positionals.path as string[];
  const { validateFile } = await import("../../ledger/validateFile.js");
  const { files, errors } = await collectLedgerFiles(paths);
  for (const error of errors) io.stderr(`${error}\n`);
  const findings: Array<{ file: string; line: number; verdict: "rejected" | "downgraded"; reasons: readonly string[] }> = [];
  let sawRejected = errors.length > 0;
  let sawDowngraded = false;

  // Two passes, not one. An overturned references the decision it overturns,
  // and that decision lives in the run that made it -- while the fix agent
  // overturning it is a later run writing a different file. Validating file by
  // file can never resolve that. The first pass collects every decision id in
  // whatever this invocation was pointed at; the second validates against it,
  // so "could not resolve" means precisely "not in what was scanned", and the
  // rejection message says so.
  const texts = new Map<string, string>();
  const allDecisionIds = new Set<string>();
  for (const file of files) {
    const text = await readFile(file, "utf8");
    texts.set(file, text);
    for (const raw of text.split("\n")) {
      if (raw.trim().length === 0) continue;
      try {
        const parsed = JSON.parse(raw) as { ev?: unknown; id?: unknown };
        if (parsed.ev === "decision" && typeof parsed.id === "string") allDecisionIds.add(parsed.id);
      } catch {
        // A line that does not parse is the second pass's problem, not this one's.
      }
    }
  }

  for (const file of files) {
    const text = texts.get(file) as string;
    const verdict = validateFile(text.split("\n"), { externalDecisionIds: allDecisionIds });

    for (const line of verdict.lines) {
      if (line.result.verdict !== "rejected" && line.result.verdict !== "downgraded") continue;
      const { verdict: found, reasons } = line.result;
      findings.push({ file, line: line.lineNumber, verdict: found, reasons });
      io.stderr(`${file}:${line.lineNumber}: ${found === "rejected" ? found : "downgraded to tier 0"}: ${reasons.join("; ")}\n`);
    }

    if (verdict.verdict === "rejected") sawRejected = true;
    if (verdict.verdict === "downgraded") sawDowngraded = true;
  }

  const verdict = sawRejected ? "rejected" : sawDowngraded ? "downgraded" : files.length === 0 ? "nothing-validated" : "ok";

  // An empty green is the cardinal sin here (AGENTS.md Rule 9): validating
  // zero files is not the same claim as validating N files and finding them
  // all fine. Fail loud rather than print "ok" for a check that checked
  // nothing — chosen over rewording the line because a non-zero exit is what
  // CI actually keys off of; a human-only wording fix would still let a
  // silently-empty scan pass a script that gates on exit code.
  if (verdict === "nothing-validated") io.stderr("error: 0 ledger files found — nothing was validated\n");
  return answered({ schema: "orca-decision-validate-v1", verdict, files: files.length, errors, findings },
    () => (verdict === "ok" ? `ok: ${files.length} ledger file(s)` : ""), verdict === "ok" ? 0 : verdict === "downgraded" ? 2 : 1);
}

export async function runPlanPreview(args: ParsedArgs, io: LocalIo): Promise<LocalResult> {
  // spec §9.4: `plan` is not a sibling implementation of `run`'s front half,
  // it IS that front half — loadRound and renderRound are the same two calls
  // `orca run` makes before it spawns anything. Two implementations of "read
  // → validate → compute write sets → build the graph → layer it" would drift,
  // and the drift's direction is the worst one: the picture a person approved
  // stops being the graph that runs.
  // *** ERRATUM (consolidation step 3, 2026-10-01, Orca session be653b22, controller ruling C-1) -- `orca run` is
  // deleted; loadRound and renderRound are now the calls the control path's `runPreparedRound` round makes. ***
  // *** #644 S5 (2026-12-08): `runPreparedRound` has retired; this preview IS the remaining caller. ***
  const { loadRound, renderRound } = await import("../../scheduler/roundPreview.js");
  const { preflight } = await import("../../scheduler/preflight.js");
  const loaded = await loadRound(String(args.positionals.path));
  if ("rejections" in loaded) {
    for (const r of loaded.rejections) io.stderr(`rejected: ${r.code}: ${r.message}\n`);
    return answered({ schema: "orca-plan-preview-v1", rejections: loaded.rejections }, () => "", 1);
  }
  const { round } = loaded;

  // Ruling 3 (Task 6): the real runtime preflight (work branch already
  // exists, base not a real commit, target worktree dirty) reads a ref and
  // porcelain output against the target repo — spec §9.1(4) says explicitly
  // that reading those does not count as "touching" it, which is what lets
  // `plan` (spec §9.2: zero side effects) call this and print real verdicts
  // instead of a permanent "not evaluated".
  const preflightReport = await preflight(round.plan, round.baseBranch);

  // spec §9.3 (final review, Important 2): `plan` answers "is this plan legal
  // and how would it run". §4.2's three runtime checks are up-front
  // REJECTIONS, and §9.3 gives a rejected plan exit 1 — so `orca plan preview` on a
  // dirty worktree printing `[fail] dirty-worktree: …` and then exiting 0 was
  // a broken contract, not a warning. §9.3's "warnings do not affect the exit
  // code" carve-out is about DEGRADATION (a fully serial plan is legal; a
  // person may want it), not about a check that failed.
  //
  // The report is printed on that exit too, --quiet or not.
  const { layers, explicit, implicit, writeSets } = round.graph;
  return answered({
    schema: "orca-plan-preview-v1", rejections: preflightReport.rejections, base: { branch: round.baseBranch, sha: round.baseSha },
    layers, explicit, implicit, writeSets: Object.fromEntries(writeSets),
  }, () => renderRound(round, preflightReport, args.global.verbose), preflightReport.rejections.length > 0 ? 1 : 0);
}

export async function runCorrect(args: string[], io: CommandIo): Promise<number> {
  const { correct } = await import("../../corrections/correct.js");
  const { CorrectRejection } = await import("../../corrections/rejection.js");
  try {
    return await correct(args);
  } catch (err) {
    // A named refusal answers with its own exit code (spec §14.14). Anything
    // else is not this handler's to diagnose — it falls through to the
    // top-level arm, which answers 3.
    if (err instanceof CorrectRejection) {
      io.stderr(`rejected: ${err.code}: ${err.message}\n`);
      return err.exitCode;
    }
    throw err;
  }
}

/**
 * spec §5, §7. Read-only: no file is written, no lock is taken.
 *
 * The exit code is NOT simply "were there bad lines". spec §5.2 exempts a torn
 * LAST line — that is the expected race of reading an append-only file while
 * someone appends — so 6 fires only when at least one bad line is NOT torn. A
 * flag per read could not express that; `torn` therefore lives on each line.
 *
 * ⚠️ Exit 6 still carries the report. A read-only reporting tool that gives a
 * person nothing because one line is bad is out of proportion, so the criterion
 * asserts stdout is non-empty too.
 */
export async function runMetrics(args: ParsedArgs, io: LocalIo): Promise<LocalResult> {
  const repos = repoPairs(args);
  const { collect } = await import("../../metrics/collect.js");
  const { computeMetrics } = await import("../../metrics/compute.js");
  const { renderTable, renderTiming, reportBody } = await import("../../metrics/report.js");
  const { MetricsRejection } = await import("../../metrics/rejection.js");
  const { correctionsDir } = await import("../../corrections/paths.js");
  const started = performance.now();
  try {
    const observations = await collect({
      root: args.flags.root as string | undefined,
      repos,
      // Read-time evaluation, so ORCA_CORRECTIONS_DIR is honoured (Rule 17):
      // every criterion in this subsystem points it at a throwaway directory,
      // and a module-level constant would have frozen the real ~/.orca in.
      correctionsDir: correctionsDir(io.env),
      asOf: args.flags["as-of"] as string | undefined,
    });
    const report = computeMetrics(observations, { bucket: "month" });
    // spec §4.1 / §6 item 3: the one quantity that varies every run goes to
    // stderr, never into --json, or no golden could ever be diffed.
    io.stderr(renderTiming(performance.now() - started));
    return answered(reportBody(report), () => renderTable(report), report.malformed_lines.some((line) => !line.torn) ? 6 : 0);
  } catch (err) {
    if (err instanceof MetricsRejection) throw new EntryRejection(err.code, err.message);
    throw err;
  }
}

/** `--repo <projectKey>=<path>`, repeatable. */
function repoPairs(args: ParsedArgs): Array<{ projectKey: string; path: string }> {
  return ((args.flags.repo ?? []) as string[]).map((pair) => {
    const split = pair.indexOf("=");
    if (split <= 0) throw new EntryRejection("control-cli-argument-invalid", `--repo wants <projectKey>=<path>, got ${JSON.stringify(pair)}`);
    return { projectKey: pair.slice(0, split), path: pair.slice(split + 1) };
  });
}

/**
 * reviews compaction spec section 3. Repositories come from collect() -- the
 * same --root/--repo flags as `metrics` and `panel`, so "which repositories
 * are here" has one definition -- and collect()'s refusals pass through by
 * name (section 1.7): a store key nothing resolves means nothing is touched.
 */
export async function runCompactReviews(args: ParsedArgs, io: LocalIo): Promise<LocalResult> {
  const repos = repoPairs(args);
  const { correctionsDir } = await import("../../corrections/paths.js");
  const { collect } = await import("../../metrics/collect.js");
  const { MetricsRejection } = await import("../../metrics/rejection.js");
  const { applyCompaction, compactionReport, dryRunCompaction, renderCompactionReport } = await import("../../panel/compactReviews.js");
  const { buildLedgerViews, wantedDecisions } = await import("../../panel/ledgerViews.js");
  const { reviewsFile } = await import("../../panel/paths.js");
  const { PanelRejection } = await import("../../panel/rejection.js");
  const dir = correctionsDir(io.env);
  try {
    const observations = await collect({ root: args.flags.root as string | undefined, repos, correctionsDir: dir });
    const views = await buildLedgerViews(observations.repos, await wantedDecisions(dir));
    if (args.flags.apply !== true) return answered(compactionReport(await dryRunCompaction(dir, views), "dry-run", reviewsFile(dir)), renderCompactionReport);
    const outcome = await applyCompaction(dir, views);
    return answered(compactionReport(outcome.classification, outcome.wrote ? "applied" : "nothing-to-do", reviewsFile(dir)), renderCompactionReport);
  } catch (err) {
    if (err instanceof MetricsRejection || err instanceof PanelRejection) throw new EntryRejection(err.code, err.message);
    throw err;
  }
}

/** `--flag value` pairs, each allowed flag at most once. Returns an error text instead of throwing. */
export function flagValues(command: string, args: string[], allowed: string[]): Map<string, string> | string {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!allowed.includes(flag) || value === undefined || values.has(flag)) {
      return `orca ${command}: unexpected argument ${JSON.stringify(flag)}`;
    }
    values.set(flag, value);
  }
  return values;
}

export async function runCheckpoint(args: string[], io: CommandIo): Promise<number> {
  const [sub, ...flags] = args;
  const values = sub === "write" ? flagValues("checkpoint write", flags, ["--repo", "--session", "--transcript", "--draft"]) : "orca checkpoint: only write is supported";
  if (typeof values === "string") {
    io.stderr(`${values}\n`);
    return 1;
  }
  const sessionRef = values.get("--session");
  const transcriptPath = values.get("--transcript");
  const draftPath = values.get("--draft");
  if (sessionRef === undefined || draftPath === undefined) {
    io.stderr(`orca dev checkpoint write: --session and --draft are required\n`);
    return 1;
  }
  const { CheckpointRejection, describeLevel } = await import("../../checkpoint/schema.js");
  const { writeCheckpoint } = await import("../../checkpoint/write.js");
  try {
    const result = await writeCheckpoint({ repo: values.get("--repo") ?? process.cwd(), sessionRef, transcriptPath, draftPath });
    const lines = [`wrote ${result.path}`, describeLevel(result.checkpoint.level)];
    for (const m of result.checkpoint.measurements) lines.push(`exit ${m.exitCode}: ${m.command} (output ${m.outputPath})`);
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (err) {
    if (err instanceof CheckpointRejection) {
      io.stderr(`rejected: ${err.code}: ${err.message}\n`);
      return err.exitCode;
    }
    throw err;
  }
}

export async function runResume(args: string[], io: CommandIo): Promise<number> {
  const values = flagValues("resume", args, ["--repo", "--checkpoint"]);
  if (typeof values === "string") {
    io.stderr(`${values}\n`);
    return 1;
  }
  const { resumeOutcome } = await import("../../checkpoint/resume.js");
  const outcome = await resumeOutcome({ repo: values.get("--repo") ?? process.cwd(), checkpointPath: values.get("--checkpoint") });
  if (outcome.rejection !== null) {
    io.stderr(`rejected: ${outcome.rejection.code}: ${outcome.rejection.message}\n`);
    return outcome.exitCode;
  }
  io.stdout(outcome.text);
  return outcome.exitCode;
}
