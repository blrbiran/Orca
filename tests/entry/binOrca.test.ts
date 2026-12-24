import { execFile } from "node:child_process";
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { ORCA_ROOT } from "../helpers/tsxCli.js";

/**
 * bin/orca prefers /usr/local/bin/node because `orca panel install` records the node it ran under. On an Apple Silicon
 * Mac that kept an Intel Homebrew in /usr/local that node is x86_64: it runs under Rosetta while npm installed the arm64
 * packages for the native node on PATH, and esbuild (tsx, which the panel starts chains with) refuses to load -- "You
 * installed esbuild for another platform than the one you're currently using". Observed 2026-12-20 on an M-series Mac:
 * with an nvm arm64 node first on PATH the launcher still ran the Intel /usr/local/bin/node.
 *
 * Each case runs a copy of the real launcher whose one SYSTEM_NODE line names a fixture file, under a PATH built here (a
 * fake `uname`, a fake `node` or none, the real `od` and `dirname`), so neither this machine's CPU nor its nodes decide
 * the outcome. What is measured is the node the launcher hands control to: the `exec` line of `bash -x`'s trace, printed
 * before the exec runs, because a fixture header is not a runnable program.
 */
const run = promisify(execFile);
const scratch = mkdtempSync(join(tmpdir(), "orca-bin-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const LAUNCHER = readFileSync(join(ORCA_ROOT, "bin", "orca"), "utf8");
const SYSTEM_NODE_LINE = "SYSTEM_NODE=/usr/local/bin/node\n";

/** The 32-byte header of a thin Mach-O 64-bit executable for one CPU, with no load commands. */
function machO(cputype: number): Buffer {
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0);
  header.writeUInt32LE(cputype, 4);
  header.writeUInt32LE(2, 12); // MH_EXECUTE
  return header;
}
const INTEL_ONLY = machO(0x01000007); // CPU_TYPE_X86_64
const ARM64_ONLY = machO(0x0100000c); // CPU_TYPE_ARM64

function onPath(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try { accessSync(join(dir, name), constants.X_OK); return join(dir, name); } catch { /* the next directory */ }
  }
  throw new Error(`${name} is not on this machine's PATH`);
}

/** Runs the launcher copy; returns its trace's exec lines, the fixture system node, and the entry the launcher names. */
async function launch(c: { systemNode: Buffer; uname: string; nodeOnPath: boolean }): Promise<{ exec: string[]; systemNode: string; cli: string }> {
  const dir = mkdtempSync(join(scratch, "case-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "path"));
  const systemNode = join(dir, "system-node");
  writeFileSync(systemNode, c.systemNode, { mode: 0o755 });
  const copy = LAUNCHER.replace(SYSTEM_NODE_LINE, `SYSTEM_NODE='${systemNode}'\n`);
  // Unreplaced, the case would read this machine's real /usr/local/bin/node and could pass by its accident.
  if (copy === LAUNCHER) throw new Error(`bin/orca has no line ${JSON.stringify(SYSTEM_NODE_LINE)} to point at a fixture`);
  writeFileSync(join(dir, "bin", "orca"), copy);
  writeFileSync(join(dir, "path", "uname"), `#!/bin/sh\necho ${c.uname}\n`, { mode: 0o755 });
  if (c.nodeOnPath) writeFileSync(join(dir, "path", "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  for (const tool of ["od", "dirname"]) symlinkSync(onPath(tool), join(dir, "path", tool));
  // A fixture handed control fails to execute (exit 126); the trace line before it is the outcome either way.
  const stderr = await run("/bin/bash", ["-x", join(dir, "bin", "orca"), "a"], { env: { PATH: join(dir, "path") } })
    .then((done) => done.stderr, (failed: { stderr?: string }) => failed.stderr ?? "");
  // The launcher finds its own directory with `cd -P`, so the entry is under the real path (macOS: /tmp -> /private/tmp).
  const cli = `${realpathSync(dir)}/bin/../dist/cli.js`;
  return { exec: stderr.split("\n").filter((line) => line.startsWith("+ exec ")), systemNode, cli };
}

describe("bin/orca hands control to a node that can load the installed packages", () => {
  it("names its system node on exactly one line, which these cases replace", () => {
    expect(LAUNCHER.split(SYSTEM_NODE_LINE)).toHaveLength(2);
  });

  it("an Intel-only system node under an Apple Silicon shell yields to the node on PATH", async () => {
    const { exec, systemNode, cli } = await launch({ systemNode: INTEL_ONLY, uname: "arm64", nodeOnPath: true });
    expect(exec).toEqual([`+ exec node --no-warnings ${cli} a`]);
  });

  it("a native system node is still preferred over the node on PATH: the service keeps a stable node path", async () => {
    const { exec, systemNode, cli } = await launch({ systemNode: ARM64_ONLY, uname: "arm64", nodeOnPath: true });
    expect(exec).toEqual([`+ exec ${systemNode} --no-warnings ${cli} a`]);
  });

  it("an Intel shell (an Intel Mac, or a Rosetta terminal) keeps the Intel system node", async () => {
    const { exec, systemNode, cli } = await launch({ systemNode: INTEL_ONLY, uname: "x86_64", nodeOnPath: true });
    expect(exec).toEqual([`+ exec ${systemNode} --no-warnings ${cli} a`]);
  });

  it("with no node on PATH the Intel system node is kept: under Rosetta it still runs, a bare `node` would not", async () => {
    const { exec, systemNode, cli } = await launch({ systemNode: INTEL_ONLY, uname: "arm64", nodeOnPath: false });
    expect(exec).toEqual([`+ exec ${systemNode} --no-warnings ${cli} a`]);
  });
});
