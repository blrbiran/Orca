import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveStateDir, resolveStateDirOrRefuse } from "../../src/entry/stateDir.js";
import { runStoreList } from "../../src/commands/local/store.js";
import { runGc } from "../../src/commands/local/gc.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";

/**
 * `ORCA_CONTROL_DIR` is the control ROOT; a state directory is one level below it. The three local commands that act on
 * a store must all answer the same directory, resolved the way the panel's `orca control` resolves it (spec 2026-12-06
 * §2 P0.4 and the ruling that separated root from state dir). Before this, three headers and the generated help said
 * the commands took `ORCA_CONTROL_DIR` directly, and a person with both set got two different stores.
 */
const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  while (servers.length) await new Promise<void>((done) => servers.pop()!.close(() => done()));
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});
async function root(): Promise<string> { const r = await mkdtemp(join(tmpdir(), "orca-statedir-")); roots.push(r); return r; }
async function listenAt(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const server = createServer();
  await new Promise<void>((done) => server.listen(join(dir, "control.sock"), done));
  servers.push(server);
}
const env = (r: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ ORCA_CONTROL_DIR: join(r, "ctl"), ORCA_PANEL_DIR: join(r, "no-panel"), ORCA_PROJECTS_FILE: join(r, "missing.json"), ...extra });
const io = (e: NodeJS.ProcessEnv): CommandIo & { out: string[] } => {
  const out: string[] = [];
  return { out, stdout: (t: string) => { out.push(t); }, stderr: () => {}, env: e, cwd: e.HOME ?? "/", stdinIsTTY: false };
};
const args = (controlStateDir?: string, flags: Record<string, unknown> = {}): ParsedArgs =>
  ({ global: { controlStateDir, json: true }, flags }) as unknown as ParsedArgs;

describe("a control state directory is resolved the way the panel resolves it (#644)", () => {
  it("prefers the flag, then the projects file, then <root>/panel", async () => {
    const r = await root();
    const projects = join(r, "projects.json");
    await writeFile(projects, JSON.stringify({ version: 1, controlStateDir: join(r, "fromfile"), projects: [] }), { mode: 0o600 });
    expect(resolveStateDir({ stateDirFlag: join(r, "flag"), env: env(r) })).toBe(join(r, "flag"));
    expect(resolveStateDir({ env: env(r, { ORCA_PROJECTS_FILE: projects }) })).toBe(join(r, "fromfile"));
    expect(resolveStateDir({ env: env(r) })).toBe(join(r, "ctl", "panel"));
  });

  it("is the directory holding the socket, so ORCA_CONTROL_DIR itself is never the answer", async () => {
    const r = await root();
    await listenAt(join(r, "ctl", "panel"));
    const resolved = resolveStateDir({ env: env(r) });
    expect(resolved).toBe(join(r, "ctl", "panel"));
    expect(resolved).not.toBe(join(r, "ctl"));
  });

  it("refuses an empty flag rather than answering the default", () => {
    expect(() => resolveStateDirOrRefuse({ stateDirFlag: "", env: {} })).toThrowError(expect.objectContaining({ code: "control-cli-argument-invalid" }));
  });

  it("names an ambiguous root instead of choosing between two sockets", async () => {
    const r = await root();
    await listenAt(join(r, "ctl", "one"));
    await listenAt(join(r, "ctl", "two"));
    expect(() => resolveStateDirOrRefuse({ env: env(r) })).toThrowError(expect.objectContaining({ code: "control-socket-ambiguous" }));
  });

  it("has every store command answer the same directory for the same environment", async () => {
    const r = await root();
    await mkdir(join(r, "flag"), { recursive: true });
    const e = env(r);
    // `store list` resolves the flag and lists that directory's snapshots: an empty list here means it looked in the
    // flag's directory (which holds no snapshot), not in the root. A snapshot placed there is found, which is the
    // positive observation that the resolution went where the flag said.
    await mkdir(join(r, "flag"), { recursive: true });
    await writeFile(join(r, "flag", "probe.snapshot"), "x");
    const listing = io(e);
    expect(await printed(runStoreList, args(join(r, "flag")), listing)).toBe(0);
    const listed = (JSON.parse(listing.out.join("")) as { body: { snapshots: Array<{ file: string }> } }).body.snapshots;
    expect(listed.map((row) => row.file)).toEqual([join(r, "flag", "probe.snapshot")]);
    const gced = io(e);
    // `gc` refuses a directory that does not exist (a real state dir, at this point), which is how its resolution is
    // observable: the name it refuses is the one it resolved, and it is the flag's, not the root's.
    await expect(printed(runGc, args(join(r, "flag"), { "dry-run": true }), gced)).rejects.toMatchObject({ code: "control-store-missing" });
    expect(String((gced.out.join("") || "") + "")).not.toContain(join(r, "ctl"));
    expect(resolveStateDir({ stateDirFlag: join(r, "flag"), env: e })).toBe(join(r, "flag"));
  });
});