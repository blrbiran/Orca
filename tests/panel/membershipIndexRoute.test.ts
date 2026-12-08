import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { applySetOrchestrationSettings } from "../../src/control/orchestrationCommands.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { openControlStore } from "../../src/control/store.js";
import { createPanelServer, parsePanelArgs, type StartedPanel } from "../../src/panel/server.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness } from "./fixtures/controlPanel.js";
import { cleanupSocketPanels, overSocket, trackSocketPanel, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

/**
 * #644 / #646 (spec 2026-12-05-open-membership-cursor-safety-design.md): the SETTING has to reach the route through a
 * real boot, and a store changed behind the service's back must never be answered from a stale index.
 *
 * Two facts learned while writing this file, both worth keeping:
 *  · A spy on ONE store cannot witness the panel's branch -- the route answers on the panel's own connection. The spy
 *    therefore goes on `DatabaseSync.prototype.prepare`, which every connection shares.
 *  · A SQLite trigger is a DATABASE object, so a second raw connection's UPDATE *does* dirty the index. The earlier
 *    belief that a foreign write bypasses the triggers is wrong; what a foreign write bypasses is the projection
 *    JOURNAL, which is why the verified read is replacement-only.
 */
useSocketPanels();
afterEach(cleanupSocketPanels);

const h = createHarness();
const { seedZeroQuestion } = createOverviewFixtures(h);

/** Seeds, drains to ready, then stores the setting (or leaves it absent: on since #644 A0') -- all before the boot. */
async function prepared(stateDir: string, setting: boolean | "absent"): Promise<void> {
  const store = await openControlStore({ stateDir });
  try {
    seedZeroQuestion({ store }, "g-open");
    seedZeroQuestion({ store }, "g-later");
    for (let i = 0; i < 64 && advanceGroupMembership(store).kind !== "ready";) { /* bounded drain */ }
    if (setting !== "absent") applySetOrchestrationSettings({ store }, {
      schema: "orca-raw-command-v1", commandId: "membership-set", actorId: "human", expectedRevision: 0,
      verb: "set-orchestration-settings", target: { kind: "orchestration" },
      payload: { maxRunningGroups: 3, membershipIndex: setting },
    } as never);
  } finally { store.close(); }
}

async function bootPanel(stateDir: string, repo: string): Promise<StartedPanel> {
  const env = { ORCA_CONTROL_DIR: repo };
  const opts = parsePanelArgs(["--by", "tester", "--repo", `proj=${repo}`, "--control-state-dir", stateDir], env);
  return trackSocketPanel(await createPanelServer(opts, env));
}

/** A second connection, as a foreign writer: its UPDATE fires no trigger, so only the live scan can see the change. */
function archiveBehindTheService(stateDir: string, groupId: string): void {
  const other = new DatabaseSync(join(stateDir, "control.sqlite"));
  try { other.exec(`UPDATE groups SET body=json_set(body,'$.archived',json('{"at":1,"actor":"foreign"}')) WHERE id='${groupId}'`); }
  finally { other.close(); }
}

async function openGroups(panel: StartedPanel): Promise<{ groups: Array<{ groupId: string }> }> {
  const answer = await overSocket(panel.socketPath!, "GET", "/api/control/open-groups");
  expect(answer.status, answer.text).toBe(200);
  return JSON.parse(answer.text) as { groups: Array<{ groupId: string }> };
}

/** Every SQL the panel's own connection prepares, across all connections (trigger installation included). */
function preparedSQL(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const original = DatabaseSync.prototype.prepare;
  const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string, ...rest: never[]) {
    calls.push(String(sql));
    return (original as (this: DatabaseSync, sql: string, ...rest: never[]) => unknown).call(this, sql, ...rest);
  } as never);
  return { calls, restore: () => spy.mockRestore() };
}
const indexedRead = (calls: string[]): boolean => calls.some((sql) => /FROM\s+(?:main\.)?derived_group_membership\s+(?:AS\s+)?m\b/i.test(sql));

