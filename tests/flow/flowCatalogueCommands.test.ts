import { expect, it, vi } from "vitest";
import { createAdmissionGate } from "../../src/control/admissionGate.js";
import { orchestrationRevision, writeOrchestrationSettings } from "../../src/control/orchestration.js";
import { advanceRun } from "../../src/flow/kernel.js";
import { createOrchestrationPump } from "../../src/panel/orchestrationPump.js";
import { applyFlowCommand, type FlowCommand } from "../../src/flow/flowCommands.js";
import { acceptMessage } from "../../src/flow/messages.js";
import { getFlowRun, listEffects, listMessages } from "../../src/flow/store.js";
import { FlowCatalogueUnavailable } from "../../src/flow/refusal.js";
import { withDirLock } from "../../src/flow/vault/dirLock.js";
import { fakeChildPort } from "./fixtures/childPort.js";
import { flowWorld } from "./fixtures/flowWorld.js";

const CATALOGUE = [{ agent: "codex", model: "current", tier: "high" as const }];
const OUTAGE = "the agents could not be listed: peer offline";

async function workWorld(options: { role?: boolean; effect?: boolean } = {}) {
  const { role, effect } = options;
  const children = fakeChildPort();
  const world = await flowWorld({ one: {
    yaml: `format: orca-flow-v1
id: one
workspace: {kind: dir}
${role ? "roles: {worker: {tier: low}}\n" : ""}${effect ? "effects: {publish: {class: external}}\n" : ""}steps:
  - {id: work, kind: work, prompt: p.md, budget: {tokens: 1200}${role ? ", role: worker" : ""}${effect ? ", effect: publish" : ""}}
`,
    assets: { "p.md": "Write one note.\n" },
  } }, { children: children.port, agents: CATALOGUE });
  const send = (command: Pick<FlowCommand, "commandId"> & Pick<FlowCommand, "verb" | "payload">) => applyFlowCommand({
    store: world.store, flow: () => world.deps, projects: () => [{ repoId: "articles-00000000", path: world.folder }],
  }, { schema: "orca-raw-command-v1", actorId: "ann", expectedRevision: 0, target: { kind: "flows" }, ...command } as FlowCommand);
  return { world, children, send };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

it("a pump kicked from a Flow call queues before it can pause the same run", async () => {
  const children = fakeChildPort();
  const world = await flowWorld({ one: {
    yaml: `format: orca-flow-v1
id: one
workspace: {kind: dir}
steps:
  - {id: outline, kind: draft, prompt: p.md}
  - {id: work, kind: work, prompt: p.md, parallelWith: outline}
`,
    assets: { "p.md": "Write one note.\n" },
  } }, { children: children.port });
  const catalogue = deferred<void>();
  const unblockCatalogue = deferred<typeof CATALOGUE>();
  const unblockPump = deferred<void>();
  try {
    const { flowRunId } = await world.start({ templateRef: "builtin/one" });
    const { pump, activePass } = createOrchestrationPump({
      store: world.store, admissionGate: createAdmissionGate(), wakeHandlers: {} as never,
      getDriver: () => ({} as never), getFlow: () => ({ deps: world.deps }), flowProjects: () => [],
      startCorrectionExport() {}, startArtifactsSizing() {}, membershipIndex: () => false,
      service: {
        systemDebugPass: () => unblockPump.promise, checksPass: async () => {},
        schedulesPass: async () => ({ crashes: [] }), autoConfirmUnlimitedPass: async () => ({ refused: [] }),
        autoStart: async () => {}, autoResolveIntegrationConflicts: async () => {},
      } as never,
    });
    const request = world.deps.calls.request.bind(world.deps.calls);
    vi.spyOn(world.deps.calls, "request").mockImplementation((call) => {
      request(call);
      // The driver signals a detached pump from the call's async context.
      void pump();
    });
    vi.spyOn(world.deps, "agents").mockImplementation(() => { catalogue.resolve(); return unblockCatalogue.promise; });
    const childPort = world.deps.children!;
    vi.spyOn(childPort, "attemptTimeoutMs").mockReturnValue(1000);
    const stopState = vi.spyOn(childPort, "stopState");
    const stop = vi.spyOn(childPort, "stop").mockImplementation(() => {
      stopState.mockReturnValue({ state: "not-complete", stopState: "handoff-pending" });
    });
    const turn = advanceRun(world.deps, flowRunId);
    await Promise.race([catalogue.promise, turn.then(() => { throw new Error("work never reached catalogue selection"); })]);
    expect(world.calls.map((call) => call.key.stepKey)).toEqual(["outline"]);
    const pass = activePass();
    expect(pass).not.toBeNull();
    const pause = acceptMessage(world.deps, flowRunId, { requestId: "pause", kind: "command", target: { kind: "run" },
      body: { command: "pause" }, by: "ann", via: "cli:test", pauseAuthority: true });
    unblockPump.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    unblockCatalogue.resolve(CATALOGUE);
    const [paused] = await Promise.all([pause, turn, pass]);
    expect(paused).toMatchObject({ state: "applied" });
    expect(children.counts().opens).toBe(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ state: "paused", body: { pauseIntent: { steps: [{ stepKey: "work" }] } } });
  } finally { unblockCatalogue.resolve(CATALOGUE); unblockPump.resolve(); await world.dispose(); }
});

