import type { DatabaseSync } from "node:sqlite";
import { FLOW_VAULT_REPO_PREFIX, flowBlockOf } from "../flow/groups.js";

/**
 * #670 orphan GC spec R2.2 / R3.2: the registry key that owns a group, or why none can be named. One resolver for the
 * orphan inventory, `doctor --storage` and `orca gc --orphans`, so a registered project's flow, dir and multi-directory
 * groups are never read as orphans (their plan's repoId is a vault id, `flow-vault-<vaultId>`, never a registry key).
 *
 * Every value returned is already a control repo key (requirement-open stores the registry's control key; a flow run
 * stores the project's control key as its `projectId`). The caller compares it with `controlRepoKey(entry.id)` of the
 * registry entries.
 */
export type OwnerKey = { key: string } | { unplaceable: "owner-unresolvable" };

const pick = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const unresolvable: OwnerKey = { unplaceable: "owner-unresolvable" };
const keyOf = (value: string | null): OwnerKey => (value === null || value.startsWith(FLOW_VAULT_REPO_PREFIX) ? unresolvable : { key: value });

/** `flowProjectOf`: a flow run's `workspace.projectId`, null when the run or its project is unknown. */
export function groupOwnerKey(body: Record<string, unknown>, flowProjectOf: (flowRunId: string) => string | null): OwnerKey {
  // Multi-directory projects spec §5.3: the frozen list names the multi project (its control key).
  const multi = body.multiDir as { project?: unknown } | undefined;
  if (multi !== undefined) return keyOf(pick(multi?.project));
  // Flow engine spec §6.2: a parent's block names the project; a child is found through its flow run.
  const flow = flowBlockOf(body);
  if (flow !== null) return keyOf(pick((flow as { projectId?: unknown }).projectId) ?? flowProjectOf(flow.flowRunId));
  if (body.flow !== undefined) return unresolvable;
  // Dir-requirements spec §6.1: a dir group's plan targets the folder's vault; the requirement names the project.
  if (body.dirWorkspace !== undefined) return keyOf(pick((body.requirement as { repoId?: unknown } | undefined)?.repoId));
  return keyOf(pick((body.plan as { repoId?: unknown } | undefined)?.repoId)
    ?? pick((body.requirement as { repoId?: unknown } | undefined)?.repoId)
    ?? pick(body.projectKey));
}

/** Every flow run's `workspace.projectId`, read once (an inventory resolves many children through few runs). */
export function flowProjectsOf(db: Pick<DatabaseSync, "prepare">): (flowRunId: string) => string | null {
  const projects = new Map<string, string | null>();
  try {
    for (const row of db.prepare("SELECT id, workspace FROM flow_runs").all() as Array<{ id: unknown; workspace: unknown }>) {
      let projectId: string | null = null;
      try { projectId = pick((JSON.parse(String(row.workspace)) as { projectId?: unknown } | null)?.projectId); } catch { projectId = null; }
      projects.set(String(row.id), projectId);
    }
  } catch { /* an older store without flow_runs: no flow group can resolve */ }
  return (flowRunId) => projects.get(flowRunId) ?? null;
}