describe("the setting reaches the open-groups route through a real panel boot", () => {
  it("setting on: the route prepares the indexed read", async () => {
    const w = await workspace();
    await prepared(w.state, true);
    const panel = await bootPanel(w.state, w.repo);
    const seen = preparedSQL();
    try {
      const answer = await openGroups(panel);
      expect(answer.groups.map((group) => group.groupId)).toEqual(["g-later", "g-open"]);
      expect(indexedRead(seen.calls)).toBe(true);
    } finally { seen.restore(); }
  });

  // #644 A0' (master spec §9.9): a store that never set it boots with the indexed read.
  it("setting absent: the route prepares the indexed read", async () => {
    const w = await workspace();
    await prepared(w.state, "absent");
    const panel = await bootPanel(w.state, w.repo);
    const seen = preparedSQL();
    try {
      const answer = await openGroups(panel);
      expect(answer.groups.map((group) => group.groupId)).toEqual(["g-later", "g-open"]);
      expect(indexedRead(seen.calls)).toBe(true);
    } finally { seen.restore(); }
  });

  it("setting off: the route never prepares it, and the same answer comes from the live scan", async () => {
    const w = await workspace();
    await prepared(w.state, false);
    const panel = await bootPanel(w.state, w.repo);
    const seen = preparedSQL();
    try {
      const answer = await openGroups(panel);
      expect(answer.groups.map((group) => group.groupId)).toEqual(["g-later", "g-open"]);
      expect(indexedRead(seen.calls)).toBe(false);
    } finally { seen.restore(); }
  });

  it("a foreign write is never answered from a stale index -- either the live scan or a repaired index, never g-later", async () => {
    const w = await workspace();
    await prepared(w.state, true);
    const panel = await bootPanel(w.state, w.repo);
    archiveBehindTheService(w.state, "g-later");
    const seen = preparedSQL();
    try {
      // Two correct outcomes exist and both are asserted only by their shared property: the panel's pump may repair the
      // dirty key inside this window (then the index answers the REPAIRED facts) or the read may fall back to the live
      // scan; what may not happen is a stale answer that still lists the archived group. The deterministic
      // dirty -> fallback -> repair sequence, with no pump racing it, is `membershipIndexPump.test.ts`'s arm.
      const answer = await openGroups(panel);
      expect(answer.groups.map((group) => group.groupId)).toEqual(["g-open"]);
      if (indexedRead(seen.calls)) {
        // The panel holds the writer lock, so this reads through a plain connection rather than the store opener.
        const db = new DatabaseSync(join(w.state, "control.sqlite"));
        try {
          const facts = db.prepare("SELECT membership FROM derived_group_membership WHERE id='g-later'").get() as { membership?: unknown } | undefined;
          expect(String(facts?.membership)).not.toBe("open");
        } finally { db.close(); }
      }
    } finally { seen.restore(); }
  });
});

describe("the pump's own pass advances the index, so the wiring is exercised end to end", () => {
  it("one real pump pass over a store whose setting is on installs the projection; with the setting off it does not", async () => {
    const { createAdmissionGate } = await import("../../src/control/admissionGate.js");
    const { createOrchestrationPump } = await import("../../src/panel/orchestrationPump.js");
    const { WebControlService } = await import("../../src/control/webService.js");
    // A minimal service: the pass's other steps are allowed to be no-ops, this arm only cares that the membership step runs.
    const pass = async (stateDir: string, setting: boolean): Promise<string[]> => {
      const store = await openControlStore({ stateDir });
      try {
        seedZeroQuestion({ store }, "g-open");
        // Whatever else the pass calls may refuse on this fixture; the equality below is only about sqlite_master.
        const service = { systemDebugPass: async () => undefined, checksPass: async () => undefined, schedulesPass: async () => ({ crashes: [] }),
          autoConfirmUnlimitedPass: async () => ({ refused: [] }), autoStart: async () => undefined, autoResolveIntegrationConflicts: async () => undefined } as unknown as InstanceType<typeof WebControlService>;
        const { pump } = createOrchestrationPump({
          store, service, admissionGate: createAdmissionGate(), wakeHandlers: {}, getDriver: () => null, getFlow: () => null,
          flowProjects: () => [], startCorrectionExport: () => {}, startArtifactsSizing: () => {},
          membershipIndex: () => setting,
        });
        await pump().catch(() => undefined);
        return store.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'derived_group_membership%' ORDER BY name").all().map((row) => String(row.name));
      } finally { store.close(); }
    };
    expect(await pass((await workspace()).state, false)).toEqual([]);
    expect((await pass((await workspace()).state, true)).length).toBeGreaterThan(0);
  });
});
