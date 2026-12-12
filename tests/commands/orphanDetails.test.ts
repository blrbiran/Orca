// #670 Slot A: `orca group orphans --details` is an opt-in, SQL-only report. No filesystem read beyond the projects
// file, no byte count, no git, no reclaim. Last activity is the newest recorded fact and null (never 0/now) without one.
// Rule 17: every path is a temp directory; the store and projects file must be byte-identical afterwards.
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { openControlStore } from "../../src/control/store.js";
import { readOrphanDetails, readOrphanGroups } from "../../src/control/orphans.js";
import { formatOrphanDetails, runOrphans } from "../../src/commands/local/orphans.js";
import { runRegistered } from "../../src/commands/run.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";

const roots: string[] = [];
afterAll(async () => { for (const root of roots) await rm(root, { recursive: true, force: true }); });

const gone = `gone-${createHash("sha256").update("gone.away").digest("hex").slice(0, 8)}`;

interface GroupSeed {
  id: string;
  body: string;
  revision?: number;
  runs?: Array<{ id: string; active?: 0 | 1; body?: Record<string, unknown> }>;
  activity?: number[];
  usage?: number[];
}

async function world(groups: GroupSeed[]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-details-")));
  roots.push(root);
  const stateDir = join(root, "state");
  const store = await openControlStore({ stateDir });
  try {
    for (const group of groups) {
      store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run(group.id, group.revision ?? 1, 1, group.body);
      for (const run of group.runs ?? []) {
        store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,?,?)")
          .run(run.id, group.id, "T1", 1, run.active ?? 0, JSON.stringify(run.body ?? { state: "settled" }));
      }
      for (const at of group.activity ?? []) store.db.prepare("INSERT INTO activity(group_id,task_id,run_id,at,kind,body) VALUES (?,?,?,?,?,?)").run(group.id, null, null, at, "phase", "{}");
      for (const at of group.usage ?? []) {
        store.db.prepare("INSERT INTO usage_ledger(applied_at,group_id,repo_id,run_id,source,model,input,output,cache_read,cache_write,tokens,quality) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(at, group.id, null, null, "run-work", null, null, null, null, null, 1, "reported");
      }
    }
  } finally { store.close(); }
  const projectsFile = join(root, "projects.json");
  await writeFile(projectsFile, `${JSON.stringify({ version: 1, projects: [{ id: "example.repo", name: "example", path: "/repos/example" }] }, null, 2)}\n`, { mode: 0o600 });
  return { root, stateDir, projectsFile };
}

const body = (fields: Record<string, unknown>) => JSON.stringify(fields);
const orphan = (id: string, extra: Partial<GroupSeed> = {}): GroupSeed => ({ id, body: body({ status: "done", plan: { repoId: gone } }), ...extra });

const flags = (overrides: Partial<ParsedArgs["global"]>): ParsedArgs["global"] => ({ json: false, quiet: false, verbose: false, help: false, asPerson: false, ...overrides });
const args = (overrides: Partial<ParsedArgs["global"]>, extraFlags: ParsedArgs["flags"] = {}): ParsedArgs => ({ positionals: {}, flags: extraFlags, global: flags(overrides), raw: [] });
function ioFor(env: Record<string, string>): { io: CommandIo; out: string[] } {
  const out: string[] = [];
  return { io: { stdout: (text) => { out.push(text); }, stderr: (text) => { out.push(text); }, env, cwd: "/", stdinIsTTY: false }, out };
}

