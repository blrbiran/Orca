// #664: after a restart wiped /private/tmp, the control store still held groups whose project had been removed from
// projects.json -- 17 archived groups under 3 repoIds nothing registered. `orca group list` cannot show them (they have
// no project) and `orca gc` does not touch groups, so there was no way to even see them. This command lists them,
// read-only; removing one stays a person's decision (it is the project registration that went away, not the history).
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { projectsFilePath, readProjectsFile } from "../panel/projectsFile.js";
import { controlRepoKey } from "../panel/controlOptions.js";
import { terminalKindOf } from "./archivedMark.js";

/** `controlRepoKey`'s shape: a readable part, a dash, then the first 8 hex of sha256(projectKey). */
const REPO_KEY = /^(.*?)-([0-9a-f]{8})$/;

export interface OrphanGroup {
  groupId: string;
  repoId: string;
  /** The readable half of the repoId (what the project key was sanitised to), null for an id of another shape. */
  readable: string | null;
  archived: boolean;
  state: string;
}
export interface OrphanReport {
  schema: "orca-orphan-groups-v1";
  orphans: OrphanGroup[];
  byRepoId: Array<{ repoId: string; readable: string | null; groups: number; archived: number }>;
  /** Registered projects (repo or multi-dir) whose repoId no group in this store names. */
  projectsWithoutGroups: string[];
}

export type OrphanRefusalCode = "control-projects-file-invalid" | "control-state-dir-missing" | "control-store-missing" | "control-store-unreadable";
export class OrphanRefusal extends Error {
  constructor(readonly code: OrphanRefusalCode, message: string) { super(message); }
}

const readableOf = (repoId: string): string | null => REPO_KEY.exec(repoId)?.[1] ?? null;

/** The group's repository, read exactly as the rest of the control plane reads it (`usageLedger.ts` `groupRepoIdOf`). */
function repoIdOf(body: Record<string, unknown>): string | null {
  const pick = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : null);
  return pick((body.plan as { repoId?: unknown } | undefined)?.repoId) ?? pick((body.requirement as { repoId?: unknown } | undefined)?.repoId) ?? pick(body.projectKey);
}

export function readOrphanGroups(stateDir: string, projectsFile: string): OrphanReport {
  if (!existsSync(stateDir)) throw new OrphanRefusal("control-state-dir-missing", `no control state directory at ${stateDir}`);
  // A missing projects file is refused with the same code and a message that says why: with no registrations, every
  // group would read as an orphan, which is a false answer, not an empty one.
  if (!existsSync(projectsFile)) throw new OrphanRefusal("control-projects-file-invalid", `no projects file at ${projectsFile}; with no registered projects every group would read as an orphan`);
  const read = readProjectsFile(projectsFile);
  if (read.kind !== "valid") throw new OrphanRefusal("control-projects-file-invalid", `${projectsFile}: ${read.kind === "invalid" ? read.reason : "not readable"}`);
  // Registered ids: every repo entry and every multi-dir project (projectRegistry.ts gives both `controlRepoKey(id)`).
  const registeredKeys = [...read.config.projects.map((project) => project.id), ...(read.config.multiDirProjects ?? []).map((project) => project.id)];
  const registered = new Set(registeredKeys.map(controlRepoKey));
  const storeFile = join(stateDir, "control.sqlite");
  if (!existsSync(storeFile)) throw new OrphanRefusal("control-store-missing", `no control store at ${storeFile}`);

  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  let db;
  // Read-only, like `gc.ts`: never the store opener, which takes the service lock and writes owner.json even for a read.
  try { db = new DatabaseSync(storeFile, { readOnly: true }); }
  catch (error) { throw new OrphanRefusal("control-store-unreadable", `${storeFile}: ${(error as Error).message}`); }
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const rows = db.prepare("SELECT id, body FROM groups ORDER BY id").all() as Array<{ id: string; body: string }>;
    const orphans: OrphanGroup[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      let body: Record<string, unknown>;
      try { body = JSON.parse(String(row.body)) as Record<string, unknown>; }
      catch { continue; } // an unreadable body has no repoId to place; the summary's damage list owns it
      const repoId = repoIdOf(body);
      if (repoId === null) continue;
      seen.add(repoId);
      if (registered.has(repoId)) continue;
      // The mark itself decides archived/closed. A mark that does not parse reads as neither here, as it does elsewhere.
      let archived = false;
      try { archived = terminalKindOf(body) !== null; } catch { archived = false; }
      orphans.push({ groupId: String(row.id), repoId, readable: readableOf(repoId), archived, state: String(body.status ?? "unknown") });
    }
    const byRepoId = [...new Set(orphans.map((group) => group.repoId))].sort().map((repoId) => {
      const mine = orphans.filter((group) => group.repoId === repoId);
      return { repoId, readable: readableOf(repoId), groups: mine.length, archived: mine.filter((group) => group.archived).length };
    });
    const projectsWithoutGroups = registeredKeys.filter((key) => !seen.has(controlRepoKey(key))).sort();
    return { schema: "orca-orphan-groups-v1", orphans, byRepoId, projectsWithoutGroups };
  } finally { db.close(); }
}

export const orphanProjectsFileFor = (env: NodeJS.ProcessEnv): string => projectsFilePath(env);