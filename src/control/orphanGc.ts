import { createRequire } from "node:module";
import { lstatSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { applyArtifactReclaim, dryRunArtifactReclaim, scanContentSync, type ArtifactItem, type ArtifactReclaimResult } from "./artifactReclaim.js";
import { gcControl, GcRefusal, type GcItem, type GcResult, type GcSkip, type GcWorktreeEntry } from "./gc.js";
import { runDirectories } from "./diskUsage.js";
import { ORPHAN_RECLAIM_META_PREFIX, readAutoState } from "./orphanMeta.js";
import { readOrchestrationSettings } from "./orchestration.js";
import { DAY_MS, orphanKeysOf, orphanOutlook, planOrphanReclaim, type OrphanFkRow, type OrphanOutlook, type OrphanPlan, type OrphanPlannedGroup, type OrphanSkip } from "./orphanReclaim.js";
import { exportAndDeleteOrphanRows, ORPHAN_EXPORT_DIR } from "./orphanRows.js";
import type { ControlStore } from "./store.js";
import { controlRepoKey } from "./repoKey.js";
import { readProjectsFile } from "./projectsFile.js";
import { runOfWorkspaceLeaf } from "./workspace.js";

/**
 * #670 orphan GC, Slice A (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §4, R2.1, R2.5-R2.12, R3.1-R3.6):
 * `orca gc --orphans`. The dry run is the CLI's, read-only; the apply is the panel's (the store's only writer), in this
 * order, so a reclaimed group never leaves a file nothing names (I2):
 *
 *   plan (rows + artifacts + files, held to a fixpoint) -> exclusive artifacts -> run trees and workspaces -> re-plan
 *   under the gate -> export + delete the rows in one transaction -> the durable record.
 *
 * A file or artifact that cannot go holds its group: the rows stay and a later apply completes it.
 */
export const ORPHAN_REGISTRY_META_KEY = `${ORPHAN_RECLAIM_META_PREFIX}Registry`;
export const ORPHAN_LOG_META_KEY = `${ORPHAN_RECLAIM_META_PREFIX}Log`;
export const ORPHAN_RECORD_META_PREFIX = `${ORPHAN_RECLAIM_META_PREFIX}ed:`;
export const ORPHAN_LOG_KEPT = 20;
/** R2.10: an export is kept this long after its pass (at least the default TTL). */
export const ORPHAN_EXPORT_KEEP_MS = 30 * DAY_MS;

export interface OrphanGcOptions {
  olderThanDays: number;
  /** Who applies: a person (`orca gc --orphans --apply`, the default) or the automatic pass. */
  trigger?: "explicit" | "auto";
  groupId?: string;
  now?: number;
}

export interface OrphanRegistry { mode: "file"; path: string; keys: ReadonlySet<string> }

/** Spec §5.3: the setting as both paths read it. An unreadable setting refuses (it may hold groups), never "no holds". */
export interface OrphanSettings { ttlDays: number | "off"; hold: ReadonlySet<string> }
export const ORPHAN_DEFAULT_TTL_DAYS = 30;
export function orphanSettingsOf(db: Pick<DatabaseSync, "prepare">): OrphanSettings {
  let settings;
  try { settings = readOrchestrationSettings({ db } as unknown as ControlStore); }
  catch (error) { throw new GcRefusal("orphan-settings-unreadable", `the orchestration settings cannot be read (${(error as Error).message}); a hold may be in them, so nothing is planned`); }
  return { ttlDays: settings.orphanReclaim?.ttlDays ?? ORPHAN_DEFAULT_TTL_DAYS, hold: new Set(settings.orphanReclaim?.hold ?? []) };
}

export interface OrphanGcLogEntry {
  at: number; trigger: "explicit" | "auto"; olderThanDays: number; exportPath: string | null;
  groups: Array<[string, string, number]>; held: Record<string, number>;
  workspaceBytes: number; runBytes: number; artifactBytes: number;
}

export interface OrphanGcResult {
  dryRun: boolean;
  ifPlan?: string;
  registry: { mode: "file"; path: string; keys: number };
  /** Dry run: what an apply would delete. Apply: what it deleted. */
  groups: OrphanPlannedGroup[];
  skipped: OrphanSkip[];
  skippedByReason: Array<{ reason: string; count: number }>;
  rows: Record<string, number>;
  retained: Record<string, number>;
  files: { items: GcItem[]; bytes: number; registrations?: GcWorktreeEntry[] };
  artifacts: { items: ArtifactItem[]; bytes: number };
  /** Spec R4.5: always empty, kept for an older CLI that reads its length; the repair runs at the store's open. */
  fkRepair: [];
  notRepaired: OrphanFkRow[];
  exportPath: string | null;
  lastPass: OrphanGcLogEntry | null;
  /** N4: hold entries that name no group (accepted, reported). */
  holdMissing: string[];
  /** Slice B: the automatic pass as the dry run reads it (absent on an apply's answer). */
  auto?: { ttlDays: number | "off"; lastPass: { completedAt: number; deleted: number; note: string | null } | null; open: boolean; failure: { at: number; code: string } | null;
    /** Every orphan the pass has seen: the day it may go at the earliest, or what holds it. */
    outlook: OrphanOutlook[] };
}

/** The registry the panel booted with (R2.1, R3.1); null when no file-mode panel ever recorded one. */
export function recordedRegistry(db: Pick<DatabaseSync, "prepare">): { mode: "file"; path: string } | null {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(ORPHAN_REGISTRY_META_KEY) as { value: unknown } | undefined;
  if (row === undefined) return null;
  try {
    const value = JSON.parse(String(row.value)) as { mode?: unknown; path?: unknown };
    return value.mode === "file" && typeof value.path === "string" && value.path !== "" ? { mode: "file", path: value.path } : null;
  } catch { return null; }
}

/** R3.1: written at every file-mode panel boot, whatever the settings say. */
export function recordRegistry(store: ControlStore, projectsFile: string): void {
  store.transaction(() => {
    store.db.prepare("INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(ORPHAN_REGISTRY_META_KEY, JSON.stringify({ mode: "file", path: projectsFile }));
  });
}

/** The registered keys of a projects file; refused (never "nothing is registered") when it is missing or invalid. */
export function registryKeysOf(path: string, mounted: readonly string[] = []): OrphanRegistry {
  const read = readProjectsFile(path);
  if (read.kind !== "valid") throw new GcRefusal("orphan-registry-unreadable", `the projects file the panel uses (${path}) is ${read.kind === "missing" ? "missing" : "invalid"}; nothing is planned when the registry cannot be read`);
  const keys = new Set<string>([...read.config.projects.map((entry) => controlRepoKey(entry.id)), ...(read.config.multiDirProjects ?? []).map((entry) => controlRepoKey(entry.id)), ...mounted]);
  return { mode: "file", path, keys };
}

export function readOrphanLog(db: Pick<DatabaseSync, "prepare">): OrphanGcLogEntry[] {
  const row = db.prepare("SELECT value FROM meta WHERE key=?").get(ORPHAN_LOG_META_KEY) as { value: unknown } | undefined;
  if (row === undefined) return [];
  try { const value = JSON.parse(String(row.value)) as unknown; return Array.isArray(value) ? value as OrphanGcLogEntry[] : []; } catch { return []; }
}

function holdMissingOf(db: Pick<DatabaseSync, "prepare">, hold: ReadonlySet<string>): string[] {
  const exists = db.prepare("SELECT 1 FROM groups WHERE id=?");
  return [...hold].filter((id) => exists.get(id) === undefined).sort();
}

/** One planning step's inputs: the store as a reader, the files and the artifacts (dry or applying). */
interface Planner {
  db: Pick<DatabaseSync, "prepare">;
  stateDir: string;
  registry: OrphanRegistry;
  options: OrphanGcOptions;
  now: number;
  /** Groups held before the scan (holds, the apply's `expect`, or a failed file step). */
  held: Map<string, { reason: string; detail?: string }>;
  repoResolver?: (repoId: string) => string | null;
  /** The panel's published-since-start ids (the apply); the dry run has none. */
  pinned?: ReadonlySet<string>;
  /** A run's directory mtime, for a run with no `endedAt` (as the artifact apply reads it). */
  runTouched?: ReadonlyMap<string, number>;
}

interface FullPlan { plan: OrphanPlan; artifacts: ArtifactReclaimResult | null; files: GcResult | null }

export const ORPHAN_PLAN_TOKEN = /^orphan-v1-[0-9a-f]{64}$/;
const changedPlan = () => new GcRefusal("orphan-plan-changed", "the orphan reclaim plan changed; nothing was removed. Run the same preview again and use its new command.");
const uniqueKeys = (values: readonly string[]) => [...new Set(values)].sort();

function databaseIdentity(path: string): string {
  return statStamp(path, false);
}

function statStamp(path: string, mutable: boolean): string {
  try {
    const { dev, ino, birthtimeNs, mtimeNs, ctimeNs, size } = lstatSync(path, { bigint: true });
    return mutable ? `${dev}:${ino}:${birthtimeNs}:${mtimeNs}:${ctimeNs}:${size}` : `${dev}:${ino}:${birthtimeNs}`;
  } catch { throw changedPlan(); }
}

function fileKey(item: GcItem | GcWorktreeEntry): string {
  return "kind" in item
    ? JSON.stringify([item.kind, item.runId, item.path, item.worktree, statStamp(item.path, false)])
    : JSON.stringify(["registration", item.runId, item.repo, item.path, item.orphan, statStamp(item.repo, false)]);
}

function fileSelection(items: readonly GcItem[], registrations: readonly GcWorktreeEntry[]): string[] {
  return uniqueKeys([...items.map(fileKey), ...registrations.map(fileKey)]);
}

function groupSelection(groups: readonly OrphanPlannedGroup[]): string[] {
  return uniqueKeys(groups.map(group => JSON.stringify([group.groupId, group.repoId, group.revision, group.archivedAt,
    ...[group.runs, group.flows, group.handoffs].map(uniqueKeys), ...(group.stopIdentity === undefined ? [] : [group.stopIdentity])])));
}

function artifactSelection(db: Planner["db"], items: readonly ArtifactItem[]): Map<string, string> {
  const rows = db.prepare("SELECT id, hash FROM artifacts WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id")
    .all(JSON.stringify(items.map(item => item.artifactId)));
  if (rows.length !== items.length) throw changedPlan();
  return new Map(rows.map(row => [String(row.id), String(row.hash)]));
}

function planToken(p: Pick<Planner, "stateDir" | "registry" | "options">, database: string, groups: readonly string[], files: readonly string[], artifacts: ReadonlyMap<string, string>): string {
  return `orphan-v1-${createHash("sha256").update(JSON.stringify(["orphan-v1", realpathSync(p.stateDir), database, p.registry.path,
    p.options.olderThanDays, p.options.groupId ?? null, groups, files, [...artifacts]])).digest("hex")}`;
}

/** Spec §3 predicate 5: every held group is held by name before the scan (so what it ties to is held too). */
function seedHolds(held: Map<string, { reason: string; detail?: string }>, hold: ReadonlySet<string>): void {
  for (const id of hold) held.set(id, { reason: "held" });
}

/** gc's own two roots, read without creating them: a run's directory mtime (reclaimArtifacts reads the same). */
export async function runTouchedAt(stateDir: string): Promise<Map<string, number>> {
  const touched = new Map<string, number>();
  for (const root of [`${stateDir}.runs`, `${stateDir}.workspaces`]) for (const dir of await runDirectories(root)) touched.set(dir.name, Math.max(touched.get(dir.name) ?? 0, dir.mtimeMs));
  return touched;
}

/**
 * Review S1: an artifact the plan keeps for a reason of its own (published since the panel started, an unknown run age, an
 * unsafe path, a failed removal...) and that a selected group's rows name would be named by nothing once the rows go, and
 * would never be reclaimed. Such a group is held. An artifact a live group or a global row keeps is shared: no hold.
 */
function holdForKeptArtifacts(held: Map<string, { reason: string; detail?: string }>, selected: ReadonlySet<string>, skipped: ArtifactReclaimResult["skipped"], namedBy: ReadonlyMap<string, ReadonlySet<string>>): void {
  for (const skip of skipped) {
    if (skip.reason === "unreferenced") continue;
    const groups = skip.groupId !== undefined
      ? (selected.has(skip.groupId) ? [skip.groupId] : [])
      : skip.reason.startsWith("held-by:") || skip.reason.startsWith("outbox-") ? [] : [...(namedBy.get(skip.artifactId) ?? [])].filter((id) => selected.has(id));
    for (const groupId of groups) if (!held.has(groupId)) held.set(groupId, { reason: `artifact-kept:${skip.reason}`, detail: skip.artifactId });
  }
}

/** Rows, then artifacts and files for that set; a hold found in either re-plans, to a fixpoint (each pass only shrinks). */
async function planFully(p: Planner): Promise<FullPlan> {
  for (let round = 0; ; round += 1) {
    const plan = replan(p.db, p.registry, p.options, p.now, p.held);
    if (plan.planned.length === 0) return { plan, artifacts: null, files: null };
    const selected = new Set(plan.planned.map((group) => group.groupId));
    const before = p.held.size;
    const artifacts = planArtifacts(p, plan, selected);
    const files = await gcControl({ stateDir: p.stateDir, apply: false, olderThanDays: 0, keepLast: 0, now: p.now, groupIds: selected, noAgeFloor: true,
      ...(p.repoResolver === undefined ? {} : { repoResolver: p.repoResolver }) });
    for (const skip of files.skipped) holdForFile(p.held, skip, selected);
    if (p.held.size === before) return { plan, artifacts, files };
    if (round >= 8) throw new GcRefusal("orphan-plan-unsettled", "orphan reclaim did not settle its holds; no deletion was authorized");
  }
}

function planArtifacts(p: Planner, plan: OrphanPlan, groups: ReadonlySet<string>): ArtifactReclaimResult {
  const namedBy = new Map<string, Set<string>>();
  const artifacts = dryRunArtifactReclaim({ db: p.db as DatabaseSync, stateDir: p.stateDir, groupIds: groups, olderThanDays: 0, keepLast: 0, now: p.now, namedBy,
    ...(p.pinned === undefined ? {} : { pinned: p.pinned }), ...(p.runTouched === undefined ? {} : { runTouched: p.runTouched }) });
  if (artifacts.scan.incomplete !== null) {
    for (const id of groups) if (!p.held.has(id)) p.held.set(id, { reason: "artifact-scan-incomplete", detail: artifacts.scan.incomplete });
  } else {
    holdForKeptArtifacts(p.held, groups, artifacts.skipped, namedBy);
    heldByArtifactContents(p, plan, artifacts);
  }
  return artifacts;
}

/** A newly present run leaf holds its owner, including the step and extra-directory leaves the file pass scans. */
function holdRemainingRunLeaves(stateDir: string, ownerOfRun: ReadonlyMap<string, string>, selected: ReadonlySet<string>, held: Planner["held"]): boolean {
  let found = false;
  for (const kind of ["runs", "workspaces"] as const) {
    const root = `${stateDir}.${kind}`;
    let leaves: string[];
    try { leaves = readdirSync(root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    for (const leaf of leaves) {
      const runId = kind === "runs" ? leaf : runOfWorkspaceLeaf(leaf);
      const groupId = runId === null ? undefined : ownerOfRun.get(runId);
      if (groupId === undefined || !selected.has(groupId)) continue;
      found = true;
      if (!held.has(groupId)) held.set(groupId, { reason: "file-changed-since-plan", detail: join(root, leaf) });
    }
  }
  return found;
}

function replan(db: Pick<DatabaseSync, "prepare">, registry: OrphanRegistry, options: OrphanGcOptions, now: number, held: ReadonlyMap<string, { reason: string; detail?: string }>): OrphanPlan {
  return planOrphanReclaim(db, { registry: registry.keys, now, olderThanDays: options.olderThanDays,
    ...(options.groupId === undefined ? {} : { groupId: options.groupId }), held });
}

function holdForFile(held: Map<string, { reason: string; detail?: string }>, skip: GcSkip, selected: ReadonlySet<string>): void {
  if (skip.groupId === undefined || !selected.has(skip.groupId) || held.has(skip.groupId)) return;
  held.set(skip.groupId, { reason: `file-held:${skip.reason}`, detail: skip.path ?? skip.runId });
}

/**
 * Spec §2.3: an artifact that stays (held by something live) and whose contents name a selected group's key holds that
 * group. An artifact nothing names (`unreferenced`) is not a reader and does not hold.
 */
function heldByArtifactContents(p: Planner, plan: OrphanPlan, artifacts: ArtifactReclaimResult): void {
  const index = new Map<string, string>();
  for (const group of plan.planned) for (const key of [group.groupId, ...group.runs, ...group.flows, ...group.handoffs]) index.set(key, group.groupId);
  for (const row of p.db.prepare("SELECT hash, group_id FROM execution_snapshots WHERE group_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(plan.planned.map((g) => g.groupId))) as Array<{ hash: unknown; group_id: unknown }>) index.set(String(row.hash), String(row.group_id));
  for (const skip of artifacts.skipped) {
    if (skip.reason === "unreferenced") continue;
    const content = scanContentSync(p.stateDir, skip.artifactId, index);
    if ("missing" in content) continue;
    if ("unreadable" in content) {
      for (const group of plan.planned) if (!p.held.has(group.groupId)) p.held.set(group.groupId, { reason: "artifact-scan-incomplete", detail: skip.artifactId });
      return;
    }
    for (const key of content.keys) {
      const groupId = index.get(key)!;
      if (!p.held.has(groupId)) p.held.set(groupId, { reason: index.get(key) !== undefined && key.length === 64 ? "shared-snapshot" : "named-by-artifact", detail: skip.artifactId });
    }
  }
}

function summarize(skipped: readonly OrphanSkip[]): Array<{ reason: string; count: number }> {
  const counts = new Map<string, number>();
  for (const skip of skipped) counts.set(skip.reason, (counts.get(skip.reason) ?? 0) + 1);
  return [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

function resultOf(dryRun: boolean, registry: OrphanRegistry, full: FullPlan, lastPass: OrphanGcLogEntry | null, applied?: { groups: OrphanPlannedGroup[]; files: GcItem[]; registrations: GcWorktreeEntry[]; artifacts: ArtifactItem[]; exportPath: string | null; rows: Record<string, number>; skipped: OrphanSkip[] }): OrphanGcResult {
  const files = applied?.files ?? full.files?.planned ?? [];
  const registrations = applied?.registrations ?? full.files?.unregisterPlanned ?? [];
  const artifacts = applied?.artifacts ?? full.artifacts?.planned ?? [];
  const skipped = applied?.skipped ?? full.plan.skipped;
  return {
    dryRun, registry: { mode: registry.mode, path: registry.path, keys: registry.keys.size },
    groups: (applied?.groups ?? full.plan.planned).map(({ stopIdentity: _stopIdentity, ...group }) => group), skipped, skippedByReason: summarize(skipped),
    rows: applied?.rows ?? full.plan.rows, retained: full.plan.retained,
    files: { items: files, bytes: files.reduce((sum, item) => sum + item.bytes, 0), ...(registrations.length === 0 ? {} : { registrations }) },
    artifacts: { items: artifacts, bytes: artifacts.reduce((sum, item) => sum + item.bytes, 0) },
    fkRepair: [], notRepaired: full.plan.notRepaired,
    exportPath: applied?.exportPath ?? null, lastPass, holdMissing: [],
  };
}

/** `orca gc --orphans` without `--apply`: the store read-only, the registry the panel recorded (R3.1). */
export async function dryRunOrphansAt(stateDirPath: string, options: OrphanGcOptions, repoResolver?: (repoId: string) => string | null): Promise<OrphanGcResult> {
  let stateDir: string;
  try { stateDir = realpathSync(stateDirPath); }
  catch (error) { throw new GcRefusal("control-state-dir-missing", `${stateDirPath}: ${(error as Error).message}`); }
  const dbPath = join(stateDir, "control.sqlite");
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  let db: DatabaseSync;
  try { db = new DatabaseSync(dbPath, { readOnly: true }); }
  catch (error) { throw new GcRefusal("control-store-unreadable", `${dbPath}: ${(error as Error).message}`); }
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const database = databaseIdentity(dbPath);
    const recorded = recordedRegistry(db);
    if (recorded === null) throw new GcRefusal("registry-source-unknown", "no file-mode panel has recorded its projects file in this store; start the panel in file mode (orca panel) once, then run this again. A store only ever served by `--repo` panels is never reclaimable");
    const registry = registryKeysOf(recorded.path);
    const now = options.now ?? Date.now();
    const settings = orphanSettingsOf(db);
    const held = new Map<string, { reason: string; detail?: string }>();
    seedHolds(held, settings.hold);
    const planner = { db, stateDir, registry, options, now, held, runTouched: await runTouchedAt(stateDir), ...(repoResolver === undefined ? {} : { repoResolver }) };
    const full = await planFully(planner);
    if (databaseIdentity(dbPath) !== database) throw changedPlan();
    const ifPlan = planToken(planner, database, groupSelection(full.plan.planned), fileSelection(full.files?.planned ?? [], full.files?.unregisterPlanned ?? []),
      artifactSelection(db, full.artifacts?.planned ?? []));
    const state = readAutoState(db);
    const auto = { ttlDays: settings.ttlDays, lastPass: state.lastPass === null ? null : { completedAt: state.lastPass.completedAt, deleted: state.lastPass.deleted, note: state.lastPass.note },
      open: state.open !== null, failure: state.failure, outlook: orphanOutlook(db, state.seen, settings.ttlDays, registry.keys, settings.hold) };
    return { ...resultOf(true, registry, full, readOrphanLog(db).at(-1) ?? null), ifPlan, holdMissing: holdMissingOf(db, settings.hold), auto };
  } finally { db.close(); }
}

export interface OrphanApplyDeps {
  store: ControlStore;
  /** Review S2: read at every step, so a project re-registered meanwhile keeps its groups. */
  registry: () => OrphanRegistry;
  /** The admission gate's synchronous section (the panel's `mutate`). */
  gate: <T>(fn: () => T) => T;
  pinned: ReadonlySet<string>;
  repoResolver?: (repoId: string) => string | null;
  /** Spec R3.5: the automatic pass's stop; checked before the file step and before the rows (I2 covers the rest). */
  stopped?: () => boolean;
}

/**
 * The panel's apply (spec §4.2, review S2/S3): plan as the dry run does, keeping only groups the person's dry run listed at
 * the same revision (`expect`). Then, each step re-planning
 * under the gate against a freshly read registry: run trees and workspaces first; exclusive artifacts only for groups whose
 * files all went; then the rows. Callers serialise (WebControlService.serializeGc).
 */
export async function applyOrphanReclaim(deps: OrphanApplyDeps, options: OrphanGcOptions, approval: string | ReadonlyArray<{ groupId: string; revision: number }>): Promise<OrphanGcResult> {
  const { store } = deps;
  const now = options.now ?? Date.now();
  const token = typeof approval === "string" ? approval : null;
  let expected = typeof approval === "string" ? null : new Map(approval.map((entry) => [entry.groupId, entry.revision]));
  const dbPath = join(store.stateDir, "control.sqlite");
  const database = databaseIdentity(dbPath);
  const held = new Map<string, { reason: string; detail?: string }>();
  const settings = orphanSettingsOf(store.db);
  const expectHolds = () => {
    seedHolds(held, orphanSettingsOf(store.db).hold);
    if (expected === null) return;
    for (const row of store.db.prepare("SELECT id, revision FROM groups").all() as Array<{ id: unknown; revision: unknown }>) {
      const id = String(row.id), seen = expected.get(id);
      if (seen === undefined) { if (!held.has(id)) held.set(id, { reason: "not-in-dry-run" }); }
      else if (seen !== Number(row.revision)) held.set(id, { reason: "changed-since-plan" });
    }
  };
  /** Under the gate: the store as it is, the registry as it is now, intersected with what the earlier steps kept. */
  const recheck = (kept: ReadonlySet<string>): Set<string> => {
    expectHolds();
    return new Set(replan(store.db, deps.registry(), options, now, held).planned.map((group) => group.groupId).filter((id) => kept.has(id)));
  };
  const initialRegistry = deps.registry();
  const localChanges = store.db.prepare("SELECT total_changes() AS value");
  const foreignChanges = store.db.prepare("PRAGMA data_version");
  const stamp = () => JSON.stringify([databaseIdentity(dbPath), localChanges.get()?.value, foreignChanges.get()?.data_version,
    statStamp(realpathSync(initialRegistry.path), true), deps.pinned.size]);
  let plannedAt = stamp();
  const unchanged = (): boolean => {
    try { store.assertOwner(); return stamp() === plannedAt; } catch { return false; }
  };
  expectHolds();
  const runTouched = await runTouchedAt(store.stateDir);
  const planner: Planner = { db: store.db, stateDir: store.stateDir, registry: initialRegistry, options, now, held, pinned: deps.pinned, runTouched,
    ...(deps.repoResolver === undefined ? {} : { repoResolver: deps.repoResolver }) };
  const first = await planFully(planner);
  const firstGroups = token === null ? [] : groupSelection(first.plan.planned);
  const firstFiles = fileSelection(first.files?.planned ?? [], first.files?.unregisterPlanned ?? []);
  const firstArtifacts = token === null ? new Map<string, string>() : artifactSelection(store.db, first.artifacts?.planned ?? []);
  const allowedFiles = new Set(firstFiles);
  const stoppedByChange = new Set<string>();
  let fileBatchChanged = false;
  const stop = () => { if (deps.stopped?.() === true) throw new GcRefusal("orphan-reclaim-stopped", "the panel is stopping; the next pass resumes"); };
  const authorizeFiles = (items: readonly GcItem[], registrations: readonly GcWorktreeEntry[]) => deps.gate(() => {
    stop();
    if (!unchanged()) fileBatchChanged = true;
    else {
      const registry = deps.registry();
      const current = replan(store.db, registry, options, now, held);
      const prepared = fileSelection(items, registrations);
      fileBatchChanged = token === null
        ? current.planned.length !== selected.size || current.planned.some(group => !selected.has(group.groupId))
          || prepared.length !== allowedFiles.size || prepared.some(key => !allowedFiles.has(key))
        : planToken({ ...planner, registry }, database, groupSelection(current.planned), prepared, firstArtifacts) !== token;
    }
    if (fileBatchChanged && token !== null) throw changedPlan();
  });
  if (token !== null) {
    if (!unchanged() || planToken(planner, database, firstGroups, firstFiles, firstArtifacts) !== token) throw changedPlan();
    expected = new Map(first.plan.planned.map(group => [group.groupId, group.revision]));
  }
  let selected = new Set(first.plan.planned.map((group) => group.groupId));
  const ownerOfRun = new Map(first.plan.planned.flatMap(group => group.runs.map(id => [id, group.groupId] as const)));
  const closeArtifactReferences = (kept: Set<string>, touched: ReadonlyMap<string, number>): Set<string> => {
    for (let round = 0; kept.size > 0; round++) {
      const plan = replan(store.db, deps.registry(), options, now, held);
      plan.planned = plan.planned.filter(group => kept.has(group.groupId));
      const groups = new Set(plan.planned.map(group => group.groupId)), before = held.size;
      if (groups.size === 0) return groups;
      planArtifacts({ ...planner, runTouched: touched }, plan, groups);
      if (held.size === before) return groups;
      if (round >= 8) throw new GcRefusal("orphan-plan-unsettled", "orphan reclaim did not settle its artifact holds");
      kept = groups;
    }
    return kept;
  };
  let artifacts: ArtifactItem[] = [];
  const files: GcItem[] = [];
  const registrations: GcWorktreeEntry[] = [];
  if (selected.size > 0) {
    stop();
    // Files first (review S3): no --force; a dirty worktree holds its group, and its artifacts stay with its rows.
    selected = deps.gate(() => recheck(selected));
    const mayRemove = (item: GcItem | GcWorktreeEntry, afterRemoval?: true): boolean => {
      const owner = ownerOfRun.get(item.runId);
      if (owner === undefined || !selected.has(owner) || fileBatchChanged || stoppedByChange.has(owner)) return false;
      try {
        if (deps.gate(() => deps.stopped?.() !== true && unchanged() && (afterRemoval || allowedFiles.has(fileKey(item))))) return true;
      } catch { /* a draining service cannot authorize more file effects */ }
      stoppedByChange.add(owner);
      return false;
    };
    const removed = await gcControl({ stateDir: store.stateDir, apply: true, olderThanDays: 0, keepLast: 0, now, groupIds: selected, noAgeFloor: true,
      authorize: authorizeFiles, mayRemove,
      ...(deps.repoResolver === undefined ? {} : { repoResolver: deps.repoResolver }) });
    files.push(...removed.removed);
    registrations.push(...removed.unregistered);
    for (const skip of removed.skipped) holdForFile(held, skip, selected);
    // Then the exclusive artifacts of the groups whose files all went, re-planned under the gate.
    const touchedNow = await runTouchedAt(store.stateDir);
    for (const [runId, at] of runTouched) if (!touchedNow.has(runId)) touchedNow.set(runId, at);
    selected = deps.gate(() => {
      stop();
      // A skipped file can make its owner's artifact a new retained reader of another planned group.
      // Never proceed with the earlier content closure after this kind of partial file stage.
      const partialFiles = token !== null && (removed.skipped.length > 0 || stoppedByChange.size > 0);
      if (!unchanged() || fileBatchChanged || partialFiles) {
        for (const id of selected) if (!held.has(id)) held.set(id, { reason: partialFiles ? "file-stage-partial" : "changed-since-plan" });
        return new Set<string>();
      }
      const filesRemain = holdRemainingRunLeaves(store.stateDir, ownerOfRun, selected, held);
      let ok = recheck(selected);
      if (token !== null && (filesRemain || ok.size !== selected.size)) {
        for (const id of selected) if (!held.has(id)) held.set(id, { reason: "file-stage-partial" });
        return new Set<string>();
      }
      if (ok.size !== selected.size) ok = closeArtifactReferences(ok, touchedNow);
      if (ok.size === 0) return ok;
      const namedBy = new Map<string, Set<string>>();
      let effectsChanged = false;
      const reclaimed = applyArtifactReclaim(store, { groupIds: ok, olderThanDays: 0, keepLast: 0, now, pinned: deps.pinned, runTouched: touchedNow, namedBy }, token === null ? undefined : hashes => {
        effectsChanged = [...hashes].some(([id, hash]) => firstArtifacts.get(id) !== hash);
        return !effectsChanged;
      });
      artifacts = reclaimed.removed;
      if (effectsChanged) for (const id of ok) held.set(id, { reason: "artifact-changed-since-plan" });
      if (reclaimed.scan.incomplete !== null) for (const id of ok) if (!held.has(id)) held.set(id, { reason: "artifact-scan-incomplete", detail: reclaimed.scan.incomplete });
      holdForKeptArtifacts(held, ok, reclaimed.skipped, namedBy);
      if (artifacts.length > 0) {
        try { plannedAt = stamp(); } catch { plannedAt = ""; } // The next step reports partial effects.
      }
      const survivors = new Set([...ok].filter((id) => !held.has(id)));
      if (token !== null && survivors.size !== ok.size) {
        for (const id of survivors) held.set(id, { reason: "artifact-stage-partial" });
        return new Set<string>();
      }
      return survivors;
    });
  }
  stop();
  // Re-plan under the gate (R2.6) and delete what still qualifies, with the export and the record, in one transaction.
  return deps.gate(() => {
    stop();
    if (!unchanged()) {
      const skipped = [...first.plan.skipped, ...first.plan.planned.map(group => ({ groupId: group.groupId, repoId: group.repoId, reason: "changed-since-plan" }))];
      return { ...resultOf(false, initialRegistry, first, readOrphanLog(store.db).at(-1) ?? null,
        { groups: [], files, registrations, artifacts, exportPath: null, rows: {}, skipped }), holdMissing: [] };
    }
    if (selected.size > 0 && holdRemainingRunLeaves(store.stateDir, ownerOfRun, selected, held)) {
      selected = token === null ? closeArtifactReferences(selected, runTouched) : new Set<string>();
    }
    expectHolds();
    const registry = deps.registry();
    // Review N2: a group this plan would add that the earlier steps did not keep is held, and the plan re-made, so what it
    // ties to is held with it (never a closure cut in two).
    let plan = replan(store.db, registry, options, now, held);
    for (let round = 0; round < 8 && plan.planned.some((group) => !selected.has(group.groupId)); round += 1) {
      for (const group of plan.planned) if (!selected.has(group.groupId)) held.set(group.groupId, { reason: "not-in-first-plan" });
      plan = replan(store.db, registry, options, now, held);
    }
    // A group whose files are not all gone stays (I2): only groups every earlier step kept are deleted.
    const groups = plan.planned.filter((group) => selected.has(group.groupId));
    const late: OrphanSkip[] = [];
    const heldSkips = first.plan.planned.filter((group) => !selected.has(group.groupId) && held.has(group.groupId) && !plan.skipped.some((s) => s.groupId === group.groupId))
      .map((group): OrphanSkip => ({ groupId: group.groupId, repoId: group.repoId, ...held.get(group.groupId)! }));
    const skipped = [...plan.skipped, ...late, ...heldSkips].sort((a, b) => a.groupId.localeCompare(b.groupId));
    const runBytes = files.filter((item) => item.kind === "runs").reduce((sum, item) => sum + item.bytes, 0);
    const workspaceBytes = files.filter((item) => item.kind === "workspaces").reduce((sum, item) => sum + item.bytes, 0);
    const entry: OrphanGcLogEntry = { at: now, trigger: options.trigger ?? "explicit", olderThanDays: options.olderThanDays, exportPath: null,
      groups: groups.map((group) => [group.groupId, group.repoId, group.archivedAt]), held: Object.fromEntries(summarize(skipped).map((s) => [s.reason, s.count])),
      workspaceBytes, runBytes, artifactBytes: artifacts.reduce((sum, item) => sum + item.bytes, 0) };
    if (groups.length === 0) {
      return { ...resultOf(false, registry, { plan, artifacts: null, files: null }, readOrphanLog(store.db).at(-1) ?? null, { groups: [], files, registrations, artifacts, exportPath: null, rows: {}, skipped }), holdMissing: holdMissingOf(store.db, settings.hold) };
    }
    const keys = orphanKeysOf(groups);
    const deletion = exportAndDeleteOrphanRows(store, keys, now, (exportPath) => {
      entry.exportPath = exportPath;
      writeRecord(store, entry);
    });
    if (token === null) pruneExports(store.stateDir, now, exportKeepMs(settings.ttlDays));
    return { ...resultOf(false, registry, { plan, artifacts: null, files: null }, entry,
      { groups, files, registrations, artifacts, exportPath: deletion.exportPath, rows: deletion.rows, skipped }), holdMissing: holdMissingOf(store.db, settings.hold) };
  });
}

/** R2.12: the uncapped compact record (one row per pass) and the capped detail log. */
function writeRecord(store: ControlStore, entry: OrphanGcLogEntry): void {
  const upsert = store.db.prepare("INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  if (entry.groups.length > 0) {
    let key = `${ORPHAN_RECORD_META_PREFIX}${entry.at}`;
    for (let n = 1; store.db.prepare("SELECT 1 FROM meta WHERE key=?").get(key) !== undefined; n++) key = `${ORPHAN_RECORD_META_PREFIX}${entry.at}-${n}`;
    upsert.run(key, JSON.stringify(entry.groups.map(([groupId, repoId, archivedAt]) => [groupId, repoId, archivedAt, entry.at])));
  }
  // Each log entry is bounded: the group list is the compact record's; the log keeps the first 50 ids.
  const bounded = { ...entry, groups: entry.groups.slice(0, 50) };
  upsert.run(ORPHAN_LOG_META_KEY, JSON.stringify([...readOrphanLog(store.db), bounded].slice(-ORPHAN_LOG_KEPT)));
}

/**
 * R2.10 / R3.6: exports older than the keep window are removed; only names this module writes are candidates. The window
 * is max(ttl, 30 days) -- an export must outlive the reclaim it records (owned-storage spec 2026-12-18 R2.5); ttl "off"
 * keeps 30 days. Called on every orphan pass, applying or not, so exports age out with the reclaim switched off too.
 */
export function exportKeepMs(ttlDays: number | "off"): number {
  return Math.max(ttlDays === "off" ? 0 : ttlDays * DAY_MS, ORPHAN_EXPORT_KEEP_MS);
}
export function pruneExports(stateDir: string, now: number, keepMs: number = ORPHAN_EXPORT_KEEP_MS): string[] {
  const dir = join(stateDir, ORPHAN_EXPORT_DIR);
  const removed: string[] = [];
  let names: string[];
  try { names = readdirSync(dir); } catch { return removed; }
  for (const name of names) {
    const match = /^(\d{13,})(?:-\d+)?\.sqlite$/.exec(name);
    if (match === null || now - Number(match[1]) < keepMs) continue;
    const path = join(dir, name);
    try { if (lstatSync(path).isFile()) { unlinkSync(path); removed.push(path); } } catch { /* stays; the next apply retries */ }
  }
  return removed;
}