describe("#670 Slot A: typed unplaceable", () => {
  it("names each reason and keeps the default report's shape", async () => {
    const w = await world([
      { id: "g-null", body: "null" },
      { id: "g-array", body: "[]" },
      { id: "g-string", body: JSON.stringify("text") },
      { id: "g-number", body: "42" },
      { id: "g-malformed", body: "{not json" },
      { id: "g-noid", body: body({ status: "done" }) },
      { id: "g-mark", body: body({ status: "done", plan: { repoId: gone }, archived: { at: "x" } }) },
      orphan("g-ok"),
    ]);
    const details = readOrphanDetails(w.stateDir, w.projectsFile);
    expect(details.schema).toBe("orca-orphan-groups-details-v1");
    expect(details.unplaceable).toEqual([
      { groupId: "g-array", reason: "body-not-an-object" },
      { groupId: "g-malformed", reason: "body-unreadable" },
      { groupId: "g-mark", reason: "archive-mark-invalid" },
      { groupId: "g-noid", reason: "no-repo-id" },
      { groupId: "g-null", reason: "body-not-an-object" },
      { groupId: "g-number", reason: "body-not-an-object" },
      { groupId: "g-string", reason: "body-not-an-object" },
    ]);
    // Every reason is distinct and exact: a swapped code is red even if the set of group ids is unchanged.
    expect(new Map(details.unplaceable.map((entry) => [entry.groupId, entry.reason]))).toEqual(new Map([
      ["g-array", "body-not-an-object"], ["g-malformed", "body-unreadable"], ["g-mark", "archive-mark-invalid"],
      ["g-noid", "no-repo-id"], ["g-null", "body-not-an-object"], ["g-number", "body-not-an-object"], ["g-string", "body-not-an-object"],
    ]));
    // The invalid mark still reads as not archived, and the group is still an orphan.
    expect(details.orphans.map((group) => [group.groupId, group.archived])).toEqual([["g-mark", false], ["g-ok", false]]);
    expect(Object.keys(details).sort()).toEqual(["byRepoId", "orphans", "projectsWithoutGroups", "schema", "unplaceable"]);
    expect(Object.keys(details.orphans[0]!).sort()).toEqual(["archived", "groupId", "lastActivity", "readable", "repoId", "state"]);
    // The default v1 body is unchanged by all of this.
    expect(readOrphanGroups(w.stateDir, w.projectsFile).orphans.map((group) => group.groupId)).toEqual(["g-mark", "g-ok"]);
  });
});

describe("#670 Slot A: last activity", () => {
  // Mutation: default to 0 or now -> red; drop `applied_at > 0` -> the pre-ledger 0 wins as usage-ledger, red.
  it("takes the newest recorded fact and names its source", async () => {
    const w = await world([
      orphan("g-run", { runs: [{ id: "run-a", body: { state: "settled", endedAt: 200 } }], activity: [100], usage: [0] }),
      orphan("g-empty"),
      orphan("g-usage", { usage: [50, 300] }),
      orphan("g-zero-only", { usage: [0] }),
      orphan("g-archived", { body: body({ status: "done", plan: { repoId: gone }, archived: { at: 400, actor: "human" } }) }),
    ]);
    const byId = new Map(readOrphanDetails(w.stateDir, w.projectsFile).orphans.map((group) => [group.groupId, group]));
    expect(byId.get("g-run")!.lastActivity).toEqual({ at: 200, source: "run-ended" });
    expect(byId.get("g-empty")!.lastActivity).toBeNull();
    // A pre-ledger row is applied_at 0 and is not activity; alone it must leave the group with no recorded activity.
    expect(byId.get("g-zero-only")!.lastActivity).toBeNull();
    expect(byId.get("g-usage")!.lastActivity).toEqual({ at: 300, source: "usage-ledger" });
    expect(byId.get("g-archived")!.lastActivity).toEqual({ at: 400, source: "archived" });
    expect(byId.get("g-archived")!.archived).toBe(true);
  });

  // Ties take the earlier source: activity before run-ended before usage-ledger before archived.
  it("breaks ties by source order", async () => {
    const w = await world([
      orphan("g-tie", { activity: [500], runs: [{ id: "run-b", body: { state: "settled", endedAt: 500 } }], usage: [500] }),
      orphan("g-end", { runs: [{ id: "run-c", body: { state: "settled", endedAt: 600 } }], usage: [600] }),
      // usage-ledger vs a valid archive mark at the same instant: usage-ledger comes first.
      orphan("g-usage-mark", { usage: [700], body: body({ status: "done", plan: { repoId: gone }, archived: { at: 700, actor: "human" } }) }),
    ]);
    const byId = new Map(readOrphanDetails(w.stateDir, w.projectsFile).orphans.map((group) => [group.groupId, group]));
    expect(byId.get("g-tie")!.lastActivity).toEqual({ at: 500, source: "activity" });
    expect(byId.get("g-end")!.lastActivity).toEqual({ at: 600, source: "run-ended" });
    expect(byId.get("g-usage-mark")!.lastActivity).toEqual({ at: 700, source: "usage-ledger" });
  });


});

