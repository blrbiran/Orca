import { z } from "zod";
import { canonicalBytes } from "./canonicalJson.js";
import { ControlError } from "./errors.js";
import { safeInteger } from "./schema.js";
import type { ControlStore } from "./store.js";
import { checksLayerSchema } from "./checks/settingsSchema.js";
import { flowsLayerSchema } from "../flow/settingsSchema.js";
import { integrationSchemeSchema } from "./webProtocol.js";

/*
 * The repository_settings record: its shape, its one reader and its one writer. Kept apart from the commands that change it
 * (workspaceSettings.ts and the others), so readers -- check and flow settings, which the Web's types reach -- do not load
 * the command ledger.
 */
export type WorkspaceMode = "worktree" | "clone";
export interface WorkspaceSetting { workspaceMode: WorkspaceMode; revision: number }

/**
 * Integration spec §3.1: the whole repository_settings body. `integration` is optional (absent is keep, ruling R5) and
 * shares the body's one revision with `workspaceMode`; both setters read-modify-write the whole body.
 */
const settingsBodySchema = z.object({
  workspaceMode: z.enum(["worktree", "clone"]), revision: safeInteger.positive(), integration: integrationSchemeSchema.optional(),
  // Checks spec 2026-10-22 §4.1: the project layer of the check settings (schema 16 moved `integrationCheck` here).
  checks: checksLayerSchema.optional(),
  // Protect-acceptance-criteria spec §5: the reviewer of flagged test changes for this repository; absent is the global default.
  criteriaReview: z.boolean().optional(),
  // Flow engine spec §11.2: the project layer of the flow settings (never `locks`: those are global only).
  flows: flowsLayerSchema.optional(),
}).strict();
export type RepositorySettingsBody = z.infer<typeof settingsBodySchema>;

/** The stored body, or null when the repository has none; a body that does not parse blocks the repository by name. */
export function readRepositorySettingsBody(store: ControlStore, repoId: string): RepositorySettingsBody | null {
  const row = store.db.prepare("SELECT body FROM repository_settings WHERE repo_id=?").get(repoId);
  if (!row) return null;
  const parsed = settingsBodySchema.safeParse(JSON.parse(String(row.body)));
  if (!parsed.success) throw new ControlError("recovery-blocked", "repository-settings-invalid");
  return parsed.data;
}

/** The single writer of the body. */
export function writeRepositorySettingsBody(store: ControlStore, repoId: string, body: RepositorySettingsBody): void {
  store.db.prepare("INSERT INTO repository_settings(repo_id,body) VALUES (?,?) ON CONFLICT(repo_id) DO UPDATE SET body=excluded.body")
    .run(repoId, canonicalBytes(settingsBodySchema.parse(body)).toString("utf8"));
}

/** Execution driver spec §3.2: no row is the default, `worktree` at revision 0. */
export function readWorkspaceSetting(store: ControlStore, repoId: string): WorkspaceSetting {
  const body = readRepositorySettingsBody(store, repoId);
  return body === null ? { workspaceMode: "worktree", revision: 0 } : { workspaceMode: body.workspaceMode, revision: body.revision };
}
