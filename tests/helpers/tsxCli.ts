import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ORCA_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * #590 root B, the remainder: `node_modules/.bin/tsx` is a symlink to `tsx/dist/cli.mjs` whose first line is
 * `#!/usr/bin/env node`, so spawning it — even by absolute path — still resolves `node` through PATH.
 * `pathWithoutRealClaude` (tests/helpers/fakeClaude.ts) removes every directory holding an executable `claude`; on a
 * machine whose nvm bin holds both, node goes with it and the child dies with `env: node: No such file or directory`
 * (exit 127). This machine was spared only because `/usr/local/bin` happens to carry a node of its own, which is the
 * kind of luck a criterion must not rest on.
 *
 * The interpreter running this suite needs nothing from PATH, so name it. `tsxCli()` returns the pair to spawn; callers
 * keep their own spawn options (env, cwd, detached, stdio).
 */
export const TSX_CLI = join(ORCA_ROOT, "node_modules", "tsx", "dist", "cli.mjs");

/** argv that runs `src/cli.ts <args>` under this process's own interpreter. */
export function tsxCliArgs(args: string[], root: string = ORCA_ROOT): string[] {
  return [join(root, "node_modules", "tsx", "dist", "cli.mjs"), join(root, "src", "cli.ts"), ...args];
}