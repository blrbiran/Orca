import { dirname } from "node:path";
import { EntryRejection } from "./envelope.js";
import { discoverSocketPath } from "./discovery.js";

/**
 * The one answer to "which control state directory is this command talking to?" (Rule 17).
 *
 * The control root and a state directory are different things and the two must not be confused:
 *
 *   controlRoot(env) = $ORCA_CONTROL_DIR, else ~/.orca/control          (the root; nothing lives in it directly)
 *   state directory  = <root>/<controlRepoKey>  |  <root>/panel  |  --control-state-dir
 *
 * The accounts store is an exception that proves the distinction: it lives directly under the root
 * (`src/panel/server.ts`), which is only coherent if ORCA_CONTROL_DIR is the root.
 *
 * Resolution order is the panel's own (discovery.ts), and it is deliberately the same one `orca control` uses, so a
 * command never answers a different store than the panel it is talking to:
 *
 *   1. `--control-state-dir`
 *   2. the service panel's `panel.json` (a live pid and a socket)
 *   3. the projects file's `controlStateDir`
 *   4. `<ORCA_CONTROL_DIR>/panel`
 *   5. the single socket under the root (several are refused, not chosen)
 *
 * Step 5's answer is a *fallback name*, not proof that a store exists there. A caller that needs an existing store
 * must say so (see `existingStateDir`); a caller that only needs a place to write names nothing.
 */
export function resolveStateDir(input: { stateDirFlag?: string; env: NodeJS.ProcessEnv }): string {
  return dirname(discoverSocketPath({ stateDirFlag: input.stateDirFlag, env: input.env }));
}

/**
 * `resolveStateDir`, with the resolution's own rejections converted to the CLI envelope's refusals. Every local
 * command that acts on a store uses this so an unreadable `panel.json`, an ambiguous socket root or an empty
 * `--control-state-dir` is refused by name instead of surfacing as a raw EntryRejection code the help does not list.
 */
export function resolveStateDirOrRefuse(input: { stateDirFlag?: string; env: NodeJS.ProcessEnv }): string {
  try {
    return resolveStateDir(input);
  } catch (error) {
    if (error instanceof EntryRejection) throw error;
    throw new EntryRejection((error as { code?: string }).code ?? "control-state-dir-missing", (error as Error).message);
  }
}