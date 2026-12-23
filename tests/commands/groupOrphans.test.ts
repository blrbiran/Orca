// #664: groups whose repository belongs to no registered project. The evidence is a real store: the identity rule under
// test is the control plane's own (`plan.repoId → requirement.repoId → projectKey`, as `usageLedger.ts` reads it), and a
// fixture that invented a `body.repoId` would let a wrong implementation pass. Every path is a temp directory (Rule 17);
// the store and the projects file must be byte-identical afterwards, so a read cannot have written anything.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { openControlStore } from "../../src/control/store.js";
import { controlRepoKey } from "../../src/control/repoKey.js";
import { readOrphanGroups } from "../../src/control/orphans.js";
import { formatOrphans, runOrphans } from "../../src/commands/local/orphans.js";
import { runRegistered } from "../../src/commands/run.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";

const roots: string[] = [];
afterAll(async () => { for (const root of roots) await rm(root, { recursive: true, force: true }); });

const NOW = Date.UTC(2026, 11, 5);

async function world(projects: { id: string; name?: string; multi?: string[] }[], groups: Array<{ id: string; repoId: string; via?: "plan" | "requirement" | "projectKey"; archived?: boolean; status?: string }>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-orphans-")));
  roots.push(root);
  const store = await openControlStore({ stateDir: join(root, "state") });
  try {
    for (const group of groups) {
      const body: Record<string, unknown> = {
        status: group.status ?? "done",
        ...(group.via === "requirement" ? { requirement: { repoId: group.repoId } } : group.via === "projectKey" ? { projectKey: group.repoId } : { plan: { repoId: group.repoId } }),
        ...(group.archived === true ? { archived: { at: NOW, actor: "human" } } : {}),
      };
      store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(group.id, 1, 1, JSON.stringify(body));
    }
  } finally { store.close(); }
  const projectsFile = join(root, "projects.json");
  writeFileSync(projectsFile, `${JSON.stringify({
    version: 1,
    projects: projects.filter((project) => project.multi === undefined).map((project) => ({ id: project.id, name: project.name ?? project.id, path: `/repos/${project.id}` })),
    ...(projects.some((project) => project.multi !== undefined)
      ? { multiDirProjects: projects.filter((project) => project.multi !== undefined).map((project) => ({ id: project.id, name: project.name ?? project.id, dirs: project.multi! })) }
      : {}),
  }, null, 2)}\n`, { mode: 0o600 });
  return { root, stateDir: join(root, "state"), projectsFile };
}

function ioFor(env: Record<string, string>): { io: CommandIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { stdout: (text) => { out.push(text); }, stderr: (text) => { err.push(text); }, env, cwd: "/", stdinIsTTY: false },
    out, err,
  };
}

async function run(argv: ParsedArgs, env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  const { io, out, err } = ioFor(env);
  try { const code = await printed(runOrphans, argv, io); return { code, out: out.join(""), err: err.join("") }; }
  catch (error) { return { code: 1, out: out.join(""), err: `${err.join("")}${(error as { code?: string }).code ?? ""}:${(error as Error).message}` }; }
}
const flags = (overrides: Partial<ParsedArgs["global"]>): ParsedArgs["global"] => ({ json: false, quiet: false, verbose: false, help: false, asPerson: false, ...overrides });
const args = (overrides: Partial<ParsedArgs["global"]>, extraFlags: ParsedArgs["flags"] = {}): ParsedArgs => ({ positionals: {}, flags: extraFlags, global: flags(overrides), raw: [] });

