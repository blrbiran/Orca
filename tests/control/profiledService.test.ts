import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { claimWork, readRun } from "../../src/control/budget.js";
import { hashPayload, putWork, setGroupStopped } from "../../src/control/commands.js";
import type { ExecutionPort, StartEnvelope } from "../../src/control/executionPort.js";
import { createExecutionProfileRouter, legacyProfileHash, resolveProfile } from "../../src/control/profiles.js";
import { ControlService, type ExecutionProfileSelection } from "../../src/control/service.js";
import type { ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import { collectControlled } from "../../src/control/schedulerBridge.js";
import { getGroup } from "../../src/control/queries.js";
// Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
import { amount, caps, openTestStore, resolvedAs, seedBudgetCase } from "./fixtures/store.js";
import { candidateCase } from "./fixtures/candidate.js";
import { commitCandidate } from "../../src/control/checkpoints.js";

const digest = (byte: string) => byte.repeat(64);
const latch = () => { let release!: () => void; const promise = new Promise<void>((resolve) => { release = resolve; }); return { promise, release }; };

function profileSnapshot(): ExecutionProfileSnapshotV1 {
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): profile v2 (spec §6.5): no adapter identity
  // fields; every declared capability and resolved hash these criteria depend on is the same.
  return {
    schema: "orca-execution-profile-snapshot-v2",
    profile: {
      profileId: "worker", allowedWorkKinds: ["task"], contextTokenizer: null,
      workMaxOutputTokens: 4096,
      capabilities: {
        usageObservation: "realtime", budgetEnforcement: "bounded", contextObservation: "unavailable",
        handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null,
        requestBoundProof: {
          scheme: "adapter-request-bound-v1", version: "1", workDimensions: ["tokens"],
          handoffDimensions: ["activeMs"], evidenceKind: "request-bound-v1",
        },
      },
      estimatorPreflight: null,
    },
    resolved: { proofDocumentContentHashes: [digest("c")], tokenizerArtifactHashes: [], secretValueHashes: [] },
  };
}

function handoffSnapshot(): ExecutionProfileSnapshotV1 {
  const value = profileSnapshot();
  value.profile.profileId = "handoff";
  value.profile.allowedWorkKinds = ["handoff"];
  value.profile.workMaxOutputTokens = null;
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the handoff profile's other profileHash comes from a
  // different proof hash (v2 has no adapter implementation hash).
  value.resolved.proofDocumentContentHashes = [digest("d")];
  return value;
}

function capableProbe() {
  return structuredClone(profileSnapshot().profile.capabilities);
}

// Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"; fix round 1): the port's one
// capability question is resolveAgent (capabilities protocol 3, spec §4.6), asked both by the router's probe and by the
// service's own check (and the dispatch gate). Before, those were two methods -- probeProfileCapabilities answered
// `view` and capabilities() answered the capable `caps` -- so a degraded `view` could only be refused by the router's
// observed-profile branch. To keep that, `probing(view)` answers `view` only while the router is probing (serviceWith
// wraps the router and raises `routerProbing`), and the capable `caps` to every direct call.
let routerProbing = 0;
const probing = (view: () => ReturnType<typeof capableProbe> | Promise<ReturnType<typeof capableProbe>>): Pick<ExecutionPort, "resolveAgent"> => ({
  resolveAgent: async (partial) => resolvedAs(routerProbing > 0 ? await view() : caps, partial),
});

function port(overrides: Partial<ExecutionPort> = {}): ExecutionPort {
  return {
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
    ...probing(() => capableProbe()),
    listAgents: async () => ({ installations: [] }),
    readEvidence: async () => Buffer.alloc(0),
    accept: async (input) => ({ kind: "accepted", executionId: `execution-${input.claim.runId}`, configHash: input.claim.configHash }),
    inspect: async () => ({ kind: "unknown" }),
    requestHandoff: async (_input, request) => ({ kind: "unknown", requestId: request.requestId }),
    collect: async () => ({ events: [], candidate: null, terminal: null }),
    ...overrides,
  };
}

