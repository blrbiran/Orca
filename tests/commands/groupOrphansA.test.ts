// #670 Slot A: the default `orca group orphans` body is frozen; the null/non-object body crash and the archive-marker
// guard are pinned here. Every path is a temp directory (Rule 17); the store and the projects file must be byte-identical
// afterwards, so a read cannot have written anything.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { openControlStore } from "../../src/control/store.js";
import { controlRepoKey } from "../../src/panel/controlOptions.js";
import { readOrphanGroups } from "../../src/control/orphans.js";
import { formatOrphans } from "../../src/commands/local/orphans.js";

const roots: string[] = [];
afterAll(async () => { for (const root of roots) await rm(root, { recursive: true, force: true }); });

const NOW = Date.UTC(2026, 11, 5);

/** A temp store with raw group bodies (JSON text as given), plus a projects file registering only `example.repo`. */
async function world(bodies: Array<{ id: string; body: string }>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-orphans-a-")));
  roots.push(root);
  const stateDir = join(root, "state");
  const store = await openControlStore({ stateDir });
  try {
    for (const row of bodies) store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(row.id, 1, 1, row.body);
  } finally { store.close(); }
  const projectsFile = join(root, "projects.json");
  writeFileSync(projectsFile, `${JSON.stringify({ version: 1, projects: [{ id: "example.repo", name: "example", path: "/repos/example" }] }, null, 2)}\n`, { mode: 0o600 });
  return { root, stateDir, projectsFile };
}

const gone = `gone-${createHash("sha256").update("gone.away").digest("hex").slice(0, 8)}`;
const body = (fields: Record<string, unknown>) => JSON.stringify(fields);

describe("#670 Slot A: the default orphan report is frozen", () => {
  // Mutation: add `unplaceable` or any detail field to the v1 body -> the deep equal below is red.
  it("is byte-exact for the supported inputs: registered, three identity shapes, and omitted unplaceable bodies", async () => {
    const w = await world([
      { id: "g-live", body: body({ status: "done", plan: { repoId: controlRepoKey("example.repo") } }) },
      { id: "g-plan", body: body({ status: "done", plan: { repoId: gone }, archived: { at: NOW, actor: "human" } }) },
      { id: "g-req", body: body({ status: "review", requirement: { repoId: gone } }) },
      { id: "g-pk", body: body({ status: "running", projectKey: gone }) },
      { id: "g-noid", body: body({ status: "done" }) },
      { id: "g-bad", body: "{not json" },
    ]);
    const before = [readFileSync(join(w.stateDir, "control.sqlite")), readFileSync(w.projectsFile)];
    const report = readOrphanGroups(w.stateDir, w.projectsFile);
    expect(report).toEqual({
      schema: "orca-orphan-groups-v1",
      orphans: [
        { groupId: "g-pk", repoId: gone, readable: "gone", archived: false, state: "running" },
        { groupId: "g-plan", repoId: gone, readable: "gone", archived: true, state: "done" },
        { groupId: "g-req", repoId: gone, readable: "gone", archived: false, state: "review" },
      ],
      byRepoId: [{ repoId: gone, readable: "gone", groups: 3, archived: 1 }],
      projectsWithoutGroups: [],
    });
    expect(formatOrphans(report)).toContain("3 groups belong to no registered project");
    // Read-only: both files are byte-identical.
    expect(readFileSync(join(w.stateDir, "control.sqlite")).equals(before[0]!)).toBe(true);
    expect(readFileSync(w.projectsFile).equals(before[1]!)).toBe(true);
  });

  // RED on main: JSON.parse("null") yields null and repoIdOf(null) reads `.plan` on it -> TypeError.
  // Mutation: drop the non-object guard -> the TypeError returns.
  it("classifies a null, array, string or number body as unplaceable instead of throwing", async () => {
    const w = await world([
      { id: "g-null", body: "null" },
      { id: "g-array", body: "[]" },
      { id: "g-string", body: JSON.stringify("text") },
      { id: "g-number", body: "42" },
      { id: "g-malformed", body: "{not json" },
      { id: "g-noid", body: body({ status: "done" }) },
      { id: "g-ok", body: body({ status: "done", plan: { repoId: gone } }) },
    ]);
    const report = readOrphanGroups(w.stateDir, w.projectsFile);
    // The v1 body keeps its shape: unplaceable groups are omitted exactly as unparseable ones are today.
    expect(report.orphans.map((group) => group.groupId)).toEqual(["g-ok"]);
  });

  // Records the existing behavior this slice must not change: an invalid mark reads as `archived: false` in the v1 body.
  it("keeps an invalid archive mark reading as not archived in the v1 body, without throwing", async () => {
    const w = await world([{ id: "g-mark", body: body({ status: "done", plan: { repoId: gone }, archived: { at: "x" } }) }]);
    expect(readOrphanGroups(w.stateDir, w.projectsFile).orphans).toEqual([{ groupId: "g-mark", repoId: gone, readable: "gone", archived: false, state: "done" }]);
  });
});
