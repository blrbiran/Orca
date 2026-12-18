import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { EntryRejection } from "../../entry/envelope.js";
import { discoverSocketPath } from "../../entry/discovery.js";
import { resolveStateDirOrRefuse } from "../../entry/stateDir.js";
import { snapshotName, planRestore, prepareStoreRestore, snapshotStore } from "../../control/storeSnapshot.js";
import { canonicalFormProblem, isPrunedBody } from "../../control/snapshot.js";
import { ControlError } from "../../control/errors.js";
import { pruneOwnSnapshots, SNAPSHOTS_KEPT } from "../../control/ownedStorage.js";
import { acquireServiceLock } from "../../service/serviceLock.js";
import type { CommandIo, ParsedArgs } from "../types.js";

/**
 * P0.4 of the 2026-12-06 refactor plan: `orca store backup` and `orca store restore`.
 *
 * Backup copies a consistent store image with VACUUM INTO. Restore takes the same ownership lock as the panel. It
 * requires evidence that the live image holds no additional work, or explicit --force, and keeps the previous image.
 *
 * The state directory is resolved by `entry/stateDir.ts`: `--control-state-dir` first, then the service panel's
 * `panel.json`, the projects file, `<ORCA_CONTROL_DIR>/panel`, and finally the single socket under the root. It is not
 * `ORCA_CONTROL_DIR` itself — that is the control *root*, one level above.
 */

const stateDirOf = (args: ParsedArgs, io: CommandIo): string =>
  resolveStateDirOrRefuse({ stateDirFlag: args.global.controlStateDir, env: io.env });

const bytes = (n: number): string => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;

export async function runStoreBackup(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = stateDirOf(args, io);
  const outFlag = args.flags.output;
  const outputDir = typeof outFlag === "string" ? outFlag : stateDir;
  if (!existsSync(outputDir) || !statSync(outputDir).isDirectory()) throw new EntryRejection("store-backup-output-invalid", `${outputDir} is not a directory`);
  const name = typeof args.flags.name === "string" ? args.flags.name : undefined;
  const result = snapshotStore(stateDir, outputDir, name === undefined ? {} : { name });
  // Owned-storage spec 2026-12-18 (#725): an auto-named backup in the state directory keeps the newest SNAPSHOTS_KEPT
  // auto-named pairs there; a named one, or one written elsewhere, is the person's copy and prunes nothing.
  const pruned = name === undefined && resolve(outputDir) === resolve(stateDir) ? pruneOwnSnapshots(stateDir) : { removed: [], failed: [] };
  if (args.global.json) {
    io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-backup-v1", ...result, pruned } })}\n`);
    return 0;
  }
  io.stdout(`wrote ${result.path} (${bytes(result.manifest.bytes)}, sha256 ${result.manifest.sha256.slice(0, 16)}…, schema ${result.manifest.schemaVersion}, changeSeq ${result.manifest.changeSeq})\n`);
  const removedSnapshots = pruned.removed.filter((path) => path.endsWith(".snapshot")).length;
  if (removedSnapshots > 0) io.stdout(`removed ${removedSnapshots} older automatic snapshot${removedSnapshots === 1 ? "" : "s"} (keeps the newest ${SNAPSHOTS_KEPT}; name a backup with --name to keep it)\n`);
  for (const failure of pruned.failed) io.stdout(`could not remove ${failure.path}: ${failure.error}\n`);
  return 0;
}