function serviceWith(store: Awaited<ReturnType<typeof openTestStore>>["store"], selected: ExecutionPort, fallback = port(), handoffPort = port(), legacy = false) {
  const frozen = resolveProfile(profileSnapshot(), selected);
  const handoff = resolveProfile(handoffSnapshot(), handoffPort);
  // #381 review I2: `legacy` gives the router the aliases a panel start records for both files' whole-snapshot hashes.
  const aliases = legacy ? new Map([[legacyProfileHash(profileSnapshot()), frozen.profileHash], [legacyProfileHash(handoffSnapshot()), handoff.profileHash]]) : undefined;
  const real = createExecutionProfileRouter([frozen, handoff], aliases === undefined ? {} : { aliases });
  // Marks the port calls made from inside the router's probe (see `probing`); every other method is the router's own.
  const router: typeof real = Object.freeze({ ...real, probe: async (profile: Parameters<typeof real.probe>[0], agent: Parameters<typeof real.probe>[1]) => { routerProbing += 1; try { return await real.probe(profile, agent); } finally { routerProbing -= 1; } } });
  const selection: ExecutionProfileSelection = { workKind: "task", profileId: "worker", profileHash: frozen.profileHash };
  const handoffSelection: ExecutionProfileSelection = { workKind: "handoff", profileId: "handoff", profileHash: handoff.profileHash };
  return { service: new ControlService(store, fallback, { profileRouter: router, reconcileGrant: { work: amount(7, 500, 1, 1), handoff: amount(2, 50, 0, 0) } }), selection, handoffSelection, frozen };
}

function envelope(claim: Awaited<ReturnType<ControlService["claimProfiled"]>>, contract: unknown, root: string): StartEnvelope {
  // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
  // Human ruling S6 (2026-09-27, session f341f05f): envelopes are protocol 3, work tagged as a loop (single-call estimate spec §4.1); what the criterion encodes is unchanged.
  return { protocol: 3, claim, contractHash: hashPayload(contract), inputCheckpoint: null, work: { kind: "loop", contract, targetRepo: root, base: "HEAD", sourceDir: `${root}/${claim.runId}` } };
}

