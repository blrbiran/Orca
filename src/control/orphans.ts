// #664: a removed project leaves its groups in the control store. List them even when `group list` cannot.
// #670 Slot A adds SQL-only diagnostics; this module neither changes retention nor authorizes removal.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { projectsFilePath, readProjectsFile } from "../panel/projectsFile.js";
import { controlRepoKey } from "../panel/controlOptions.js";
import { archivedMarkOf } from "./archivedMark.js";
import { flowProjectsOf, groupOwnerKey } from "./orphanOwner.js";
import { inspectControlStore, requireInspectionStateDir } from "./storageInspection.js";
import type { GroupView } from "./types.js";

const REPO_KEY = /^(.*?)-([0-9a-f]{8})$/;
const readableOf = (repoId: string): string | null => REPO_KEY.exec(repoId)?.[1] ?? null;

export interface OrphanGroup {
  groupId: string;
  repoId: string;
  /** The readable half of the repoId, null for an id of another shape. */
  readable: string | null;
  archived: boolean;
  state: string;
}
export interface OrphanReport {
  schema: "orca-orphan-groups-v1";
  orphans: OrphanGroup[];
  byRepoId: Array<{ repoId: string; readable: string | null; groups: number; archived: number }>;
  projectsWithoutGroups: string[];
}
/** `owner-unresolvable` (#670 spec R3.2): a flow/dir/vault body that names no registry key (orphanOwner.ts). */
export type UnplaceableReason = "body-unreadable" | "body-not-an-object" | "no-repo-id" | "archive-mark-invalid" | "owner-unresolvable";
export interface LastActivity { at: number; source: "activity" | "run-ended" | "usage-ledger" | "archived" }
type DetailsState = GroupView["status"] | "malformed";
type ArchiveActor = "recorded" | "invalid" | "absent";
export interface OrphanReportDetails extends Omit<OrphanReport, "schema" | "orphans"> {
  schema: "orca-orphan-groups-details-v1";
  orphans: Array<Omit<OrphanGroup, "state"> & { state: DetailsState; lastActivity: LastActivity | null; archiveActor: ArchiveActor }>;
  /** Typed diagnosis only: never include a raw parse error or group body. */
  unplaceable: Array<{ groupId: string; reason: UnplaceableReason }>;
}

const groupStates = ["clarifying", "draft", "ready", "running", "review", "done", "blocked"] as const satisfies readonly GroupView["status"][];
const detailsStateOf = (value: unknown): DetailsState => groupStates.find(state => state === value) ?? "malformed";

export type OrphanRefusalCode = "control-projects-file-invalid" | "control-state-dir-missing" | "control-store-missing" | "control-store-unreadable";
export class OrphanRefusal extends Error {
  constructor(readonly code: OrphanRefusalCode, message: string) { super(message); }
}

const scopedRefusalMessages: Record<OrphanRefusalCode, string> = {
  "control-projects-file-invalid": "projects registry missing or invalid",
  "control-state-dir-missing": "control state directory unavailable",
  "control-store-missing": "control store unavailable",
  "control-store-unreadable": "control store inspection failed",
};

/** The opt-in commands publish the category, while v1 keeps its original refusal. */
export function scopedOrphanRefusal(error: unknown): OrphanRefusal {
  const code = error instanceof OrphanRefusal ? error.code : "control-store-unreadable";
  return new OrphanRefusal(code, scopedRefusalMessages[code]);
}

/** The group's repository, as `usageLedger.ts` reads it: only to tell "no id at all" from "an id that names no project". */
function repoIdOf(body: Record<string, unknown>): string | null {
  const pick = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);
  return pick((body.plan as { repoId?: unknown } | undefined)?.repoId) ?? pick((body.requirement as { repoId?: unknown } | undefined)?.repoId) ?? pick(body.projectKey);
}

function readInventory<State extends string>(db: DatabaseSync, registeredKeys: string[], stateOf: (value: unknown) => State) {
  const registered = new Set(registeredKeys.map(controlRepoKey));
  const seen = new Set<string>();
  const orphans: Array<OrphanGroup & { state: State }> = [];
  const unplaceable: OrphanReportDetails["unplaceable"] = [];
  const archivedAt = new Map<string, number>();
  const invalidArchive = new Set<string>();
  const counts = new Map<string, OrphanReport["byRepoId"][number]>();
  const note = (groupId: string, reason: UnplaceableReason) => unplaceable.push({ groupId, reason });
  const flowProjectOf = flowProjectsOf(db);
  for (const row of db.prepare("SELECT id, body FROM groups ORDER BY id").iterate()) {
    const groupId = String(row.id);
    let parsed: unknown;
    try { parsed = JSON.parse(String(row.body)); }
    catch { note(groupId, "body-unreadable"); continue; }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      note(groupId, "body-not-an-object"); continue;
    }
    const body = parsed as Record<string, unknown>;
    if (repoIdOf(body) === null && body.multiDir === undefined && body.flow === undefined) { note(groupId, "no-repo-id"); continue; }
    // #670 spec R2.2: the owning registry key, not the plan's repoId (a flow or dir group's plan names a vault).
    const owner = groupOwnerKey(body, flowProjectOf);
    if ("unplaceable" in owner) { note(groupId, owner.unplaceable); continue; }
    const repoId = owner.key;
    seen.add(repoId);
    if (registered.has(repoId)) continue;
    let mark = null;
    try { mark = archivedMarkOf(body); }
    catch { invalidArchive.add(groupId); note(groupId, "archive-mark-invalid"); } // Still an orphan by identity.
    if (mark !== null) archivedAt.set(groupId, mark.at);
    const readable = readableOf(repoId);
    orphans.push({ groupId, repoId, readable, archived: mark !== null, state: stateOf(body.status) });
    const count = counts.get(repoId) ?? { repoId, readable, groups: 0, archived: 0 };
    count.groups++;
    if (mark !== null) count.archived++;
    counts.set(repoId, count);
  }
  const byRepoId = [...counts.keys()].sort().map(id => counts.get(id)!);
  const projectsWithoutGroups = registeredKeys.filter(key => !seen.has(controlRepoKey(key))).sort();
  return { orphans, byRepoId, projectsWithoutGroups, unplaceable, archivedAt, invalidArchive };
}