describe("#664: groups whose repository belongs to no registered project", () => {
  it("places a group by the control plane's own identity rule, and only that rule", async () => {
    const live = controlRepoKey("example.repo");
    const gone = `gone-${createHash("sha256").update("gone.away").digest("hex").slice(0, 8)}`;
    const w = await world([{ id: "example.repo" }], [
      { id: "g-live", repoId: live },
      { id: "g-gone", repoId: gone, archived: true },
      { id: "g-req", repoId: gone, via: "requirement" },
      { id: "g-pk", repoId: gone, via: "projectKey" },
    ]);
    const report = readOrphanGroups(w.stateDir, w.projectsFile);
    // The plan/requirement/projectKey shapes all place a group; the registered key is not an orphan.
    expect(report.orphans.map((group) => group.groupId)).toEqual(["g-gone", "g-pk", "g-req"]);
    expect(report.orphans.every((group) => group.repoId === gone)).toBe(true);
    expect(report.orphans.find((group) => group.groupId === "g-gone")!.archived).toBe(true);
    expect(report.byRepoId).toEqual([{ repoId: gone, readable: "gone", groups: 3, archived: 1 }]);
    // "example.repo" has a group, so no registered project is without one.
    expect(report.projectsWithoutGroups).toEqual([]);
  });

  it("counts a multi-dir project's id as registered", async () => {
    const multi = controlRepoKey("multi.one");
    const w = await world([{ id: "multi.one", multi: ["a", "b"] }], [{ id: "g1", repoId: multi }]);
    expect(readOrphanGroups(w.stateDir, w.projectsFile).orphans).toEqual([]);
  });

  it("refuses an unregistered repoId whose shape is unknown without inventing a project key", async () => {
    const w = await world([{ id: "example.repo" }], [{ id: "g1", repoId: "weird-id" }]);
    const report = readOrphanGroups(w.stateDir, w.projectsFile);
    expect(report.orphans).toMatchObject([{ groupId: "g1", repoId: "weird-id", readable: null }]);
  });

  it("refuses a missing or invalid projects file instead of answering with every group as an orphan", async () => {
    const w = await world([{ id: "example.repo" }], [{ id: "g1", repoId: controlRepoKey("example.repo") }]);
    expect(() => readOrphanGroups(w.stateDir, join(w.root, "absent.json"))).toThrow(/projects file/);
    writeFileSync(w.projectsFile, "{not json");
    expect(() => readOrphanGroups(w.stateDir, w.projectsFile)).toThrow(/projects.json/);
  });

  it("writes nothing: the store and the projects file are byte-identical afterwards", async () => {
    const w = await world([{ id: "example.repo" }], [{ id: "g1", repoId: "gone-00000000" }]);
    const storeBytes = readFileSync(join(w.stateDir, "control.sqlite"));
    const projectsBytes = readFileSync(w.projectsFile);
    readOrphanGroups(w.stateDir, w.projectsFile);
    expect(readFileSync(join(w.stateDir, "control.sqlite")).equals(storeBytes)).toBe(true);
    expect(readFileSync(w.projectsFile).equals(projectsBytes)).toBe(true);
  });

  it("answers the CLI with one envelope under --json and a readable text form otherwise", async () => {
    const w = await world([{ id: "example.repo" }], [{ id: "g1", repoId: "gone-00000000", archived: true }]);
    const env = { ORCA_PROJECTS_FILE: w.projectsFile };
    const json = await run(args({ controlStateDir: w.stateDir, json: true }), env);
    expect(json.code).toBe(0);
    const lines = json.out.split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-orphan-groups-v1" } });
    const text = await run(args({ controlStateDir: w.stateDir }), env);
    expect(text.code).toBe(0);
    expect(text.out).toContain("g1");
    expect(text.out).toContain("gone-00000000");
    expect(text.out).toContain("(archived)");
    // The formatter's own line for the empty case says so, rather than printing nothing.
    expect(formatOrphans({ schema: "orca-orphan-groups-v1", orphans: [], byRepoId: [], projectsWithoutGroups: [] })).toContain("no orphan groups");
  });

  it("has no --apply: the registry refuses an undeclared flag before any handler runs", async () => {
    const w = await world([{ id: "example.repo" }], []);
    const stdout: string[] = [];
    const io: CommandIo = {
      stdout: (text) => { stdout.push(text); }, stderr: () => {},
      env: { ORCA_PROJECTS_FILE: w.projectsFile }, cwd: "/", stdinIsTTY: false,
    };
    const code = await runRegistered(["group", "orphans", "--apply", "--control-state-dir", w.stateDir, "--json"], io);
    expect(code).toBe(1);
    const lines = stdout.join("").split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({ status: 0, body: { error: { code: "control-cli-argument-invalid" } } });
  });
});