describe("profiled service execution", () => {
  it("rejects stale, missing, and unavailable profiles before claim state or provider invocation", async () => {
    for (const mode of ["stale", "missing", "unavailable"] as const) {
      const h = await openTestStore();
      try {
        seedBudgetCase(h.store);
        let accepts = 0;
        const selected = port({
          // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"; fix round 1): the degraded view is what the router's probe observes, while the service's direct check still answers capable -- so only the observed-profile branch of profiledCapabilities can refuse, as before.
          ...probing(() => mode === "unavailable" ? { ...capableProbe(), handoffControl: "unavailable" } : capableProbe()),
          accept: async () => { accepts += 1; return { kind: "unknown" }; },
        });
        const { service, selection, handoffSelection } = serviceWith(h.store, selected);
        const attempted = mode === "stale" ? { ...selection, profileHash: digest("0") }
          : mode === "missing" ? { ...selection, profileId: "gone" }
          : selection;
        await expect(service.claimProfiled("g1", "T1", attempted, handoffSelection)).rejects.toThrow(mode === "unavailable" ? "control-capability-unsupported" : "profile-changed");
        expect(h.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(0);
        expect(accepts).toBe(0);
      } finally { await h.dispose(); }
    }
  });

  it("persists the binding and starts only through the selected profile port", async () => {
    const h = await openTestStore();
    try {
      const seeded = seedBudgetCase(h.store);
      let selectedAccepts = 0;
      const selected = port({ accept: async (input) => { selectedAccepts += 1; return { kind: "accepted", executionId: "selected", configHash: input.claim.configHash }; } });
      const fallback = port({ accept: async () => { throw new Error("fallback-provider-called"); } });
      const { service, selection, handoffSelection } = serviceWith(h.store, selected, fallback);
      const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
      expect(readRun(h.store, claim.runId).executionProfile).toEqual(selection);
      expect(readRun(h.store, claim.runId).handoffProfile).toEqual(handoffSelection);
      await expect(service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root))).resolves.toMatchObject({ executionId: "selected" });
      expect(selectedAccepts).toBe(1);
    } finally { await h.dispose(); }
  });

  it("freshly rejects stale, missing, and unavailable profiles at start without invoking a provider", async () => {
    for (const mode of ["stale", "missing", "unavailable"] as const) {
      const h = await openTestStore();
      try {
        const seeded = seedBudgetCase(h.store);
        let available = true, accepts = 0;
        const selected = port({
          // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"; fix round 1): the degraded view is what the router's probe observes, while the service's direct check still answers capable -- so only the observed-profile branch of profiledCapabilities can refuse, as before.
          ...probing(() => available ? capableProbe() : { ...capableProbe(), handoffControl: "unavailable" }),
          accept: async () => { accepts += 1; return { kind: "unknown" }; },
        });
        const { service, selection, handoffSelection } = serviceWith(h.store, selected);
        const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
        available = false;
        const attempted = mode === "stale" ? { ...selection, profileHash: digest("0") }
          : mode === "missing" ? { ...selection, profileId: "gone" }
          : selection;
        await expect(service.startProfiled(attempted, envelope(claim, seeded.w1.contract, h.root)))
          .rejects.toThrow(mode === "unavailable" ? "control-capability-unsupported" : "profile-changed");
        expect(accepts).toBe(0);
        expect(readRun(h.store, claim.runId).state).toBe("claimed");
        expect(h.store.db.prepare("SELECT id FROM outbox WHERE id=?").get(`start:${claim.runId}`)).toBeUndefined();
      } finally { await h.dispose(); }
    }
  });

  // T7 fix round 2 (agent selection spec §6.4): on the PROFILED path (the run holds execution and handoff bindings),
  // a handoff request probes the handoff profile with the handed-off run's own frozen selection -- not a default.
  it("probes the handoff profile with the handed-off run's frozen selection on the profiled handoff path", async () => {
    const h = await openTestStore();
    try {
      const seeded = seedBudgetCase(h.store);
      const askedWork: unknown[] = [], askedHandoff: unknown[] = [];
      const record = (into: unknown[]) => async (partial: Parameters<ExecutionPort["resolveAgent"]>[0]) => { into.push(structuredClone(partial)); return resolvedAs(capableProbe(), partial); };
      const selected = port({ resolveAgent: record(askedWork), accept: async (input) => ({ kind: "accepted", executionId: "e1", configHash: input.claim.configHash }) });
      const bytes = Buffer.from("handoff usage"), source = { artifactId: "selected-handoff-usage", hash: createHash("sha256").update(bytes).digest("hex") };
      let lostResponse = true;
      const handoffPort = port({ resolveAgent: record(askedHandoff),
        requestHandoff: async (_input, request) => {
          if (lostResponse) throw new Error("lost-response");
          return { kind: "latched", requestId: request.requestId };
        },
        readEvidence: async () => { throw new Error("unexpected standalone read"); },
        collectWithEvidence: async (input, _afterSeq, allowScoped) => {
          expect(allowScoped).toBe(false);
          return { report: { events: [{ runId: input.claim.runId, generation: input.claim.generation, eventSeq: 1, bucket: "handoff", cumulative: amount(1, 1, 0, 0), source }], candidate: null, terminal: null }, readEvidence: async () => bytes };
        },
      });
      const { service, selection, handoffSelection } = serviceWith(h.store, selected, port(), handoffPort);
      const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
      await service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root));
      putWork(h.store, "g1", { ...seeded.w1, workItemId: "handoff-T1", kind: "handoff", parentRunId: claim.runId, grant: { work: amount(0, 0, 0, 0), handoff: seeded.w1.grant.handoff } }, { commandId: "register-handoff", expectedRevision: Number(h.store.db.prepare("SELECT revision FROM groups WHERE id='g1'").get()!.revision), by: "service" });
      askedHandoff.length = 0;
      await expect(service.requestHandoff("g1", claim.runId, { requestId: "r1", reason: "context", deadlineAt: "2030-01-01T00:00:00Z" })).rejects.toThrow("handoff-outcome-unknown");
      const frozen = readRun(h.store, claim.runId).agent;
      expect(readRun(h.store, claim.runId).handoffProfile).toEqual(handoffSelection);
      expect(askedHandoff.length).toBeGreaterThanOrEqual(2);
      expect(askedHandoff.every((partial) => JSON.stringify(partial) === JSON.stringify(frozen))).toBe(true);
      lostResponse = false;
      await service.requestHandoff("g1", claim.runId, { requestId: "r1", reason: "context", deadlineAt: "2030-01-01T00:00:00Z" });
      const { readArtifact } = await import("../../src/control/archive.js");
      expect(await readArtifact(h.store, source)).toEqual(bytes);
      expect(readRun(h.store, claim.runId).highWater).toBe(1);
    } finally { await h.dispose(); }
  });

  // T7 fix round 2: on the PROFILED path a continuation probes both its predecessor's execution and handoff profiles
  // with the predecessor's own frozen selection (two separate call sites, each pinned).
  it("probes both profiles with the predecessor's frozen selection on the profiled continuation path", async () => {
    const h = await candidateCase();
    try {
      await commitCandidate(h.store, h.candidate);
      const askedWork: unknown[] = [], askedHandoff: unknown[] = [];
      const record = (into: unknown[]) => async (partial: Parameters<ExecutionPort["resolveAgent"]>[0]) => { into.push(structuredClone(partial)); return resolvedAs(capableProbe(), partial); };
      const { service, selection, handoffSelection } = serviceWith(h.store, port({ resolveAgent: record(askedWork) }), port(), port({ resolveAgent: record(askedHandoff) }));
      const predecessor = readRun(h.store, h.claim.runId);
      predecessor.executionProfile = selection; predecessor.handoffProfile = handoffSelection;
      h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(predecessor), h.claim.runId);
      await service.continueTask("g1", "T1", { commandId: "continue", expectedRevision: 3 }).catch(() => undefined);
      const frozen = readRun(h.store, h.claim.runId).agent;
      expect(frozen).toEqual({ agent: "codex", model: "fixture-model", contextWindow: "agent-default" });
      expect(askedWork.length).toBeGreaterThanOrEqual(1);
      expect(askedHandoff.length).toBeGreaterThanOrEqual(1);
      for (const partial of [...askedWork, ...askedHandoff]) expect(partial).toEqual(frozen);
    } finally { await h.dispose(); }
  });

  // T7 fix round 1 (agent selection spec §6.4): reconciling an unknown start re-probes the run's own frozen selection
  // (run.agent), through the router and the service's direct check alike -- never a default or a partial.
  it("re-probes the run's own frozen selection before reconciling an unknown start", async () => {
    const h = await openTestStore();
    try {
      const seeded = seedBudgetCase(h.store);
      const asked: unknown[] = [];
      const selected = port({
        resolveAgent: async (partial) => { asked.push(structuredClone(partial)); return resolvedAs(capableProbe(), partial); },
        accept: async () => { throw new Error("lost-start-response"); },
        inspect: async () => ({ kind: "absent" }),
      });
      const { service, selection, handoffSelection } = serviceWith(h.store, selected);
      const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
      await expect(service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root))).rejects.toThrow("start-outcome-unknown");
      asked.length = 0;
      await Promise.resolve().then(() => service.reconcileStartForRun(claim.runId)).catch(() => undefined);
      const frozen = readRun(h.store, claim.runId).agent;
      expect(frozen).toEqual({ agent: "codex", model: "fixture-model", contextWindow: "agent-default" });
      expect(asked.length).toBeGreaterThanOrEqual(2);
      expect(asked.every((partial) => JSON.stringify(partial) === JSON.stringify(frozen))).toBe(true);
    } finally { await h.dispose(); }
  });

  it("freshly validates the persisted profile before reconciling an unknown start", async () => {
    for (const mode of ["stale", "missing", "unavailable"] as const) {
      const h = await openTestStore();
      try {
        const seeded = seedBudgetCase(h.store);
        let available = true, accepts = 0;
        const selected = port({
          // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"; fix round 1): the degraded view is what the router's probe observes, while the service's direct check still answers capable -- so only the observed-profile branch of profiledCapabilities can refuse, as before.
          ...probing(() => available ? capableProbe() : { ...capableProbe(), handoffControl: "unavailable" }),
          accept: async () => { accepts += 1; throw new Error("lost-start-response"); },
          inspect: async () => ({ kind: "absent" }),
        });
        const { service, selection, handoffSelection } = serviceWith(h.store, selected);
        const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
        await expect(service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root))).rejects.toThrow("start-outcome-unknown");
        available = false;
        if (mode !== "unavailable") {
          const run = readRun(h.store, claim.runId);
          run.executionProfile = { ...selection, ...(mode === "stale" ? { profileHash: digest("0") } : { profileId: "gone" }) };
          h.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(run), claim.runId);
        }
        await expect(Promise.resolve().then(() => service.reconcileStartForRun(claim.runId))).rejects.toThrow(mode === "unavailable" ? "control-capability-unsupported" : "profile-changed");
        expect(accepts).toBe(1);
        expect(readRun(h.store, claim.runId).state).toBe("unknown");
        expect(h.store.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind='start'").get()?.n).toBe(1);
      } finally { await h.dispose(); }
    }
  });

  it("rejects strict profiles whose matching proof omits the tokens work dimension", async () => {
    for (const workDimensions of [[], ["activeMs"]] as Array<Array<"tokens" | "activeMs">>) {
      const h = await openTestStore();
      try {
        seedBudgetCase(h.store);
        const workerSnapshot = profileSnapshot();
        workerSnapshot.profile.capabilities.requestBoundProof!.workDimensions = workDimensions;
        // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
        const selected = port({ ...probing(() => structuredClone(workerSnapshot.profile.capabilities)) });
        const worker = resolveProfile(workerSnapshot, selected), handoff = resolveProfile(handoffSnapshot(), port());
        const router = createExecutionProfileRouter([worker, handoff]);
        const service = new ControlService(h.store, port(), { profileRouter: router });
        const workerSelection = { workKind: "task" as const, profileId: "worker", profileHash: worker.profileHash };
        const handoffSelection = { workKind: "handoff" as const, profileId: "handoff", profileHash: handoff.profileHash };
        await expect(service.claimProfiled("g1", "T1", workerSelection, handoffSelection)).rejects.toThrow("control-capability-unsupported");
        expect(h.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(0);
      } finally { await h.dispose(); }
    }
  });

  it("rejects a task-only profile where a separate handoff profile is required", async () => {
    const h = await openTestStore();
    try {
      seedBudgetCase(h.store);
      const worker = resolveProfile(profileSnapshot(), port()), router = createExecutionProfileRouter([worker]);
      const service = new ControlService(h.store, port(), { profileRouter: router });
      const selection = { workKind: "task" as const, profileId: "worker", profileHash: worker.profileHash };
      await expect(service.claimProfiled("g1", "T1", selection, selection)).rejects.toThrow("profile-changed");
      expect(h.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(0);
    } finally { await h.dispose(); }
  });

  it("lets drain pass a hanging claim probe, then rejects its writer", async () => {
    const h = await openTestStore();
    const entered = latch(), resume = latch();
    try {
      seedBudgetCase(h.store);
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
      const { service, selection, handoffSelection } = serviceWith(h.store, port({ ...probing(async () => { entered.release(); await resume.promise; return capableProbe(); }) }));
      const claim = service.claimProfiled("g1", "T1", selection, handoffSelection);
      await entered.promise;
      await service.admissionGate.beginDrain().beforeWriterTransaction;
      resume.release();
      await expect(claim).rejects.toThrow("panel-draining");
      expect(h.store.db.prepare("SELECT count(*) AS n FROM runs").get()?.n).toBe(0);
    } finally { resume.release(); await h.dispose(); }
  });

  it("lets drain pass a hanging reconcile probe, then rejects its writer", async () => {
    const h = await openTestStore();
    const entered = latch(), resume = latch();
    try {
      seedBudgetCase(h.store);
      // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): adapted to the agent selection wire -- the ExecutionPort surface is resolveAgent/listAgents, claims and work items carry a frozen `agent`, envelopes are protocol 2, the reconcile table is `agentsTablePath`; what the criterion encodes is unchanged.
      const { service, selection, handoffSelection } = serviceWith(h.store, port({ ...probing(async () => { entered.release(); await resume.promise; return capableProbe(); }) }));
      const reconcile = service.reconcileBudgetProfiled("g1", "T1", selection, handoffSelection);
      await entered.promise;
      await service.admissionGate.beginDrain().beforeWriterTransaction;
      resume.release();
      await expect(reconcile).rejects.toThrow("panel-draining");
      expect(h.store.db.prepare("SELECT id FROM work_items WHERE group_id=? AND id=?").get("g1", "reconcile-T1")).toBeUndefined();
    } finally { resume.release(); await h.dispose(); }
  });

  it("lets drain pass a hanging start call and forbids its post-I/O status write", async () => {
    const h = await openTestStore();
    const entered = latch(), resume = latch();
    try {
      const seeded = seedBudgetCase(h.store);
      const selected = port({ accept: async (input) => { entered.release(); await resume.promise; return { kind: "accepted", executionId: "late", configHash: input.claim.configHash }; } });
      const { service, selection, handoffSelection } = serviceWith(h.store, selected);
      const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
      const start = service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root));
      await entered.promise;
      await service.admissionGate.beginDrain().beforeWriterTransaction;
      resume.release();
      await expect(start).rejects.toThrow("panel-draining");
      expect(readRun(h.store, claim.runId).state).toBe("starting");
    } finally { resume.release(); await h.dispose(); }
  });

  it("lets drain pass hanging evidence I/O and rejects every later evidence writer", async () => {
    const h = await openTestStore();
    const entered = latch(), resume = latch();
    try {
      const seeded = seedBudgetCase(h.store);
      const bytes = Buffer.from("usage");
      const source = { artifactId: "late-usage", hash: createHash("sha256").update(bytes).digest("hex") };
      const selected = port({
        collect: async (input) => ({ events: [{ runId: input.claim.runId, generation: 1, eventSeq: 1, bucket: "work", cumulative: amount(1, 1, 1, 1), source }], candidate: null, terminal: null }),
        readEvidence: async () => { entered.release(); await resume.promise; return bytes; },
      });
      const { service, selection, handoffSelection } = serviceWith(h.store, selected);
      const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
      await service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root));
      const collect = collectControlled(service, claim.runId);
      await entered.promise;
      await service.admissionGate.beginDrain().beforeWriterTransaction;
      resume.release();
      await expect(collect).rejects.toThrow("panel-draining");
      expect(h.store.db.prepare("SELECT count(*) AS n FROM artifacts").get()?.n).toBe(0);
      expect(readRun(h.store, claim.runId).highWater).toBe(0);
    } finally { resume.release(); await h.dispose(); }
  });

  it("lets drain pass a hanging handoff call and rejects its later evidence writer", async () => {
    const h = await openTestStore();
    const entered = latch(), resume = latch();
    try {
      const seeded = seedBudgetCase(h.store), bytes = Buffer.from("handoff-usage");
      const source = { artifactId: "late-handoff-usage", hash: createHash("sha256").update(bytes).digest("hex") };
      let workerHandoffs = 0, selectedHandoffs = 0;
      const selected = port({ requestHandoff: async (_input, request) => { workerHandoffs += 1; entered.release(); await resume.promise; return { kind: "latched", requestId: request.requestId }; } });
      const handoffPort = port({
        requestHandoff: async (_input, request) => { selectedHandoffs += 1; entered.release(); await resume.promise; return { kind: "latched", requestId: request.requestId }; },
        collect: async (input) => ({ events: [{ runId: input.claim.runId, generation: 1, eventSeq: 1, bucket: "handoff", cumulative: amount(1, 1, 0, 0), source }], candidate: null, terminal: null }),
        readEvidence: async () => bytes,
      });
      const { service, selection, handoffSelection } = serviceWith(h.store, selected, port(), handoffPort);
      const claim = await service.claimProfiled("g1", "T1", selection, handoffSelection);
      await service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root));
      const group = getGroup(h.store, "g1");
      putWork(h.store, "g1", { ...seeded.w1, workItemId: "handoff-T1", kind: "handoff", parentRunId: claim.runId, grant: { work: amount(0, 0, 0, 0), handoff: seeded.w1.grant.handoff } }, { commandId: "register-profiled-handoff", expectedRevision: group.revision, by: "test" });
      const handoff = service.requestHandoff("g1", claim.runId, { requestId: "profiled-handoff", reason: "human", deadlineAt: "2030-01-01T00:00:00Z" });
      await entered.promise;
      await service.admissionGate.beginDrain().beforeWriterTransaction;
      resume.release();
      await expect(handoff).rejects.toThrow("panel-draining");
      expect(h.store.db.prepare("SELECT count(*) AS n FROM artifacts").get()?.n).toBe(0);
      expect(readRun(h.store, claim.runId).highWater).toBe(0);
      expect(h.store.db.prepare("SELECT delivered FROM outbox WHERE id=?").get(`handoff-request:${claim.runId}`)?.delivered).toBe(0);
      expect(workerHandoffs).toBe(0);
      expect(selectedHandoffs).toBe(1);
    } finally { resume.release(); await h.dispose(); }
  });

  it("releases admission after reconcile and claim exceptions", async () => {
    const h = await openTestStore();
    try {
      seedBudgetCase(h.store);
      const { service, selection, handoffSelection } = serviceWith(h.store, port());
      const group = getGroup(h.store, "g1");
      setGroupStopped(h.store, "g1", true, { commandId: "stop-profiled", expectedRevision: group.revision, by: "test" });
      await expect(service.claimProfiled("g1", "T1", selection, handoffSelection)).rejects.toThrow("group-stopped");
      await expect(service.reconcileBudgetProfiled("g1", "T1", selection, handoffSelection)).rejects.toThrow("group-stopped");
      await service.admissionGate.beginDrain().beforeWriterTransaction;
    } finally { await h.dispose(); }
  });
});

