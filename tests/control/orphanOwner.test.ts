// #670 orphan GC spec R2.2 / R3.2: a registered project's flow, dir and multi-directory groups are owned by the project,
// not by the vault id their plan names. Real store, temp paths only (Rule 17).
import { writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";
import { controlRepoKey } from "../../src/panel/controlOptions.js";
import { readOrphanDetails, readOrphanGroups } from "../../src/control/orphans.js";
import { groupOwnerKey } from "../../src/control/orphanOwner.js";

const roots: string[] = [];
afterAll(async () => { for (const root of roots) await rm(root, { recursive: true, force: true }); });
const VAULT = "flow-vault-" + "a".repeat(64);

async function world(groups: Array<{ id: string; body: Record<string, unknown> }>, flowRuns: Array<{ id: string; groupId: string; projectId: string | null }> = []) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-owner-")));
  roots.push(root);
  const store = await openControlStore({ stateDir: join(root, "state") });
  try {
    for (const group of groups) store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(group.id, 1, 1, JSON.stringify(group.body));
    for (const run of flowRuns) {
      store.db.prepare("INSERT INTO flow_runs(id,group_id,template_ref,template_sha256,workspace,vault_id,params_sha256,pool_tokens,state,revision,body) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(run.id, run.groupId, "t", "0", JSON.stringify({ projectId: run.projectId, kind: "dir" }), null, "0", 0, "done", 0, "{}");
    }
  } finally { store.close(); }
  const projectsFile = join(root, "projects.json");
  writeFileSync(projectsFile, `${JSON.stringify({ version: 1, projects: [{ id: "proj", name: "proj", path: "/repos/proj" }, { id: "b", name: "b", path: "/repos/b" }], multiDirProjects: [{ id: "multi", name: "multi", dirs: ["proj", "b"] }] })}\n`, { mode: 0o600 });
  return { stateDir: join(root, "state"), projectsFile };
}

describe("#670 R2.2: owner resolution", () => {
  const proj = controlRepoKey("proj");
  const multi = controlRepoKey("multi");
  it("a registered project's flow parent, flow child, dir group and multi group are not orphans", async () => {
    const w = await world([
      { id: "parent", body: { status: "done", plan: { repoId: VAULT }, flow: { role: "parent", flowRunId: "f1", projectId: proj } } },
      { id: "child", body: { status: "done", plan: { repoId: VAULT }, flow: { role: "child", flowRunId: "f1" } } },
      { id: "dir", body: { status: "done", plan: { repoId: VAULT }, requirement: { repoId: proj }, dirWorkspace: { dir: "/d", vaultId: "a".repeat(64) } } },
      { id: "multi", body: { status: "done", plan: { repoId: proj }, requirement: { repoId: multi }, multiDir: { project: multi, dirs: [] } } },
      { id: "gone", body: { status: "done", plan: { repoId: "gone-12345678" } } },
    ], [{ id: "f1", groupId: "parent", projectId: proj }]);
    expect(readOrphanGroups(w.stateDir, w.projectsFile).orphans.map((group) => group.groupId)).toEqual(["gone"]);
  });

  it("a vault-only flow group with no project is unplaceable, never an orphan", async () => {
    const w = await world([
      { id: "lone", body: { status: "done", plan: { repoId: VAULT }, flow: { role: "parent", flowRunId: "f2", projectId: null } } },
    ], [{ id: "f2", groupId: "lone", projectId: null }]);
    const details = readOrphanDetails(w.stateDir, w.projectsFile);
    expect(details.orphans).toEqual([]);
    expect(details.unplaceable).toEqual([{ groupId: "lone", reason: "owner-unresolvable" }]);
  });

  it("resolves each shape in order", () => {
    const none = () => null;
    expect(groupOwnerKey({ multiDir: { project: "m-1" }, plan: { repoId: "p-1" } }, none)).toEqual({ key: "m-1" });
    expect(groupOwnerKey({ flow: { role: "child", flowRunId: "f" }, plan: { repoId: VAULT } }, () => "k-1")).toEqual({ key: "k-1" });
    expect(groupOwnerKey({ flow: { role: "child", flowRunId: "f" } }, none)).toEqual({ unplaceable: "owner-unresolvable" });
    expect(groupOwnerKey({ dirWorkspace: {}, plan: { repoId: VAULT }, requirement: { repoId: "r-1" } }, none)).toEqual({ key: "r-1" });
    expect(groupOwnerKey({ plan: { repoId: VAULT } }, none)).toEqual({ unplaceable: "owner-unresolvable" });
    expect(groupOwnerKey({ plan: { repoId: "p-1" }, requirement: { repoId: "r-1" } }, none)).toEqual({ key: "p-1" });
  });
});
