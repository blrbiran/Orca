import { join } from "node:path";
import { expect, it } from "vitest";
import { createAdmissionGate } from "../../src/control/admissionGate.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { advanceGroupMembership } from "../../src/control/groupMembershipBackfill.js";
import { readVersion } from "../../src/control/planLibrary/store.js";
import { firedGroupId } from "../../src/control/schedules/model.js";
import { openControlStore, readOnlySnapshot, type ControlStore } from "../../src/control/store.js";
import { WebControlService } from "../../src/control/webService.js";
import { controlWorkspaceRoots } from "../../src/control/workspace.js";
import { readOpenGroupSummary } from "../../src/panel/controlViews.js";
import { createPanelFlow } from "../../src/panel/flowAssembly.js";
import { createOrchestrationPump } from "../../src/panel/orchestrationPump.js";
import { FIXTURE_AGENT_ID } from "../control/fixtures/agents.js";
import { webFixture } from "../control/fixtures/web.js";

const dirty = (store: ControlStore) => store.db.prepare("SELECT id FROM derived_group_membership_dirty ORDER BY id").all();
const facts = (store: ControlStore) => store.db.prepare("SELECT id,membership FROM derived_group_membership ORDER BY id").all();

it("repairs exactly the group created by a due schedule and keeps the same creation across a pump restart", async () => {
  let at = Date.UTC(2026, 9, 24, 10);
  const now = () => new Date(at);
  const slot = Date.UTC(2026, 9, 25, 9);
  const scheduleId = "sch-membership";
  const groupId = firedGroupId(scheduleId, slot);
  const commandId = `orca-auto-schedule-${scheduleId}-${slot}`;
  const h = await webFixture(undefined, [{ taskId: "a" }], {
    storeNow: () => at, tokenPolicy: "optional-v1", planAgents: { agent: { agent: FIXTURE_AGENT_ID } },
  });
  let store = h.store;
  const reopen = async () => {
    store.close();
    store = await openControlStore({ stateDir: h.store.stateDir, now: () => at });
  };
  const resolveRepository = () => join(h.root, "repo");
  // The pass reads the setting once, just before its membership turn (tester #671: off would remove the index), so the
  // dirty keys the pass's writers left are observed there, before its own turn repairs them.
  let beforeTurn: unknown[] | null = null;
  const panel = () => {
    const admissionGate = createAdmissionGate();
    const deps = { ...h.deps, store, admissionGate, now, resolveRepository, knownRepository: (id: string) => id === "repo" };
    const service = new WebControlService(deps);
    const driver = createExecutionDriver({
      store, admissionGate, now, resolveRepository, router: deps.profileRouter, roots: controlWorkspaceRoots(store.stateDir),
      ccloopBin: "/bin/false", agentsTablePath: join(h.root, "agents.json"), env: {},
    });
    const flow = createPanelFlow({
      store, admissionGate, env: {}, router: deps.profileRouter, port: deps.port, importDeps: deps,
      confirm: async () => { throw new Error("unexpected Flow child"); }, kick: () => driver.kick(),
    });
    const { pump } = createOrchestrationPump({
      store, service, admissionGate, wakeHandlers: {}, getDriver: () => driver, getFlow: () => flow,
      flowProjects: () => [], startCorrectionExport: () => {}, startArtifactsSizing: () => {},
      membershipIndex: () => { beforeTurn = dirty(store); return true; },
    });
    return { service, pump };
  };
  const identity = () => ({
    groups: store.db.prepare("SELECT id,revision,body FROM groups ORDER BY id").all(),
    fires: store.db.prepare("SELECT * FROM schedule_fires ORDER BY schedule_id,seq").all(),
    receipts: store.db.prepare("SELECT id,actor_id,verb,original_status,body_json FROM commands WHERE group_id=? ORDER BY id").all(groupId),
  });

  try {
    store.db.prepare("INSERT INTO usage_calendar(singleton,time_zone,week_start) VALUES (1,'UTC',1)").run();
    expect(advanceGroupMembership(store).kind).toBe("pending");
    expect(advanceGroupMembership(store).kind).toBe("ready");
    const sourceFact = { id: "g", membership: "open" };
    expect(facts(store)).toEqual([sourceFact]);
    expect(dirty(store)).toEqual([]);
    const { service, pump } = panel();
    const human = (id: string) => ({ schema: "orca-raw-command-v1" as const, commandId: id, actorId: "human", expectedRevision: 0 });
    const asOwner = <T>(id: string, action: () => T): T => withCommandContext(id, {
      client: "web", principal: "user:owner", personAuthority: true, attribution: { by: "owner", via: "web" },
    }, action);
    const libraryTarget = { kind: "plan-library" } as const;
    const saved = asOwner("save", () => service.planLibraryCommand({ ...human("save"), verb: "plan-library-save", target: libraryTarget,
      payload: { source: { kind: "group", groupId: "g" }, name: "Daily" } }));
    if (!("result" in saved) || saved.result.kind !== "plan-library-saved") throw new Error(JSON.stringify(saved));
    const { entryId, sha256 } = saved.result;
    expect(dirty(store), "library save").toEqual([]);

    const doc = readVersion(store, entryId, sha256)!.doc;
    const imported = asOwner("copy", () => service.planLibraryCommand({ ...human("copy"), verb: "plan-library-import", target: libraryTarget,
      payload: { projectId: "repo", name: "Spare copy", doc: JSON.parse(doc), provenance: { fileName: "daily.json", fileSha256: sha256, format: "orca-plan-v1" } } }));
    if (!("result" in imported) || imported.result.kind !== "plan-library-saved") throw new Error(JSON.stringify(imported));
    const spareId = imported.result.entryId;
    expect(dirty(store), "library import").toEqual([]);
    expect(asOwner("archive", () => service.planLibraryCommand({ ...human("archive"), verb: "plan-library-archive", target: libraryTarget,
      payload: { entryId: spareId } }))).toMatchObject({ result: { kind: "plan-library-archived", entryId: spareId } });
    expect(dirty(store), "library archive").toEqual([]);

    expect(asOwner("define", () => service.scheduleCommand({ ...human("define"), verb: "schedule-set", target: { kind: "schedule", scheduleId },
      payload: { projectId: "repo", name: "Daily", cron: "0 9 * * *", enabled: true,
        start: { kind: "group", entryId, sha256, tokenLimit: 5_000_000, integration: null } } }))).toMatchObject({ result: { scheduleId } });
    expect(dirty(store), "schedule definition").toEqual([]);
    expect(facts(store)).toEqual([sourceFact]);
    expect(identity().groups.map(row => row.id)).toEqual(["g"]);

    at = slot;
    await pump();
    await reopen();
    const committed = identity();
    expect(committed.fires).toEqual([expect.objectContaining({ schedule_id: scheduleId, slot, group_id: groupId, outcome: "waiting", reason: "limited" })]);
    expect(JSON.parse(String(committed.fires[0]!.body))).toMatchObject({ commandId });
    expect(committed.groups.map(row => row.id)).toEqual(["g", groupId].sort());
    const group = committed.groups.find(row => row.id === groupId)!;
    expect(JSON.parse(String(group.body))).toMatchObject({ origin: { kind: "schedule", scheduleId, slot } });
    expect(committed.receipts).toEqual([expect.objectContaining({ id: commandId, actor_id: "orca-auto", verb: "import-plan", original_status: 201 })]);
    expect(JSON.parse(String(committed.receipts[0]!.body_json))).toMatchObject({ commandId, commandRevision: group.revision, result: { kind: "imported", groupId } });
    expect(beforeTurn, "committed group import invalidates exactly its membership").toEqual([{ id: groupId }]);
    expect(dirty(store), "the pass's own turn repairs it").toEqual([]);

    expect(advanceGroupMembership(store).kind).toBe("ready");
    expect(facts(store)).toEqual([sourceFact, { id: groupId, membership: "open" }].sort((a, b) => a.id.localeCompare(b.id)));
    readOnlySnapshot(store, () => {
      const v1 = readOpenGroupSummary(store, "test", null, new Map());
      expect(v1.groupIds).toEqual(["g", groupId].sort());
      expect(readOpenGroupSummary(store, "test", null, new Map(), "verified-membership-snapshot")).toEqual(v1);
    });

    beforeTurn = null;
    await panel().pump();
    await reopen();
    expect(identity()).toEqual(committed);
    expect(beforeTurn, "a restarted pump creates nothing again").toEqual([]);
    expect(dirty(store)).toEqual([]);
    expect(h.accept).not.toHaveBeenCalled();
  } finally {
    store.close();
    await h.dispose();
  }
});
