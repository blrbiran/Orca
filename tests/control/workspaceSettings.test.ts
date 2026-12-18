import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { schemaVersion } from "../../src/control/migrations.js";
import { openControlStore } from "../../src/control/store.js";
import { applySetWorkspaceMode, type SetWorkspaceModeCommand } from "../../src/control/workspaceSettings.js";
import { readWorkspaceSetting } from "../../src/control/repositorySettingsRecord.js";
import { createAdmissionGate } from "../../src/control/admissionGate.js";
import { openTestStore } from "./fixtures/store.js";

// Execution driver spec §3.2 / criterion W1 (store half): a per-repository workspace mode under its
// own revision; no row means worktree.
const command = (commandId: string, expectedRevision: number, workspaceMode: "worktree" | "clone", repoId = "repo"): SetWorkspaceModeCommand => ({
  schema: "orca-raw-command-v1", commandId, expectedRevision, actorId: "human", verb: "set-workspace-mode",
  target: { kind: "repository", repoId }, payload: { workspaceMode },
});
const known = (repoId: string) => repoId === "repo";

describe("repository workspace mode (execution driver §3.2)", () => {
  it("reads worktree at revision 0 when nothing was ever set", async () => {
    const h = await openTestStore(); try {
      expect(readWorkspaceSetting(h.store, "repo")).toEqual({ workspaceMode: "worktree", revision: 0 });
    } finally { await h.dispose(); }
  });

  it("sets clone under the setting's own revision, with no projection, in the repository's ledger scope", async () => {
    const h = await openTestStore(); try {
      const result = applySetWorkspaceMode({ store: h.store, admissionGate: createAdmissionGate(), knownRepository: known }, command("mode-1", 0, "clone"));
      expect(result).toMatchObject({ schema: "orca-command-success-v1", verb: "set-workspace-mode", commandRevision: 1, projectionSeq: null, result: { kind: "workspace-mode-set", repoId: "repo", workspaceMode: "clone" } });
      expect(readWorkspaceSetting(h.store, "repo")).toEqual({ workspaceMode: "clone", revision: 1 });
      expect(h.store.db.prepare("SELECT group_id,scope_kind,scope_id FROM commands WHERE id='mode-1'").get()).toEqual({ group_id: "@repository:repo", scope_kind: "repository", scope_id: "repo" });
    } finally { await h.dispose(); }
  });

  it("refuses a stale revision by name and leaves the setting alone", async () => {
    const h = await openTestStore(); try {
      const deps = { store: h.store, knownRepository: known };
      applySetWorkspaceMode(deps, command("mode-1", 0, "clone"));
      const stale = applySetWorkspaceMode(deps, command("mode-2", 0, "worktree"));
      expect(stale).toEqual({ error: { code: "revision-conflict", message: "The command revision is stale.", commandRevision: 1, evidenceIds: [], retryable: false } });
      expect(readWorkspaceSetting(h.store, "repo")).toEqual({ workspaceMode: "clone", revision: 1 });
    } finally { await h.dispose(); }
  });

  it("refuses a repository this panel was not configured with, and writes no setting", async () => {
    const h = await openTestStore(); try {
      const refused = applySetWorkspaceMode({ store: h.store, knownRepository: known }, command("mode-x", 0, "clone", "elsewhere"));
      expect("error" in refused ? refused.error.code : "applied").toBe("control-target-not-allowed");
      expect(h.store.db.prepare("SELECT COUNT(*) AS n FROM repository_settings").get()!.n).toBe(0);
    } finally { await h.dispose(); }
  });

  it("refuses setting the mode a repository already has", async () => {
    const h = await openTestStore(); try {
      const refused = applySetWorkspaceMode({ store: h.store, knownRepository: known }, command("mode-same", 0, "worktree"));
      expect("error" in refused ? refused.error.code : "applied").toBe("no-op-command");
      expect(readWorkspaceSetting(h.store, "repo")).toEqual({ workspaceMode: "worktree", revision: 0 });
    } finally { await h.dispose(); }
  });

  it("replays a repeated command id without a second write", async () => {
    const h = await openTestStore(); try {
      const deps = { store: h.store, knownRepository: known };
      const first = applySetWorkspaceMode(deps, command("mode-1", 0, "clone"));
      expect(applySetWorkspaceMode(deps, command("mode-1", 0, "clone"))).toEqual(first);
      expect(readWorkspaceSetting(h.store, "repo")).toEqual({ workspaceMode: "clone", revision: 1 });
    } finally { await h.dispose(); }
  });

  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): a version 3 store
  // migrates through 4 to 5, gaining both the workspace settings table and the operator preferences table.
  it("migrates a version 3 store by adding the settings table", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "orca-migrate-4-")));
    try {
      const first = await openControlStore({ stateDir: join(root, "state") });
      first.db.exec("DROP TABLE repository_settings");
      first.db.exec("DROP TABLE agent_preferences");
      // N2 task 1: a pre-v7 store has no commands.client; the downgrade must drop it too, or the 6-to-7 step meets a column already there.
      first.db.exec("ALTER TABLE commands DROP COLUMN client");
      first.db.prepare("UPDATE meta SET value='3' WHERE key='schemaVersion'").run();
      first.close();
      const second = await openControlStore({ stateDir: join(root, "state") });
      // N1 plan DR5 (controller ruling PR-I8 under the human's standing instruction, 2026-10-02): the migration ends at the current version, which N1 made 6;
      // this criterion still encodes "a store from before this layer migrates to the current schema".
      expect(second.db.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()!.value).toBe(schemaVersion);
      expect(readWorkspaceSetting(second, "repo")).toEqual({ workspaceMode: "worktree", revision: 0 });
      expect(second.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_preferences'").get()).toEqual({ name: "agent_preferences" });
      second.close();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
