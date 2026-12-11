import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { reapLeakedProcesses } from "./leakedProcesses.js";
import { socketSafeTmpBase } from "./socketSafeTmp.js";

/**
 * Every test file gets a temp root of its own, and the root is removed when the file is done.
 *
 * Measured before this existed (2026-09-28, TMPDIR relocated to an empty directory): one full run
 * left 364 entries behind in $TMPDIR, and the real $TMPDIR held tens of thousands of `orca-*`
 * directories from earlier runs. Pointing TMPDIR at a scoped root covers every `mkdtemp` in the
 * suite, and every child process the file spawns, because `os.tmpdir()` reads TMPDIR on each call
 * and children inherit the environment.
 *
 * Listed before `relocateUserData.ts` so that its relocated control directory lands in here too.
 * ⚠️ A child spawned with an env object that does not carry TMPDIR still writes to the outer temp
 * directory. `scripts/check-tmp-leak.mjs` is the guard that would show it.
 * ⚠️ Keep the prefix short: tsx puts its IPC socket at `$TMPDIR/tsx-<uid>/<pid>.pipe`, and macOS
 * caps a socket path at 104 bytes.
 *
 * *** ERRATUM (2026-09-29, session 2f65a729) ***
 * "The root is removed when the file is done" does not hold for a file whose every test is skipped at
 * collection (describe.skipIf / it.skipIf on all of them): vitest then runs none of that file's hooks,
 * this afterAll included, while this module has already created the root. Gate such a file at run time
 * with `ctx.skip()` in a beforeEach instead (tests/control/ccloopDefaultE2E.test.ts does).
 * scripts/check-tmp-leak.mjs is what catches a new one. Text above kept verbatim.
 */
const outer = process.env.TMPDIR;
/** The file-owned root remains stable when a case temporarily changes TMPDIR. */
export const fileTmpRoot = mkdtempSync(join(socketSafeTmpBase(tmpdir()), "orca-tmp-"));
process.env.TMPDIR = fileTmpRoot;

afterAll(async () => {
  if (outer === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = outer;
  // Orca #644: a process still running under this root is a leak; it is killed, and the file fails naming it.
  const leaked = await reapLeakedProcesses(fileTmpRoot);
  // Retries cover a child that is still writing while the file's own teardown has already returned.
  rmSync(fileTmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (leaked.length > 0) {
    throw new Error(`this test file left ${leaked.length} live process(es) under its temp root (killed):\n${leaked.map((p) => `  ${p.pid} ${p.command}`).join("\n")}`);
  }
}, 15_000);
