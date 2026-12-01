import { delimiter, dirname } from "node:path";

/**
 * Tester #590: the Tier 0 gate hook starts with a bare `node`; a `claude` (or a gate sample) launched from a shell whose
 * PATH has no node -- a GUI-started panel, a version manager not sourced -- fails the hook and blocks every Bash call.
 * The directory of the node running Orca is added to the child's PATH. It is appended, not prepended: that directory can
 * hold other executables (a version manager's bin holds `claude`, `npx`, ...), and putting it first would shadow the ones
 * the PATH already chose -- the `claude` preflight found among them.
 */
export function withNodeOnPath(path: string | undefined, nodeDir: string = dirname(process.execPath)): string {
  if (path === undefined || path === "") return nodeDir;
  return path.split(delimiter).includes(nodeDir) ? path : `${path}${delimiter}${nodeDir}`;
}
