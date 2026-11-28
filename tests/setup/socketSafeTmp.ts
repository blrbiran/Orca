import { join } from "node:path";

/**
 * #590 root A: macOS caps a unix socket path at 104 bytes. The suite nests two mkdtemp roots before the control store
 * appends `proj-<hash>/control.sock`; the default macOS $TMPDIR (57 bytes) put the deepest path at 124 and every panel
 * criterion failed with `control-socket-path-too-long`. This module owns the arithmetic in one place.
 *
 * The segments are the real ones: `scopeTmpdir.ts` creates `orca-tmp-XXXXXX` (mkdtemp appends six characters),
 * `relocateUserData.ts` creates `orca-test-control-XXXXXX`, and `src/control/store.ts` appends the repo key directory
 * and `control.sock`. The repo key is `proj-` plus eight hex characters.
 */
const CONTROL_SOCKET_SUFFIX = join("orca-tmp-XXXXXX", "orca-test-control-XXXXXX", "proj-12345678", "control.sock");
export const MAX_SOCKET_PATH_BYTES = 103;

/** Bytes of the deepest socket path a scoped run under `outer` would build. */
export function socketPathBytes(outer: string): number {
  return Buffer.byteLength(join(outer, CONTROL_SOCKET_SUFFIX), "utf8");
}

/** `outer` when the deepest path fits, else `/tmp` — the shortest root that exists on macOS and Linux. */
export function socketSafeTmpBase(outer: string): string {
  return socketPathBytes(outer) <= MAX_SOCKET_PATH_BYTES ? outer : "/tmp";
}