it("an open sibling can settle while an enacted effect waits for its catalogue", async () => {
  const children = fakeChildPort();
  const world = await flowWorld({ one: {
    yaml: `format: orca-flow-v1
id: one
workspace: {kind: dir}
roles: {worker: {tier: low}}
effects: {publish: {class: external}}
steps:
  - {id: publish, kind: work, prompt: p.md, effect: publish, budget: {tokens: 1200}}
  - {id: side, kind: work, prompt: p.md, role: worker, parallelWith: publish, budget: {tokens: 1200}}
`,
    assets: { "p.md": "Write one note.\n" },
  } }, { children: children.port });
  try {
    world.store.transaction(() => writeOrchestrationSettings(world.store, { maxRunningGroups: 3, flows: { effects: { external: "stage-only" } } }, orchestrationRevision(world.store) + 1));
    const { flowRunId } = await world.start({ templateRef: "builtin/one" });
    await world.advance();
    const side = world.latest(flowRunId, "side")!;
    expect(side).toMatchObject({ state: "running", childGroupId: expect.any(String) });
    const record = listEffects(world.store, flowRunId)[0]!;
    vi.spyOn(world.deps, "agents").mockRejectedValue(new FlowCatalogueUnavailable(OUTAGE));
    const enacted = await applyFlowCommand({ store: world.store, flow: () => world.deps }, {
      schema: "orca-raw-command-v1", commandId: "enact-sibling", actorId: "ann", expectedRevision: 0, target: { kind: "flows" },
      verb: "flow-effect", payload: { action: "enact", recordId: record.id },
    });
    expect(enacted).toMatchObject({ result: { kind: "flow-effect-done", state: "running" } });
    children.land(side.childGroupId!, { "side.txt": "landed\n" }, { spentTokens: 200 });
    await world.advance();
    expect(world.latest(flowRunId, "side")).toMatchObject({ state: "done" });
    expect(world.latest(flowRunId, "publish")).toMatchObject({ state: "running", childGroupId: null });
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ poolDrawn: 1400, body: { lastError: { message: OUTAGE } } });
    expect(children.counts().opens).toBe(1);
  } finally { await world.dispose(); }
});

