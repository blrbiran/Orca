import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLevel } from "../level/readLevel.js";
import { bandOf, effectiveThresholds } from "../level/trigger.js";
import { levelOf } from "../level/types.js";
import { git, gitBytes } from "../scheduler/gitExec.js";
import { runMeasurement } from "./measure.js";
import {
  type Checkpoint,
  CheckpointRejection,
  CheckpointSchema,
  type Draft,
  DraftSchema,
  type LevelRecord,
  runIdFor,
} from "./schema.js";
import { repoPaths, writeCheckpointFile } from "./store.js";
import { findTranscript } from "./transcript.js";

export interface WriteOptions {
  repo: string;
  sessionRef: string;
  transcriptPath?: string;
  draftPath: string;
  now?: () => Date;
  env?: NodeJS.ProcessEnv;
}

/**
 * D spec 5 step 2 and 9 item 1. The agent supplies judgment only; the level, HEAD and every measurement's
 * exit code are produced here, so a checkpoint cannot carry a number nobody measured (Rule 14).
 * Spec 2026-12-20-dev-checkpoints-outside-repo D2: written into the repository's common git directory, never committed,
 * and a dirty worktree is recorded (`worktreeChanges`) instead of refused.
 */
export async function writeCheckpoint(opts: WriteOptions): Promise<{ path: string; checkpoint: Checkpoint }> {
  const now = opts.now ?? (() => new Date());
  const env = opts.env ?? process.env;
  // D-launch spec §3.4 (review M3): in a chain session the supervisor fixed this session's id. Writing under another
  // id — say the previous session's, which resume prints — would overwrite that session's exit checkpoint.
  const pinned = env.ORCA_CHAIN_SESSION;
  if (pinned !== undefined && pinned !== "" && pinned !== opts.sessionRef) {
    throw new CheckpointRejection(
      "session-mismatch",
      `this is chain session ${pinned}; --session ${opts.sessionRef} names another session, and writing it would overwrite that session's checkpoint`,
    );
  }
  const { repo, store } = await repoPaths(opts.repo, git);
  const runId = runIdFor(opts.sessionRef);
  if (runId === null) {
    throw new CheckpointRejection("session-ref-unusable", `session ${JSON.stringify(opts.sessionRef)} does not start with eight hex digits, so it cannot name a run`);
  }
  const draft = await readDraft(opts.draftPath);

  const head = (await git(repo, ["rev-parse", "HEAD"])).trim();
  const worktreeChanges = (await changedPaths(repo)).length;
  const transcriptPath = opts.transcriptPath ?? (await findTranscript(opts.sessionRef, env));
  const level = await levelRecord(env, opts.sessionRef, transcriptPath);
  const before = draft.measure.length > 0 ? await worktreeDigest(repo) : null;
  const outputDir = await mkdtemp(join(tmpdir(), `orca-checkpoint-${runId}-`));
  const measurements: Checkpoint["measurements"] = [];
  for (const [index, command] of draft.measure.entries()) {
    const outputPath = join(outputDir, `${index + 1}.txt`);
    const exitCode = await runMeasurement(repo, command, outputPath);
    measurements.push({ command, exitCode, commit: head, observedAt: now().toISOString(), outputPath });
  }
  if (before !== null && (await worktreeDigest(repo)) !== before) {
    throw new CheckpointRejection("measurement-dirtied-worktree", "a measurement changed the worktree; nothing was written");
  }
  if ((await git(repo, ["rev-parse", "HEAD"])).trim() !== head) {
    throw new CheckpointRejection("head-moved", "HEAD moved while measuring; nothing was written");
  }

  const checkpoint = CheckpointSchema.parse({
    v: 2,
    runId,
    runtime: "claude-code",
    sessionRef: opts.sessionRef,
    writtenAt: now().toISOString(),
    head,
    level,
    next: draft.next,
    open: draft.open,
    awaitingHuman: draft.awaitingHuman,
    measurements,
    ...(draft.chain === undefined ? {} : { chain: draft.chain }),
    worktreeChanges,
  });
  const path = await writeCheckpointFile(store, runId, `${JSON.stringify(checkpoint, null, 2)}\n`);
  return { path, checkpoint };
}

async function readDraft(path: string): Promise<Draft> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    throw new CheckpointRejection("draft-invalid", `draft ${path} cannot be read as JSON: ${(err as Error).message}`);
  }
  const parsed = DraftSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CheckpointRejection("draft-invalid", `draft ${path}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  }
  return parsed.data;
}

// execFile's 1 MiB default would refuse a large uncommitted change; the digest reads it whole.
const DIGEST_MAX_BUFFER = 1 << 30;

async function changedPaths(repo: string): Promise<string[]> {
  return (await git(repo, ["status", "--porcelain", "--untracked-files=all"])).split("\n").filter((line) => line !== "");
}

/**
 * Spec 2026-12-20 D2 (second review S1): the content of every uncommitted change, so a measurement that edits an
 * already-modified file is seen. `git diff --binary HEAD` plus each untracked, non-ignored file's name and blob id
 * (`hash-object` without -w: nothing is written). Ignored paths are not covered. Cost: the size of the change.
 */
async function worktreeDigest(repo: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await gitBytes(repo, ["diff", "--binary", "HEAD"], { maxBuffer: DIGEST_MAX_BUFFER }));
  const untracked = (await git(repo, ["ls-files", "-o", "--exclude-standard", "-z"], { maxBuffer: DIGEST_MAX_BUFFER })).split("\0").filter((p) => p !== "");
  if (untracked.length > 0) {
    const ids = (await git(repo, ["hash-object", "--stdin-paths"], { input: `${untracked.join("\n")}\n`, maxBuffer: DIGEST_MAX_BUFFER })).split("\n");
    untracked.forEach((p, i) => hash.update(`\0${p}\0${ids[i]}`));
  }
  return hash.digest("hex");
}

async function levelRecord(env: NodeJS.ProcessEnv, sessionRef: string, transcriptPath: string): Promise<LevelRecord> {
  const { input, thresholds } = await readLevel(env, sessionRef, transcriptPath);
  if (input.kind === "no-reading") return { kind: "no-reading", reason: input.reason };
  const effective = effectiveThresholds(input, thresholds);
  const level = levelOf(input);
  return { kind: "reading", level, windowTokens: input.windowTokens, ...(input.windowAssumedFrom === undefined ? {} : { windowAssumedFrom: input.windowAssumedFrom }), t1: effective.t1, t2: effective.t2, band: bandOf(level, effective) };
}
