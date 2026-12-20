import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Covering } from "../level/trigger.js";
import { git } from "../scheduler/gitExec.js";
import { type ChainMark, type Checkpoint, CheckpointSchema, runIdFor } from "./schema.js";
import { checkpointFileName } from "./store.js";

type Read = { kind: "ok"; checkpoint: Checkpoint } | { kind: "absent" } | { kind: "unreadable"; reason: string };

/** One checkpoint file: absent, unreadable (with the reason), or parsed. Shared by the hook, resume and the chain. */
export async function readCheckpointFile(path: string): Promise<Read> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "unreadable", reason: (err as Error).message };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { kind: "unreadable", reason: `not JSON: ${(err as Error).message}` };
  }
  const parsed = CheckpointSchema.safeParse(raw);
  if (!parsed.success) return { kind: "unreadable", reason: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ") };
  return { kind: "ok", checkpoint: parsed.data };
}

/**
 * D spec 9 item 10, spec 2026-12-20 D4: decided from the session's own checkpoint file -- the only one that can belong
 * to it -- not from a separate debounce state and not by parsing every other session's file on every tool call.
 * An unreadable own file is reported, never silently treated as absent.
 */
export async function findCovering(store: string, sessionRef: string): Promise<{ covering: Covering | null; problems: string[] }> {
  const runId = runIdFor(sessionRef);
  if (runId === null) return { covering: null, problems: [] };
  const path = join(store, checkpointFileName(runId));
  const read = await readCheckpointFile(path);
  if (read.kind === "absent") return { covering: null, problems: [] };
  if (read.kind === "unreadable") return { covering: null, problems: [`${path}: ${read.reason}`] };
  const { sessionRef: owner, level } = read.checkpoint;
  if (owner !== sessionRef || level.kind !== "reading" || level.band === 0) return { covering: null, problems: [] };
  return { covering: { path, band: level.band }, problems: [] };
}

/** Whether `head` is HEAD or an ancestor of it: the checkpoint was written on this line of history. */
export async function onThisLine(repo: string, head: string, runGit: typeof git = git): Promise<boolean> {
  return runGit(repo, ["merge-base", "--is-ancestor", head, "HEAD"]).then(() => true, () => false);
}

export type ExitCheckpointLookup =
  | { kind: "found"; path: string; fileName: string; checkpoint: Checkpoint & { chain: ChainMark } }
  | { kind: "absent"; reason: string };

/**
 * D-launch spec §3.2 / §3.5, spec 2026-12-20 D5: a session's exit checkpoint is its own file in the store, naming this
 * session, carrying `chain`, written on HEAD's line of history (what "present in HEAD's tree" meant when checkpoints
 * were committed). A mid-session checkpoint without `chain` is not one (review I9). Unreadable is "absent" with the reason.
 */
export async function exitCheckpoint(repo: string, store: string, sessionRef: string, runGit: typeof git = git): Promise<ExitCheckpointLookup> {
  const runId = runIdFor(sessionRef);
  if (runId === null) return { kind: "absent", reason: `session ${sessionRef} cannot name a run` };
  const fileName = checkpointFileName(runId);
  const path = join(store, fileName);
  const read = await readCheckpointFile(path);
  if (read.kind === "absent") return { kind: "absent", reason: `no ${path}` };
  if (read.kind === "unreadable") return { kind: "absent", reason: `${path} is not a checkpoint: ${read.reason}` };
  const cp = read.checkpoint;
  if (cp.sessionRef !== sessionRef) return { kind: "absent", reason: `${path} belongs to session ${cp.sessionRef}` };
  if (cp.chain === undefined) return { kind: "absent", reason: `${path} has no chain field` };
  if (!(await onThisLine(repo, cp.head, runGit))) return { kind: "absent", reason: `${path} was written at ${cp.head.slice(0, 7)}, which HEAD does not contain` };
  return { kind: "found", path, fileName, checkpoint: { ...cp, chain: cp.chain } };
}