it("a pause covering a pool resume accounts for the child opened after the catalogue replies", async () => {
  const { world, send } = await workWorld();
  const entered = deferred<void>();
  const release = deferred<typeof CATALOGUE>();
  try {
    const { flowRunId } = await world.start({ templateRef: "builtin/one", pool: 200 });
    await world.advance();
    expect(world.latest(flowRunId, "work")).toMatchObject({ state: "parked", seq: 1 });
    vi.spyOn(world.deps, "agents").mockImplementation(() => { entered.resolve(); return release.promise; });
    const childPort = world.deps.children!;
    const open = childPort.open.bind(childPort);
    const stateAtOpen: Array<string | undefined> = [];
    vi.spyOn(childPort, "open").mockImplementation((request) => {
      stateAtOpen.push(getFlowRun(world.store, flowRunId)?.state);
      return open(request);
    });
    vi.spyOn(childPort, "attemptTimeoutMs").mockReturnValue(1000);
    const stop = vi.spyOn(childPort, "stop").mockImplementation(() => {
      vi.spyOn(childPort, "stopState").mockReturnValue({ state: "not-complete", stopState: "handoff-pending" });
    });
    const raise = send({ commandId: "raise", verb: "flow-pool", payload: { runId: flowRunId, raiseTokens: 1000 } });
    await Promise.race([entered.promise, raise.then(() => { throw new Error("raise never reached catalogue selection"); })]);
    const pause = acceptMessage(world.deps, flowRunId, { requestId: "pause", kind: "command", target: { kind: "run" },
      body: { command: "pause" }, by: "ann", via: "cli:test", pauseAuthority: true });
    // Let the pause take its turn if the two paths do not share a lane. No wall-clock race against a subprocess.
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve(CATALOGUE);
    const [raised, paused] = await Promise.all([raise, pause]);
    expect(raised).toMatchObject({ result: { kind: "flow-pool-raised", poolTokens: 1200 } });
    expect(paused).toMatchObject({ state: "applied" });
    expect(stateAtOpen).toEqual(["running"]);
    const childGroupId = world.latest(flowRunId, "work")!.childGroupId;
    expect(typeof childGroupId).toBe("string");
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(childGroupId, expect.objectContaining({ flowStop: { flowRunId, stepKey: "work", seq: 1, reason: "pause" } }));
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ state: "paused", poolDrawn: 1200, body: { pauseIntent: { steps: [{ childGroupId }] } } });
  } finally { release.resolve(CATALOGUE); await world.dispose(); }
});

it("a pool raise on a paused flow leaves work to the next human resume", async () => {
  const { world, children, send } = await workWorld();
  try {
    const { flowRunId } = await world.start({ templateRef: "builtin/one", pool: 200 });
    await world.advance();
    expect(world.latest(flowRunId, "work")).toMatchObject({ state: "parked" });
    const intervene = (command: "pause" | "resume") => acceptMessage(world.deps, flowRunId, {
      requestId: command, kind: "command", target: { kind: "run" }, body: { command }, by: "ann", via: "cli:test",
      pauseAuthority: true, personAuthority: true,
    });
    expect(await intervene("pause")).toMatchObject({ state: "applied" });
    const read = vi.spyOn(world.deps, "agents");
    expect(await send({ commandId: "raise", verb: "flow-pool", payload: { runId: flowRunId, raiseTokens: 1000 } }))
      .toMatchObject({ result: { kind: "flow-pool-raised", poolTokens: 1200 } });
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ state: "paused", poolDrawn: 0 });
    expect(read).not.toHaveBeenCalled();
    expect(children.counts().opens).toBe(0);
    expect(await intervene("resume")).toMatchObject({ state: "applied" });
    expect(read).toHaveBeenCalledTimes(1);
    expect(children.counts()).toEqual({ opens: 1, dispatches: 1 });
  } finally { await world.dispose(); }
});

it("two pool raises use the same parked execution once", async () => {
  const { world, children, send } = await workWorld();
  const entered = deferred<void>();
  const release = deferred<void>();
  try {
    const { flowRunId } = await world.start({ templateRef: "builtin/one", pool: 200 });
    await world.advance();
    expect(world.latest(flowRunId, "work")).toMatchObject({ state: "parked" });
    // Hold the folder snapshot before the parked execution transitions to running.
    const lock = withDirLock(world.folder, () => { entered.resolve(); return release.promise; });
    await entered.promise;
    const raise = (commandId: string) => send({ commandId, verb: "flow-pool", payload: { runId: flowRunId, raiseTokens: 1000 } });
    const first = raise("raise-1");
    await new Promise<void>((resolve) => setImmediate(resolve));
    const second = raise("raise-2");
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.resolve();
    await lock;
    const results = await Promise.allSettled([first, second]);
    expect(results).toMatchObject([
      { status: "fulfilled", value: { result: { kind: "flow-pool-raised", poolTokens: 1200 } } },
      { status: "fulfilled", value: { result: { kind: "flow-pool-raised", poolTokens: 2200 } } },
    ]);
    expect(children.counts()).toEqual({ opens: 1, dispatches: 1 });
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ poolTokens: 2200, poolDrawn: 1200 });
  } finally { release.resolve(); await world.dispose(); }
});

