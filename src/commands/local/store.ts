import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { EntryRejection } from "../../entry/envelope.js";
import { discoverSocketPath } from "../../entry/discovery.js";
import { snapshotName, planRestore, restoreStore, snapshotStore } from "../../control/storeSnapshot.js";
import { ControlError } from "../../control/errors.js";
import { acquireServiceLock } from "../../service/serviceLock.js";
import type { CommandIo, ParsedArgs } from "../types.js";

/**
 * P0.4 of the 2026-12-06 refactor plan: `orca store backup` and `orca store restore`.
 *
 * Backup is a local, read-only operation over the control store (VACUUM INTO), so it works with the panel running and
 * writes nothing to the store. Restore replaces the live store and MUST NOT run while a panel holds it: it refuses
 * unless the snapshot is at least as new as the live store, unless --force is given, and the replaced store is moved
 * aside rather than deleted. Every path comes from --control-state-dir/ORCA_CONTROL_DIR (Rule 17).
 */

function stateDirOf(args: ParsedArgs, io: CommandIo): string {
  try { return dirname(discoverSocketPath({ stateDirFlag: args.global.controlStateDir, env: io.env })); }
  catch (error) { throw new EntryRejection((error as { code?: string }).code ?? "control-state-dir-missing", (error as Error).message); }
}

const bytes = (n: number): string => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1024 / 1024).toFixed(1)} MiB`;

export async function runStoreBackup(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = stateDirOf(args, io);
  const outFlag = args.flags.output;
  const outputDir = typeof outFlag === "string" ? outFlag : stateDir;
  if (!existsSync(outputDir) || !statSync(outputDir).isDirectory()) throw new EntryRejection("store-backup-output-invalid", `${outputDir} is not a directory`);
  const name = typeof args.flags.name === "string" ? args.flags.name : undefined;
  try {
    const result = snapshotStore(stateDir, outputDir, name === undefined ? {} : { name });
    if (args.global.json) {
      io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-backup-v1", ...result } })}\n`);
      return 0;
    }
    io.stdout(`wrote ${result.path} (${bytes(result.manifest.bytes)}, sha256 ${result.manifest.sha256.slice(0, 16)}…, schema ${result.manifest.schemaVersion}, changeSeq ${result.manifest.changeSeq})\n`);
    return 0;
  } catch (error) {
    if (error instanceof ControlError) throw new EntryRejection(error.code, error.message);
    throw error;
  }
}

export async function runStoreRestore(args: ParsedArgs, io: CommandIo): Promise<number> {
  const stateDir = stateDirOf(args, io);
  const snapshotFile = typeof args.flags.from === "string" ? args.flags.from : undefined;
  if (snapshotFile === undefined) throw new EntryRejection("store-restore-snapshot-required", "orca store restore needs --from <snapshot file>");
  // Ownership, not a socket check: a socket can be stale, and a live owner without one is the case that corrupts. The
  // restore takes the same lock the opener takes; a live panel (socket or not) makes that fail with control-writer-active.
  // `--panel-stopped` stays a named affirmation in the CLI, but it no longer substitutes for taking the lock.
  const socket = (() => { try { return discoverSocketPath({ stateDirFlag: args.global.controlStateDir, env: io.env }); } catch { return null; } })();
  const planInput = planRestore(stateDir, snapshotFile);
  if (args.flags["dry-run"] === true) {
    io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-restore-plan-v1", ...planInput, socketPresent: socket !== null && existsSync(socket) } })}\n`);
    return 0;
  }
  let lock;
  try { lock = await acquireServiceLock(stateDir); }
  catch (error) {
    if (error instanceof ControlError && error.code === "control-writer-active" && socket !== null && existsSync(socket)) {
      throw new EntryRejection("store-restore-panel-running", `a panel holds the store (socket ${socket}); stop the panel (orca panel stop), then restore`);
    }
    if (error instanceof ControlError) throw new EntryRejection(error.code, error.message);
    throw error;
  }
  try {
    const plan = planRestore(stateDir, snapshotFile);
    if (args.flags["panel-stopped"] !== true && socket !== null && existsSync(socket)) {
      throw new EntryRejection("store-restore-panel-running", `a panel socket exists at ${socket}; stop the panel (orca panel stop) and pass --panel-stopped`);
    }
    const result = restoreStore(stateDir, snapshotFile, { force: args.flags.force === true, heldUntil: lock.nonce });
    if (args.global.json) {
      io.stdout(`${JSON.stringify({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-store-restore-v1", ...result } })}\n`);
      return 0;
    }
    io.stdout(`restored ${plan.live} from ${snapshotName(snapshotFile)} (previous store kept at ${result.replaced})\n`);
    return 0;
  } catch (error) {
    if (error instanceof ControlError) throw new EntryRejection(error.code, error.message);
    throw error;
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