// #381 review I2 (session 3ba26002): the legacy service's binding checks (service.ts sameProfile at the re-claim, the
// reconcile re-entry and the start) compare a run's frozen hash with the caller's through the router's aliases, so a run
// claimed under a file's legacy hash is the same binding as the file's current hash.
describe("a run bound under a legacy profile hash (#381 review I2)", () => {
  it("is re-claimed, re-reconciled and started under the current hash", async () => {
    const h = await openTestStore();
    try {
      const seeded = seedBudgetCase(h.store);
      const { service, selection, handoffSelection } = serviceWith(h.store, port(), port(), port(), true);
      const legacy = { ...selection, profileHash: legacyProfileHash(profileSnapshot()) };
      const legacyHandoff = { ...handoffSelection, profileHash: legacyProfileHash(handoffSnapshot()) };
      const claim = await service.claimProfiled("g1", "T1", legacy, legacyHandoff);
      expect(readRun(h.store, claim.runId).executionProfile).toEqual(legacy);
      // mutation: drop the aliases from the re-claim check (service.ts claimWithCapabilities) -> profile-changed
      expect((await service.claimProfiled("g1", "T1", selection, handoffSelection)).runId).toBe(claim.runId);
      // mutation: drop the aliases from the start check (service.ts startProfiled) -> profile-changed
      await expect(service.startProfiled(selection, envelope(claim, seeded.w1.contract, h.root))).resolves.toMatchObject({ executionId: `execution-${claim.runId}` });
      await service.reconcileBudgetProfiled("g1", "T1", legacy, legacyHandoff);
      // mutation: drop the aliases from the reconcile re-entry check (service.ts reconcileWithCapabilities) -> profile-changed
      await expect(service.reconcileBudgetProfiled("g1", "T1", selection, handoffSelection)).resolves.toMatchObject({ maxAttempts: 1 });
    } finally { await h.dispose(); }
  });
});
