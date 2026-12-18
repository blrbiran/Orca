import { createRequire } from "node:module";
import { lstatSync, readdirSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { applyArtifactReclaim, dryRunArtifactReclaim, scanContentSync, type ArtifactItem, type ArtifactReclaimResult } from "./artifactReclaim.js";
import { gcControl, GcRefusal, type GcItem, type GcResult, type GcSkip } from "./gc.js";
import { runDirectories } from "./diskUsage.js";
import { ORPHAN_RECLAIM_META_PREFIX, readAutoState, registryDigest, writeAutoState } from "./orphanMeta.js";
import { readOrchestrationSettings } from "./orchestration.js";
import { DAY_MS, orphanKeysOf, planOrphanReclaim, type OrphanFkRow, type OrphanPlan, type OrphanPlannedGroup, type OrphanSkip } from "./orphanReclaim.js";
import { exportAndDeleteOrphanRows, ORPHAN_EXPORT_DIR } from "./orphanRows.js";
import type { ControlStore } from "./store.js";
import { controlRepoKey } from "../panel/controlOptions.js";
import { readProjectsFile } from "../panel/projectsFile.js";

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
  includeUncleaned?: boolean;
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
  fkRepaired: Array<{ runId: string; seq: number; tokens: number | null }>;
}

export interface OrphanGcResult {
  dryRun: boolean;
  registry: { mode: "file"; path: string; keys: number };
  /** Dry run: what an apply would delete. Apply: what it deleted. */
  groups: OrphanPlannedGroup[];
  skipped: OrphanSkip[];
  skippedByReason: Array<{ reason: string; count: number }>;
  rows: Record<string, number>;
  retained: Record<string, number>;
  files: { items: GcItem[]; bytes: number };
  artifacts: { items: ArtifactItem[]; bytes: number };
  fkRepair: OrphanFkRow[];
  notRepaired: OrphanFkRow[];
  exportPath: string | null;
  lastPass: OrphanGcLogEntry | null;
  /** N4: hold entries that name no group (accepted, reported). */
  holdMissing: string[];
  /** Slice B: the automatic pass as the dry run reads it (absent on an apply's answer). */
  auto?: { ttlDays: number | "off"; lastPass: { completedAt: number; deleted: number; note: string | null } | null; open: boolean; registryPending: string | null; failure: { at: number; code: string } | null };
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
    const namedBy = new Map<string, Set<string>>();
    const artifacts = dryRunArtifactReclaim({ db: p.db as DatabaseSync, stateDir: p.stateDir, groupIds: selected, olderThanDays: 0, keepLast: 0, now: p.now, namedBy,
      ...(p.pinned === undefined ? {} : { pinned: p.pinned }), ...(p.runTouched === undefined ? {} : { runTouched: p.runTouched }),
      ...(p.options.includeUncleaned === true ? { includeUncleaned: true } : {}) });
    const holdAll = (reason: string, detail?: string) => { for (const id of selected) if (!p.held.has(id)) p.held.set(id, { reason, ...(detail === undefined ? {} : { detail }) }); };
    if (artifacts.scan.incomplete !== null) holdAll("artifact-scan-incomplete", artifacts.scan.incomplete);
    else { holdForKeptArtifacts(p.held, selected, artifacts.skipped, namedBy); heldByArtifactContents(p, plan, artifacts); }
    const files = await gcControl({ stateDir: p.stateDir, apply: false, olderThanDays: 0, keepLast: 0, now: p.now, groupIds: selected, absentRepositories: true, noAgeFloor: true,
      ...(p.options.includeUncleaned === true ? { includeUncleaned: true } : {}), ...(p.repoResolver === undefined ? {} : { repoResolver: p.repoResolver }) });
    for (const skip of files.skipped) holdForFile(p.held, skip, selected);
    if (p.held.size === before || round >= 8) return { plan, artifacts, files };
  }
}

