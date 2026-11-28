import { existsSync } from "node:fs";
import { tmpdir as osTmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/**
 * #589: `npm run test:full` runs every file, including the ones that spawn a sibling ccloop checkout's own build. On a
 * fresh checkout that build is absent, and the run used to report 22 red files of "ccloop bin not found" beside real
 * product failures. This module names each missing premise once, before vitest starts, so the gate stays readable.
 *
 * The socket budget is #590 root A: the suite nests two mkdtemp roots before `proj-<hash>/control.sock`, and macOS
 * caps a unix socket path at 104 bytes. `tests/setup/scopeTmpdir.ts` falls back to /tmp; this check says so when the
 * caller's TMPDIR would still overflow (it cannot after the fallback, but a standalone run needs the number).
 */
const MAX_SOCKET_PATH_BYTES = 103;
const CONTROL_SOCKET_SUFFIX = join("orca-tmp-XXXXXX", "orca-test-control-XXXXXX", "proj-12345678", "control.sock");

export function socketPathBytes(base) {
  return Buffer.byteLength(join(base, CONTROL_SOCKET_SUFFIX), "utf8");
}

export function checkTestPrerequisites({ root = process.cwd(), tmpdir = process.env.TMPDIR ?? osTmpdir(), env = process.env, requireCcloop = true } = {}) {
  const problems = [];
  const bytes = socketPathBytes(tmpdir);
  if (bytes > MAX_SOCKET_PATH_BYTES) {
    problems.push({
      code: "tmpdir-socket-too-long",
      detail: `TMPDIR ${tmpdir} makes the deepest control.sock ${bytes} bytes (limit ${MAX_SOCKET_PATH_BYTES})`,
      fix: "export TMPDIR=/tmp before the run (tests/setup/scopeTmpdir.ts also falls back to /tmp)"
    });
  }

  if (requireCcloop) {
    const repoRoot = resolve(root);
    const sibling = resolve(repoRoot, "..", "ccloop");
    const override = env.ORCA_CCLOOP_BIN;
    const bin = override ?? join(sibling, "dist", "cli.js");
    const source = override === undefined ? "the sibling-directory default" : "ORCA_CCLOOP_BIN";
    if (!existsSync(bin)) {
      problems.push({
        code: "ccloop-bin-missing",
        detail: `ccloop bin not found at ${bin} (from ${source})`,
        fix: override === undefined
          ? `cd ${sibling} && npm ci && npm run build`
          : `point ORCA_CCLOOP_BIN at a built ccloop checkout's dist/cli.js, or unset it to use ${join(sibling, "dist", "cli.js")}`
      });
    } else {
      // The npm pin package publishes dist/ and scripts/ only (its `files` whitelist omits tests/), so
      // ORCA_CCLOOP_BIN=<node_modules/ccloop>/dist/cli.js looks valid and then fails on the first fixture import.
      const fixture = join(dirname(bin), "..", "tests", "fixtures", "fake-codex.mjs");
      if (!existsSync(fixture)) {
        problems.push({
          code: "ccloop-fixture-missing",
          detail: `ccloop at ${bin} has no tests/fixtures/fake-codex.mjs (the npm pin package does not publish tests/)`,
          fix: `point ORCA_CCLOOP_BIN at a checkout's dist/cli.js (npm ci && npm run build in that checkout), not at node_modules/ccloop`
        });
      }
    }
  }

  return { ok: problems.length === 0, problems };
}