export async function runStoreRestore(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = stateDirOf(args, io);
  const snapshotFile = typeof args.flags.from === "string" ? args.flags.from : undefined;
  if (snapshotFile === undefined) throw new EntryRejection("store-restore-snapshot-required", "orca store restore needs --from <snapshot file>");
  // Ownership, not a socket check: a socket can be stale, and a live owner without one is the case that corrupts. The
  // restore takes the same lock the opener takes; a live panel (socket or not) makes that fail with control-writer-active.
  // `--panel-stopped` stays a named affirmation in the CLI, but it no longer substitutes for taking the lock.
  //
  // `recovery: true` admits the one owner this command exists for: one proven dead (ESRCH) by the lock's own probe. A
  // live owner still refuses — `definitelyDead` is the gate, and it is not relaxed by asking for recovery. Without it,
  // a panel that crashed without releasing the lock made restore permanently impossible until a person deleted the lock
  // by hand, which is the situation a disaster-recovery command must not have.
  const socket = (() => { try { return discoverSocketPath({ stateDirFlag: args.global.controlStateDir, env: io.env }); } catch { return null; } })();
  if (args.flags["dry-run"] === true) {
    // A dry-run is the one placement of planRestore: an observation, not permission.
    const plan = planRestore(stateDir, snapshotFile);
    io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-restore-plan-v1", ...plan, socketPresent: socket !== null && existsSync(socket) } })}\n`);
    return 0;
  }
  let restore: ReturnType<typeof prepareStoreRestore>;
  let lock;
  try {
    // Reject invalid input before recovery can retire a dead owner's lock.
    restore = prepareStoreRestore(stateDir, snapshotFile);
    lock = await acquireServiceLock(stateDir, { recovery: true });
  }
  catch (error) {
    if (error instanceof ControlError && error.code === "control-writer-active" && socket !== null && existsSync(socket)) {
      throw new EntryRejection("store-restore-panel-running", `a panel holds the store (socket ${socket}); stop the panel (orca panel stop), then restore`);
    }
    throw error;
  }
  try {
    if (args.flags["panel-stopped"] !== true && socket !== null && existsSync(socket)) {
      throw new EntryRejection("store-restore-panel-running", `a panel socket exists at ${socket}; stop the panel (orca panel stop) and pass --panel-stopped`);
    }
    const result = restore({ force: args.flags.force === true, heldUntil: lock.nonce });
    if (args.global.json) {
      io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-restore-v1", ...result } })}\n`);
      return 0;
    }
    io.stdout(`restored ${result.restoredTo} from ${snapshotName(snapshotFile)} (previous store kept at ${result.replaced})\n`);
    return 0;
  } finally { lock.release(); }
}

/** The snapshots already under the state dir, newest first, for `orca store list`. */
export async function runStoreList(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = stateDirOf(args, io);
  const rows: Array<{ file: string; bytes: number; takenAt: string | null }> = [];
  for (const name of readdirSync(stateDir)) {
    if (!name.endsWith(".snapshot")) continue;
    const file = join(stateDir, name);
    const manifestFile = join(stateDir, `${name.slice(0, -".snapshot".length)}.manifest.json`);
    let takenAt: string | null = null;
    try { takenAt = (JSON.parse(readFileSync(manifestFile, "utf8")) as { takenAt?: string }).takenAt ?? null; } catch { takenAt = null; }
    rows.push({ file, bytes: statSync(file).size, takenAt });
  }
  rows.sort((a, b) => (b.takenAt ?? "").localeCompare(a.takenAt ?? ""));
  if (args.global.json) { io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-list-v1", snapshots: rows } })}\n`); return 0; }
  if (rows.length === 0) { io.stdout(`no snapshots under ${stateDir}; run: orca store backup\n`); return 0; }
  for (const row of rows) io.stdout(`${snapshotName(row.file)}  ${bytes(row.bytes)}  ${row.takenAt ?? "no manifest"}\n`);
  return 0;
}

/**
 * `orca store scrub`: the canonical-form proof that the read path no longer repeats on every request.
 *
 * A read verifies that a record's bytes hash to the id it was looked up by. It does not re-encode the JSON, because the
 * only writer (`writeCanonicalRecord`) already proves that before inserting, and re-proving it per request cost 4.43 ms
 * of a 29 ms group read (104 records / 244 KB, measured). This command is where that proof still runs: every record,
 * once, reported by id and never repaired. A row that fails here was written by a path that bypassed the writer.
 */
export async function runStoreScrub(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = stateDirOf(args, io);
  const file = join(stateDir, "control.sqlite");
  if (!existsSync(file)) throw new EntryRejection("store-scrub-no-store", `no control store at ${file}`);
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const problems: Array<{ hash: string; problem: string }> = [];
  let checked = 0;
  try {
    for (const row of db.prepare("SELECT hash, body FROM execution_snapshots ORDER BY hash").all() as Array<{ hash: unknown; body: unknown }>) {
      const hash = String(row.hash), body = String(row.body);
      checked += 1;
      // The pruned marker is a legal row whose body names the record it stands for; it is not canonical content.
      if (isPrunedBody(body, hash)) continue;
      if (createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex") !== hash) { problems.push({ hash, problem: "bytes do not hash to the id" }); continue; }
      const form = canonicalFormProblem(body);
      if (form !== null) problems.push({ hash, problem: form });
    }
  } finally { db.close(); }
  if (args.global.json) {
    io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: problems.length === 0 ? 200 : 500, body: { schema: "orca-store-scrub-v1", checked, problems } })}\n`);
    return problems.length === 0 ? 0 : 1;
  }
  if (problems.length === 0) { io.stdout(`${checked} record${checked === 1 ? "" : "s"} verified: each hashes to its id and is canonical\n`); return 0; }
  io.stdout(`${checked} record${checked === 1 ? "" : "s"} checked, ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n`);
  for (const problem of problems) io.stdout(`  ${problem.hash}: ${problem.problem}\n`);
  return 1;
}