describe("#670 Slot A: the CLI surface", () => {
  // Mutation: import a walker into the read path -> the source assertion below is red. (The report also carries no byte
  // field, which the details-tag test asserts.) This is the criterion's mechanism: a behavior spy cannot replace it,
  // because a walk that only runs on the details arm would slip past a default-arm assertion.
  it("the read path has no filesystem walker: only existsSync for the store and projects file", async () => {
    const source = readFileSync(new URL("../../src/control/orphans.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/directorySize|readdir|lstat|statSync|opendir|readFile\b/);
    expect(source).toMatch(/existsSync/);
    const w = await world([orphan("g1")]);
    const out = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    const code = await runOrphans(args({ controlStateDir: w.stateDir, json: true }), out.io);
    expect(code).toBe(0);
    expect(JSON.parse(out.out.join(""))).toMatchObject({ schema: "orca-cli-response-v1", status: 200, body: { schema: "orca-orphan-groups-v1" } });
  });

  // Mutation: emit the v1 tag for details, or walk the filesystem -> red.
  it("with --details emits the details tag, no byte field, and prints activity or 'never'", async () => {
    const w = await world([orphan("g1", { runs: [{ id: "run-a", body: { state: "settled", endedAt: 200 } }] }), orphan("g2")]);
    const before = [readFileSync(join(w.stateDir, "control.sqlite")), readFileSync(w.projectsFile)];
    const json = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    expect(await runOrphans(args({ controlStateDir: w.stateDir, json: true }, { details: true }), json.io)).toBe(0);
    const envelope = JSON.parse(json.out.join("")) as { schema: string; status: number; body: Record<string, unknown> };
    expect(envelope.schema).toBe("orca-cli-response-v1");
    expect(envelope.body.schema).toBe("orca-orphan-groups-details-v1");
    expect(JSON.stringify(envelope.body)).not.toMatch(/bytes|ownedBytes|freeable|reclaim/i);
    const text = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    expect(await runOrphans(args({ controlStateDir: w.stateDir }, { details: true }), text.io)).toBe(0);
    const printed = text.out.join("");
    expect(printed).toContain("g1");
    expect(printed).toContain("200 (run-ended)");
    expect(printed).toContain("never");
    expect(printed).toMatch(/read-only/);
    expect(readFileSync(join(w.stateDir, "control.sqlite")).equals(before[0]!)).toBe(true);
    expect(readFileSync(w.projectsFile).equals(before[1]!)).toBe(true);
  });

  it("accepts --details in the registry and still refuses --apply", async () => {
    const w = await world([orphan("g1")]);
    const out = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    expect(await runRegistered(["group", "orphans", "--details", "--control-state-dir", w.stateDir, "--json"], out.io)).toBe(0);
    const refused = ioFor({ ORCA_PROJECTS_FILE: w.projectsFile });
    expect(await runRegistered(["group", "orphans", "--apply", "--control-state-dir", w.stateDir, "--json"], refused.io)).toBe(1);
    expect(JSON.parse(refused.out.join(""))).toMatchObject({ body: { error: { code: "control-cli-argument-invalid" } } });
  });
});

describe("#670 Slot A: details text", () => {
  it("names the unplaceable groups and says the report is read-only", async () => {
    const w = await world([{ id: "g-null", body: "null" }, orphan("g1")]);
    const text = formatOrphanDetails(readOrphanDetails(w.stateDir, w.projectsFile));
    expect(text).toMatch(/read-only/);
    expect(text).toContain("g-null (body-not-an-object)");
  });
});