it("a pool raise stays booked as a success when its resumed work cannot read the catalogue", async () => {
  const { world, children, send } = await workWorld();
  try {
    const { flowRunId } = await world.start({ templateRef: "builtin/one", pool: 200 });
    await world.advance();
    const read = vi.spyOn(world.deps, "agents").mockRejectedValueOnce(new FlowCatalogueUnavailable(OUTAGE));
    const command = { commandId: "raise", verb: "flow-pool", payload: { runId: flowRunId, raiseTokens: 1000 } } as const;
    const raised = await send(command);
    expect(getFlowRun(world.store, flowRunId)?.poolTokens).toBe(1200);
    expect(raised).toMatchObject({ result: { kind: "flow-pool-raised", poolTokens: 1200 } });
    expect(await send(command)).toEqual(raised);
    expect(getFlowRun(world.store, flowRunId)?.body).toMatchObject({ lastError: { message: OUTAGE } });
    expect(children.counts().opens).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    await world.advance();
    expect(read).toHaveBeenCalledTimes(2);
    expect(children.counts()).toEqual({ opens: 1, dispatches: 1 });
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ poolTokens: 1200, poolDrawn: 1200 });
    expect(listMessages(world.store, flowRunId).filter((message) => (message.body as { command?: string }).command === "pool-raise")).toHaveLength(1);
  } finally { await world.dispose(); }
});

it("an effect enacted from a done flow stays confirmed and can dispatch after a catalogue outage", async () => {
  const { world, children, send } = await workWorld({ effect: true });
  try {
    world.store.transaction(() => writeOrchestrationSettings(world.store, { maxRunningGroups: 3, flows: { effects: { external: "stage-only" } } }, orchestrationRevision(world.store) + 1));
    const { flowRunId } = await world.start({ templateRef: "builtin/one" });
    await world.advance();
    expect(getFlowRun(world.store, flowRunId)?.state).toBe("done");
    const record = listEffects(world.store, flowRunId)[0]!;
    vi.spyOn(world.deps, "agents").mockRejectedValueOnce(new FlowCatalogueUnavailable(OUTAGE));
    const command = { commandId: "enact", verb: "flow-effect", payload: { action: "enact", recordId: record.id } } as const;
    const enacted = await send(command);
    expect(listEffects(world.store, flowRunId)).toMatchObject([{ id: record.id, state: "confirmed" }]);
    expect(enacted).toMatchObject({ result: { kind: "flow-effect-done", recordId: record.id, state: "running" } });
    expect(await send(command)).toEqual(enacted);
    expect(children.counts().opens).toBe(0);
    expect(getFlowRun(world.store, flowRunId)).toMatchObject({ state: "running", body: { lastError: { message: OUTAGE } } });
    await world.advance();
    expect(children.counts()).toEqual({ opens: 1, dispatches: 1 });
    expect([...children.opened.values()][0]?.effectRecordId).toBe(record.id);
  } finally { await world.dispose(); }
});

it("concurrent identical starts cannot create a run behind the first start's booked refusal", async () => {
  const { world, children, send } = await workWorld({ role: true });
  const entered = deferred<void>();
  const release = deferred<void>();
  try {
    const read = vi.spyOn(world.deps, "agents");
    const command = { commandId: "start", verb: "flow-start", payload: { template: "one", dir: world.folder, params: {} } } as const;
    read.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      throw new FlowCatalogueUnavailable(OUTAGE);
    });
    const first = send(command);
    read.mockImplementation(async () => { await first; return CATALOGUE; });
    await Promise.race([entered.promise, first.then(() => { throw new Error("start never reached catalogue selection"); })]);
    const second = send(command);
    release.resolve();
    const [refused, replay] = await Promise.all([first, second]);
    expect(refused).toMatchObject({ error: { code: "flow-profiles-unresolved", message: expect.stringContaining(OUTAGE) } });
    expect(replay).toEqual(refused);
    expect(world.store.db.prepare("SELECT count(*) AS n FROM flow_runs").get()?.n).toBe(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(children.counts().opens).toBe(0);
  } finally { release.resolve(); await world.dispose(); }
});