function replan(db: Pick<DatabaseSync, "prepare">, registry: OrphanRegistry, options: OrphanGcOptions, now: number, held: ReadonlyMap<string, { reason: string; detail?: string }>): OrphanPlan {
  return planOrphanReclaim(db, { registry: registry.keys, now, olderThanDays: options.olderThanDays,
    ...(options.includeUncleaned === true ? { includeUncleaned: true } : {}), ...(options.groupId === undefined ? {} : { groupId: options.groupId }), held });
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

function resultOf(dryRun: boolean, registry: OrphanRegistry, full: FullPlan, lastPass: OrphanGcLogEntry | null, applied?: { groups: OrphanPlannedGroup[]; files: GcItem[]; artifacts: ArtifactItem[]; exportPath: string | null; rows: Record<string, number>; fkRepair: OrphanFkRow[]; skipped: OrphanSkip[] }): OrphanGcResult {
  const files = applied?.files ?? full.files?.planned ?? [];
  const artifacts = applied?.artifacts ?? full.artifacts?.planned ?? [];
  const skipped = applied?.skipped ?? full.plan.skipped;
  return {
    dryRun, registry: { mode: registry.mode, path: registry.path, keys: registry.keys.size },
    groups: applied?.groups ?? full.plan.planned, skipped, skippedByReason: summarize(skipped),
    rows: applied?.rows ?? full.plan.rows, retained: full.plan.retained,
    files: { items: files, bytes: files.reduce((sum, item) => sum + item.bytes, 0) },
    artifacts: { items: artifacts, bytes: artifacts.reduce((sum, item) => sum + item.bytes, 0) },
    fkRepair: applied?.fkRepair ?? full.plan.fkRepair, notRepaired: full.plan.notRepaired,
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
    const recorded = recordedRegistry(db);
    if (recorded === null) throw new GcRefusal("registry-source-unknown", "no file-mode panel has recorded its projects file in this store; start the panel in file mode (orca panel) once, then run this again. A store only ever served by `--repo` panels is never reclaimable");
    const registry = registryKeysOf(recorded.path);
    const now = options.now ?? Date.now();
    const settings = orphanSettingsOf(db);
    const held = new Map<string, { reason: string; detail?: string }>();
    seedHolds(held, settings.hold);
    const full = await planFully({ db, stateDir, registry, options, now, held, runTouched: await runTouchedAt(stateDir), ...(repoResolver === undefined ? {} : { repoResolver }) });
    const state = readAutoState(db);
    const auto = { ttlDays: settings.ttlDays, lastPass: state.lastPass === null ? null : { completedAt: state.lastPass.completedAt, deleted: state.lastPass.deleted, note: state.lastPass.note },
      open: state.open !== null, registryPending: state.registry.pending === null ? null : `${state.registry.pendingPasses}/3`, failure: state.failure };
    return { ...resultOf(true, registry, full, readOrphanLog(db).at(-1) ?? null), holdMissing: holdMissingOf(db, settings.hold), auto };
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
 * the same revision (`expect`) and, for #666, only the usage events it listed (`expectFk`). Then, each step re-planning
 * under the gate against a freshly read registry: run trees and workspaces first; exclusive artifacts only for groups whose
 * files all went; then the rows. Callers serialise (WebControlService.serializeGc).
 */
export async function applyOrphanReclaim(deps: OrphanApplyDeps, options: OrphanGcOptions, expect: ReadonlyArray<{ groupId: string; revision: number }>, expectFk?: readonly number[]): Promise<OrphanGcResult> {
  const { store } = deps;
  const now = options.now ?? Date.now();
  const expected = new Map(expect.map((entry) => [entry.groupId, entry.revision]));
  const held = new Map<string, { reason: string; detail?: string }>();
  const settings = orphanSettingsOf(store.db);
  const expectHolds = () => {
    seedHolds(held, orphanSettingsOf(store.db).hold);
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
  expectHolds();
  const runTouched = await runTouchedAt(store.stateDir);
  const planner: Planner = { db: store.db, stateDir: store.stateDir, registry: deps.registry(), options, now, held, pinned: deps.pinned, runTouched,
    ...(deps.repoResolver === undefined ? {} : { repoResolver: deps.repoResolver }) };
  const first = await planFully(planner);
  let selected = new Set(first.plan.planned.map((group) => group.groupId));
  let artifacts: ArtifactItem[] = [];
  const files: GcItem[] = [];
  const stop = () => { if (deps.stopped?.() === true) throw new GcRefusal("orphan-reclaim-stopped", "the panel is stopping; the next pass resumes"); };
  if (selected.size > 0) {
    stop();
    // Files first (review S3): no --force; a dirty worktree holds its group, and its artifacts stay with its rows.
    selected = deps.gate(() => recheck(selected));
    const removed = await gcControl({ stateDir: store.stateDir, apply: true, olderThanDays: 0, keepLast: 0, now, groupIds: selected, absentRepositories: true, noAgeFloor: true,
      ...(options.includeUncleaned === true ? { includeUncleaned: true } : {}), ...(deps.repoResolver === undefined ? {} : { repoResolver: deps.repoResolver }) });
    files.push(...removed.removed);
    for (const skip of removed.skipped) holdForFile(held, skip, selected);
    // Then the exclusive artifacts of the groups whose files all went, re-planned under the gate.
    const touchedNow = await runTouchedAt(store.stateDir);
    for (const [runId, at] of runTouched) if (!touchedNow.has(runId)) touchedNow.set(runId, at);
    selected = deps.gate(() => {
      const ok = recheck(selected);
      if (ok.size === 0) return ok;
      const namedBy = new Map<string, Set<string>>();
      const reclaimed = applyArtifactReclaim(store, { groupIds: ok, olderThanDays: 0, keepLast: 0, now, pinned: deps.pinned, runTouched: touchedNow, namedBy,
        ...(options.includeUncleaned === true ? { includeUncleaned: true } : {}) });
      artifacts = reclaimed.removed;
      if (reclaimed.scan.incomplete !== null) for (const id of ok) if (!held.has(id)) held.set(id, { reason: "artifact-scan-incomplete", detail: reclaimed.scan.incomplete });
      holdForKeptArtifacts(held, ok, reclaimed.skipped, namedBy);
      return new Set([...ok].filter((id) => !held.has(id)));
    });
  }
  stop();
  // Re-plan under the gate (R2.6) and delete what still qualifies, with the export and the record, in one transaction.
  return deps.gate(() => {
    expectHolds();
    const registry = deps.registry();
    // Review N2: a group this plan would add that the earlier steps did not keep is held, and the plan re-made, so what it
    // ties to is held with it (never a closure cut in two).
    let plan = replan(store.db, registry, options, now, held);
    for (let round = 0; round < 8 && plan.planned.some((group) => !selected.has(group.groupId)); round += 1) {
      for (const group of plan.planned) if (!selected.has(group.groupId)) held.set(group.groupId, { reason: "not-in-first-plan" });
      plan = replan(store.db, registry, options, now, held);
    }
    // #666 repair is a person's act only (spec §4.3), and only the rows the person's dry run listed (review N1).
    const listedFk = expectFk === undefined ? null : new Set(expectFk);
    const fkRepair = options.trigger === "auto" ? [] : plan.fkRepair.filter((row) => listedFk === null || listedFk.has(row.rowid));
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
      workspaceBytes, runBytes, artifactBytes: artifacts.reduce((sum, item) => sum + item.bytes, 0),
      fkRepaired: fkRepair.map((row) => ({ runId: row.runId ?? "", seq: row.seq ?? 0, tokens: row.tokens ?? null })) };
    if (groups.length === 0 && fkRepair.length === 0) {
      return { ...resultOf(false, registry, { plan, artifacts: null, files: null }, readOrphanLog(store.db).at(-1) ?? null, { groups: [], files, artifacts, exportPath: null, rows: {}, fkRepair: [], skipped }), holdMissing: holdMissingOf(store.db, settings.hold) };
    }
    const keys = orphanKeysOf(groups);
    const deletion = exportAndDeleteOrphanRows(store, keys, now, (exportPath) => {
      entry.exportPath = exportPath;
      // #666: a usage event whose run is gone, exported then deleted with the rest.
      for (const row of fkRepair) {
        store.db.prepare("INSERT INTO orphan_export.usage_events SELECT * FROM main.usage_events WHERE rowid=?").run(row.rowid);
        store.db.prepare("DELETE FROM usage_events WHERE rowid=?").run(row.rowid);
      }
      writeRecord(store, entry);
      // R3.3: a person's apply accepts the registry it ran against as the automatic pass's baseline.
      if (options.trigger !== "auto") {
        const state = readAutoState(store.db);
        state.registry = { accepted: registryDigest(registry.keys), pending: null, pendingPasses: 0 };
        writeAutoState(store.db, state);
      }
    });
    pruneExports(store.stateDir, now, exportKeepMs(settings.ttlDays));
    return { ...resultOf(false, registry, { plan, artifacts: null, files: null }, entry,
      { groups, files, artifacts, exportPath: deletion.exportPath, rows: deletion.rows, fkRepair, skipped }), holdMissing: holdMissingOf(store.db, settings.hold) };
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