function withInventory<T>(stateDir: string, projectsFile: string, read: (db: DatabaseSync, keys: string[]) => T, scoped = false): T {
  if (scoped) requireInspectionStateDir(stateDir);
  else if (!existsSync(stateDir)) throw new OrphanRefusal("control-state-dir-missing", `no control state directory at ${stateDir}`);
  if (!existsSync(projectsFile)) throw new OrphanRefusal("control-projects-file-invalid", `no projects file at ${projectsFile}; with no registered projects every group would read as an orphan`);
  const projects = readProjectsFile(projectsFile);
  if (projects.kind !== "valid") throw new OrphanRefusal("control-projects-file-invalid", `${projectsFile}: ${projects.kind === "invalid" ? projects.reason : "not readable"}`);
  const keys = [...projects.config.projects.map(project => project.id), ...(projects.config.multiDirProjects ?? []).map(project => project.id)];
  if (scoped) return inspectControlStore(stateDir, db => read(db, keys));
  const file = join(stateDir, "control.sqlite");
  if (!existsSync(file)) throw new OrphanRefusal("control-store-missing", `no control store at ${file}`);
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  // A refused open is a named legacy refusal; a SQL error after opening is not. Keep those boundaries distinct.
  let db: DatabaseSync;
  try { db = new DatabaseSync(file, { readOnly: true }); }
  catch (error) { throw new OrphanRefusal("control-store-unreadable", `${file}: ${(error as Error).message}`); }
  try {
    db.exec("PRAGMA busy_timeout=5000");
    return read(db, keys);
  } finally { db.close(); }
}

export function readOrphanGroups(stateDir: string, projectsFile: string): OrphanReport {
  return withInventory(stateDir, projectsFile, (db, keys) => {
    const { orphans, byRepoId, projectsWithoutGroups } = readInventory(db, keys, value => String(value ?? "unknown"));
    return { schema: "orca-orphan-groups-v1", orphans, byRepoId, projectsWithoutGroups };
  });
}

/** Doctor needs classifications but not the activity aggregates. */
export function readOrphanSummary(stateDir: string, projectsFile: string): { orphans: OrphanGroup[]; unplaceable: number } {
  return withInventory(stateDir, projectsFile, (db, keys) => {
    const { orphans, unplaceable } = readInventory(db, keys, detailsStateOf);
    return { orphans, unplaceable: unplaceable.length };
  }, true);
}

export function readOrphanDetails(stateDir: string, projectsFile: string): OrphanReportDetails {
  return withInventory<OrphanReportDetails>(stateDir, projectsFile, (db, keys) => {
    const { orphans, byRepoId, projectsWithoutGroups, unplaceable, archivedAt, invalidArchive } = readInventory(db, keys, detailsStateOf);
    const last = new Map<string, LastActivity>();
    const record = (id: string, at: number, source: LastActivity["source"]) => {
      if (at > (last.get(id)?.at ?? -Infinity)) last.set(id, { at, source });
    };
    // Grouped reads in tie-break order; use one JSON parameter instead of one placeholder per group (SQLite variable limit).
    if (orphans.length > 0) {
      const ids = JSON.stringify(orphans.map(group => group.groupId));
      const inScope = "group_id IN (SELECT value FROM json_each(?))";
      const aggregate = (table: string, value: string, source: LastActivity["source"], extra = "") => {
        // A larger SQLite INTEGER can mask a usable timestamp and fail during JS conversion. Filter before MAX.
        const statement = db.prepare(`
          SELECT group_id, max(at) AS at
          FROM (SELECT group_id, ${value} AS at FROM ${table} WHERE ${inScope}${extra})
          WHERE typeof(at) IN ('integer', 'real') AND at BETWEEN -${Number.MAX_SAFE_INTEGER} AND ${Number.MAX_SAFE_INTEGER}
          GROUP BY group_id`);
        for (const row of statement.iterate(ids)) {
          if (typeof row.at === "number") record(String(row.group_id), row.at, source);
        }
      };
      aggregate("activity", "at", "activity");
      aggregate("runs", "CASE WHEN json_valid(body) THEN CASE WHEN json_type(body,'$.endedAt') IN ('integer','real') THEN json_extract(body,'$.endedAt') END END", "run-ended");
      aggregate("usage_ledger", "applied_at", "usage-ledger", " AND applied_at > 0");
      for (const [id, at] of archivedAt) {
        if (Number.isSafeInteger(at)) record(id, at, "archived");
      }
    }
    return { schema: "orca-orphan-groups-details-v1",
      orphans: orphans.map(group => ({
        ...group, lastActivity: last.get(group.groupId) ?? null,
        // A validated mark proves that an actor was recorded, not that displaying its stored text is safe.
        archiveActor: group.archived ? "recorded" : invalidArchive.has(group.groupId) ? "invalid" : "absent",
      })), byRepoId, projectsWithoutGroups, unplaceable };
  }, true);
}

export const orphanProjectsFileFor = (env: NodeJS.ProcessEnv): string => projectsFilePath(env);
