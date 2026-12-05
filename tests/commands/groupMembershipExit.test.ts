import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runRegistered } from "../../src/commands/run.js";
import { groupMembershipObjects } from "../../src/control/groupMembershipSchema.js";
import { runTool } from "../../src/entry/mcp.js";
import { openTestStore } from "../control/fixtures/store.js";

async function run(stateDir: string, flags: string[] = [], env: NodeJS.ProcessEnv = {}, client = "cli") {
  let stdout = "", stderr = "";
  const code = await runRegistered(["control", "membership-exit", "--control-state-dir", stateDir, ...flags], {
    cwd: stateDir, env, client, stdinIsTTY: false, stdout: s => { stdout += s; }, stderr: s => { stderr += s; },
  });
  return { code, stdout, stderr };
}

const apply = ["--apply"];

describe("offline membership exit CLI", () => {
  it("never opens a fresh store for a missing target", async () => {
    const h = await openTestStore();
    try {
      const missing = join(h.root, "missing");
      expect(await run(missing, apply)).toMatchObject({ code: 1, stderr: expect.stringContaining("control-store-missing") });
      expect(existsSync(missing)).toBe(false);
      await mkdir(missing, { mode: 0o700 });
      expect(await run(missing, apply)).toMatchObject({ code: 1, stderr: expect.stringContaining("control-store-missing") });
      expect(existsSync(join(missing, "control.sqlite"))).toBe(false);
      expect(existsSync(join(missing, "service-lock"))).toBe(false);
    } finally { await h.dispose(); }
  });

  it("refuses a held lock and an older schema without rewriting the database", async () => {
    const h = await openTestStore();
    try {
      const { stateDir, db } = h.store;
      const path = join(stateDir, "control.sqlite");
      db.exec("UPDATE meta SET value='26' WHERE key='schemaVersion'");
      const bytes = readFileSync(path);
      expect(await run(stateDir, apply)).toMatchObject({ code: 1, stderr: expect.stringContaining("control-writer-active") });
      h.store.close();
      expect(await run(stateDir, apply)).toMatchObject({ code: 1, stderr: expect.stringContaining("control-schema-unsupported") });
      expect(readFileSync(path)).toEqual(bytes);
    } finally { await h.dispose(); }
  });

  it("refuses MCP, a dispatched run and an implicit target without changes", async () => {
    const h = await openTestStore();
    try {
      const { stateDir, db } = h.store;
      for (const o of groupMembershipObjects) db.exec(o.sql);
      h.store.close();
      const path = join(stateDir, "control.sqlite");
      const bytes = readFileSync(path);
      const mcp = await runTool({ args: ["control", "membership-exit", "--apply"] }, { client: "mcp:fixture", stateDirFlag: stateDir, env: {} });
      expect(mcp).toMatchObject({ isError: true, text: expect.stringContaining("membership-exit-local-only") });
      expect(await run(stateDir, apply, { ORCA_DISPATCHED_RUN: "fixture-run" })).toMatchObject({ code: 1, stderr: expect.stringContaining("membership-exit-local-only") });
      const messages: string[] = [];
      expect(await runRegistered(["control", "membership-exit", "--apply"], {
        cwd: h.root, env: { ORCA_CONTROL_DIR: stateDir }, stdinIsTTY: false,
        stdout: s => messages.push(s), stderr: s => messages.push(s),
      })).toBe(1);
      expect(messages.join("")).toContain("pass --control-state-dir explicitly");
      expect(readFileSync(path)).toEqual(bytes);
      expect(existsSync(join(stateDir, "service-lock"))).toBe(false);
    } finally { await h.dispose(); }
  });

  it("refuses a WAL store before SQLite can reopen it", async () => {
    const h = await openTestStore();
    try {
      const { stateDir, db } = h.store;
      const path = join(stateDir, "control.sqlite");
      db.exec("PRAGMA journal_mode=WAL");
      h.store.close();
      const bytes = readFileSync(path);
      expect(bytes[18]).toBe(2);
      expect(await run(stateDir)).toMatchObject({ code: 1, stderr: expect.stringContaining("rollback-journal database") });
      expect(await run(stateDir, apply)).toMatchObject({ code: 1, stderr: expect.stringContaining("rollback-journal database") });
      expect(readFileSync(path)).toEqual(bytes);
      expect(existsSync(`${path}-wal`)).toBe(false);
      expect(existsSync(`${path}-shm`)).toBe(false);
    } finally { await h.dispose(); }
  });

  it("previews without rewriting, applies only the membership schema, and leaves staging untouched", async () => {
    const h = await openTestStore();
    try {
      const { stateDir, db } = h.store;
      for (const o of groupMembershipObjects) db.exec(o.sql);
      const stagingDir = join(stateDir, "staging");
      await mkdir(stagingDir, { mode: 0o700 });
      const staging = join(stagingDir, "stage-witness");
      await writeFile(staging, "left by publication", { mode: 0o600, flag: "wx" });
      const path = join(stateDir, "control.sqlite");
      h.store.close();
      const bytes = readFileSync(path);
      const preview = await run(stateDir, ["--json"]);
      expect(preview).toMatchObject({ code: 0 });
      expect(JSON.parse(preview.stdout).body).toEqual({ schema: "orca-membership-exit-v1", dryRun: true, objects: groupMembershipObjects.map(o => o.name) });
      expect(readFileSync(path)).toEqual(bytes);
      expect(await run(stateDir, apply)).toMatchObject({ code: 0, stdout: expect.stringContaining("derived_group_membership") });
      const after = readFileSync(path);
      expect(after.equals(bytes)).toBe(false);
      expect(await run(stateDir, apply)).toMatchObject({ code: 0, stdout: expect.stringContaining("nothing to remove") });
      expect(readFileSync(path)).toEqual(after);
      expect(existsSync(staging)).toBe(true);
    } finally { await h.dispose(); }
  });
});
