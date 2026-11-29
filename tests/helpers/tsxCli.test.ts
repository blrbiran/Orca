import { execFile } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { ORCA_ROOT, TSX_CLI, tsxCliArgs } from "./tsxCli.js";

/**
 * #590 root B, the remainder: spawning `node_modules/.bin/tsx` resolves `node` through PATH (its first line is
 * `#!/usr/bin/env node`), so a PATH built by `pathWithoutRealClaude` — which drops every directory holding a real
 * `claude`, node's nvm bin included — makes the child exit 127. Naming this process's interpreter is the fix.
 *
 * This machine's ambient PATH still holds `/usr/local/bin/node`, so the two chain criteria never saw the failure unless
 * the reader strips that too. The PATH here is built for the property, not copied from the machine: must-catch (the
 * shebang script fails) beside must-not-catch (the named interpreter runs), so neither arm can pass vacuously.
 */
const run = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "orca-tsx-cli-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Every PATH entry that does NOT hold an executable `node`: what `pathWithoutRealClaude` leaves on the tester's machine. */
function pathWithoutNode(): string {
  return (process.env.PATH ?? "").split(":").filter((dir) => {
    try { accessSync(join(dir, "node"), constants.X_OK); return false; } catch { return true; }
  }).join(":");
}

describe("the test CLI launcher needs nothing from PATH (#590 root B)", () => {
  it("must-catch: the shebang script fails with 127 when PATH holds no node", async () => {
    const bin = join(scratch, ".bin-tsx");
    await run("/bin/cp", [join(ORCA_ROOT, "node_modules", ".bin", "tsx"), bin]);
    await run("/bin/chmod", ["755", bin]);
    const failed = await run(bin, ["-e", "0"], { env: { ...process.env, PATH: pathWithoutNode(), TMPDIR: scratch } })
      .then(() => null, (error) => error as { code?: number; stderr?: string });
    expect(failed?.code, "the fixture itself must be spawnable; a missing file would make this arm meaningless").not.toBeUndefined();
    expect(failed?.stderr ?? "").toContain("env: node: No such file or directory");
  });

  it("must-not-catch: the named interpreter and tsx's own entry run under the same PATH", async () => {
    const { stdout } = await run(process.execPath, [TSX_CLI, "-e", "process.stdout.write('ran')"], {
      env: { ...process.env, PATH: pathWithoutNode(), TMPDIR: scratch },
    });
    expect(stdout).toBe("ran");
  });

  it("tsxCliArgs names src/cli.ts under the same interpreter, so a caller has nothing left to get wrong", () => {
    expect(tsxCliArgs(["help"])).toEqual([TSX_CLI, join(ORCA_ROOT, "src", "cli.ts"), "help"]);
  });
});