import { execFileSync } from "node:child_process";
import { copyFile, chmod, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as artifacts from "../../src/control/artifactsSizeCache.js";
import * as dispatch from "../../src/control/dispatch.js";
import * as executionDriver from "../../src/control/executionDriver.js";
import { openControlStore } from "../../src/control/store.js";
import * as projection from "../../src/control/projection.js";
import * as kernel from "../../src/flow/kernel.js";
import { assembleControlRuntime, type ControlAssemblyInput, type ControlRuntime } from "../../src/panel/controlAssembly.js";
import { shutdownCommandId } from "../../src/panel/controlLifecycle.js";
import { resolveControlOptions } from "../../src/panel/controlOptions.js";
import { controlRepoKey } from "../../src/control/repoKey.js";

// Execution driver spec §2.1: the driver exists only with a configured port; without one the panel is
// byte-for-byte what it was, which includes creating no run or workspace directories.
const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

async function assembled(configured: boolean, wrapPort?: ControlAssemblyInput["wrapPort"]) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-assembly-driver-")));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo);
  const env: NodeJS.ProcessEnv = { ORCA_CONTROL_DIR: join(root, "control") };
  if (configured) {
    // Any executable file and any regular config satisfy the port's construction; nothing is spawned here.
    const binary = join(root, "ccloop");
    await copyFile(resolve("tests/control/fixtures/fake-ccloop-control.mjs"), binary);
    await chmod(binary, 0o700);
    // Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): the port's second half is
    // the agents table (ORCA_AGENTS_TABLE, spec §6.6); any regular file still satisfies construction.
    const table = join(root, "agents.json");
    await writeFile(table, "{}", { mode: 0o600 });
    Object.assign(env, { ORCA_CCLOOP_BIN: binary, ORCA_AGENTS_TABLE: table });
  }
  const { rejection, ...control } = resolveControlOptions([], env, [{ projectKey: "proj", path: repo }]);
  expect(rejection).toBe(null);
  const runtime = await assembleControlRuntime({ control, repos: [{ projectKey: "proj", path: repo }], epoch: "epoch-driver", env, wrapPort });
  if (runtime === null) throw new Error("no runtime");
  return runtime;
}

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function recordPump(runtime: ControlRuntime) {
  const stages: string[] = [];
  const { service, driver } = runtime;
  const debug = vi.spyOn(service, "systemDebugPass").mockImplementation(async () => {
    stages.push("debug");
    return { redispatched: [], opened: [], confirmed: [], folded: [], settled: [] };
  });
  const checks = vi.spyOn(service, "checksPass").mockImplementation(async () => {
    stages.push("checks");
    return { started: [], initialised: [], skipped: [], opened: [] };
  });
  const schedules = vi.spyOn(service, "schedulesPass").mockImplementation(async () => {
    stages.push("schedules");
    return { crashes: [] };
  });
  vi.spyOn(kernel, "advanceFlowRuns").mockImplementation(async () => { stages.push("advance"); });
  const confirm = vi.spyOn(service, "autoConfirmUnlimitedPass").mockImplementation(async () => {
    stages.push("confirm");
    return { confirmed: [], refused: [] };
  });
  vi.spyOn(service, "autoStart").mockImplementation(async () => {
    stages.push("start");
    return { started: [], refused: [] };
  });
  vi.spyOn(service, "autoResolveIntegrationConflicts").mockImplementation(async () => {
    stages.push("resolve conflicts");
    return { started: [], refused: [] };
  });
  const wakes = vi.spyOn(dispatch, "deliverSchedulerWakes").mockImplementation(async () => {
    stages.push("deliver wakes");
    return { delivered: ["wake"], deferred: [] };
  });
  if (driver !== null) vi.spyOn(driver, "kick").mockImplementation(() => { stages.push("kick"); });
  const publish = vi.spyOn(projection, "publishPending").mockImplementation(async () => { stages.push("publish"); });
  return { stages, debug, checks, schedules, confirm, wakes, publish };
}

// Ruling (Orca #644 round fourteen): catalogue reads are no longer a pump stage; other order is unchanged.
const fullPass = ["debug", "checks", "schedules", "advance", "confirm", "start", "resolve conflicts", "deliver wakes", "kick", "publish"];

describe("the assembled orchestration pump (#649)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fires schedules before advancing flows and kicks the driver before publishing", async () => {
    const runtime = await assembled(true);
    try {
      const { stages } = recordPump(runtime);
      await runtime.pump();
      expect(stages).toEqual(fullPass);
    } finally { await runtime.close(); }
  });

  it("joins the active pass by promise identity without queuing another pass", async () => {
    const runtime = await assembled(true);
    const release = latch();
    const { stages, publish } = recordPump(runtime);
    const entered = latch();
    publish.mockImplementationOnce(() => { stages.push("publish"); entered.resolve(); return release.promise; });
    const first = runtime.pump();
    try {
      await Promise.race([entered.promise, first]);
      expect(runtime.pump()).toBe(first);
      release.resolve();
      await first;
      expect(stages).toEqual(fullPass);
      await runtime.pump();
      expect(stages).toEqual([...fullPass, ...fullPass]);
    } finally { release.resolve(); await first; await runtime.close(); }
  });

  it("awaits an active pass before writing the shutdown identity", async () => {
    const runtime = await assembled(true);
    const release = latch();
    const entered = latch();
    const { publish } = recordPump(runtime);
    const shutdownRows = () => runtime.store.db.prepare("SELECT id FROM commands WHERE id=?").all(shutdownCommandId(runtime.epoch));
    let rowsBeforePublicationFinished: ReturnType<typeof shutdownRows> | undefined;
    publish.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      rowsBeforePublicationFinished = shutdownRows();
    });
    const pass = runtime.pump();
    await Promise.race([entered.promise, pass]);
    const shutdown = runtime.shutdown();
    try {
      // Flush the shutdown continuation while publication is still held.
      await new Promise<void>((resolve) => setImmediate(resolve));
      release.resolve();
      await Promise.all([pass, shutdown]);
      expect(rowsBeforePublicationFinished).toEqual([]);
      expect(shutdownRows()).toHaveLength(1);
    } finally { release.resolve(); await Promise.all([pass, shutdown]); await runtime.close(); }
  });

  it.each(["debug", "checks"] as const)("a %s failure skips the rest of the upper chain but still delivers and publishes", async (stage) => {
    const runtime = await assembled(true);
    try {
      const { stages, debug, checks } = recordPump(runtime);
      const failure = new Error(`${stage} failed`);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      if (stage === "debug") debug.mockRejectedValueOnce(failure);
      else checks.mockRejectedValueOnce(failure);
      await runtime.pump();
      expect(stages).toEqual([...(stage === "checks" ? ["debug"] : []), "deliver wakes", "kick", "publish"]);
      expect(stderr).toHaveBeenCalledWith(`orca-control: auto-start pass failed: ${failure.message}\n`);
    } finally { await runtime.close(); }
  });

  it.each([
    ["schedules", "schedules"],
    ["confirm", "automatic confirm"],
  ] as const)("isolates a %s failure so later stages still run", async (stage, diagnostic) => {
    const runtime = await assembled(true);
    try {
      const { stages, schedules, confirm } = recordPump(runtime);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      (stage === "schedules" ? schedules : confirm).mockImplementationOnce(async () => {
        stages.push(stage);
        throw new Error("injected failure");
      });
      await runtime.pump();
      expect(stages).toEqual(fullPass);
      expect(stderr).toHaveBeenCalledWith(`orca-control: ${diagnostic} pass failed: injected failure\n`);
    } finally { await runtime.close(); }
  });

  it("publishes after wake delivery fails without kicking the driver", async () => {
    const runtime = await assembled(true);
    try {
      const { stages, wakes } = recordPump(runtime);
      wakes.mockImplementationOnce(async () => { stages.push("deliver wakes"); throw new Error("wake failed"); });
      await runtime.pump();
      expect(stages).toEqual(fullPass.filter((stage) => stage !== "kick"));
    } finally { await runtime.close(); }
  });

  it("diagnoses failed publication and releases the next pass", async () => {
    const runtime = await assembled(true);
    try {
      const { stages, publish } = recordPump(runtime);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      publish.mockImplementationOnce(async () => { stages.push("publish"); throw new Error("publication failed"); });
      await runtime.pump();
      expect(stderr).toHaveBeenCalledWith("orca-control: projection pass failed: publication failed\n");
      await runtime.pump();
      expect(stages).toEqual([...fullPass, ...fullPass]);
    } finally { await runtime.close(); }
  });

  it("only delivers wakes and publishes when the driver is unconfigured", async () => {
    const runtime = await assembled(false);
    try {
      const { stages } = recordPump(runtime);
      await runtime.pump();
      expect(stages).toEqual(["deliver wakes", "publish"]);
    } finally { await runtime.close(); }
  });
});

const eventLoopTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function expectWriterHeld(stateDir: string) {
  // Release a mistakenly acquired writer before asserting so the red control can clean up.
  await expect(openControlStore({ stateDir }).then((other) => other.close()))
    .rejects.toMatchObject({ code: "control-writer-active" });
}

const shutdownCommands = (store: ControlRuntime["store"]) =>
  store.db.prepare("SELECT id FROM commands WHERE verb = 'shutdown'").all();

describe("direct close of the assembled runtime (#644/#649)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("holds the writer until the entered pump completes its store work", async () => {
    const entered = latch();
    const release = latch();
    const createSizer = artifacts.createArtifactsSizer;
    const sizingDone = latch();
    vi.spyOn(artifacts, "createArtifactsSizer").mockImplementation((...args) => {
      const sizer = createSizer(...args);
      return { ...sizer, maybeRun: () => sizer.maybeRun().finally(sizingDone.resolve) };
    });
    const runtime = await assembled(true);
    const autoConfirm = runtime.service.autoConfirmUnlimitedPass.bind(runtime.service);
    const confirmed = vi.fn();
    // Ruling (#644 round fourteen): hold real pump work, not the retired eager `listAgents` stage.
    vi.spyOn(runtime.service, "autoConfirmUnlimitedPass").mockImplementation(async () => {
      entered.resolve();
      await release.promise;
      const result = await autoConfirm();
      confirmed();
      return result;
    });
    const pass = runtime.pump();
    const closes: Promise<void>[] = [];
    const closed = vi.fn();
    try {
      await Promise.race([entered.promise, pass.then(() => { throw new Error("pass skipped automatic confirmation"); })]);
      // No driver round was started, and the sizer is finished. Only the pump can hold close here.
      await sizingDone.promise;
      const first = runtime.close();
      const second = runtime.close();
      closes.push(first.then(closed), second.then(closed));
      await eventLoopTurn();
      await expectWriterHeld(runtime.store.stateDir);
      expect(closed).not.toHaveBeenCalled();
      expect(second).toBe(first);
      release.resolve();
      await Promise.all([pass, ...closes]);
      expect(confirmed).toHaveBeenCalledTimes(1);
      expect(closed).toHaveBeenCalledTimes(2);
      const reopened = await openControlStore({ stateDir: runtime.store.stateDir });
      try { expect(shutdownCommands(reopened)).toEqual([]); } finally { reopened.close(); }
    } finally {
      release.resolve();
      await Promise.allSettled([pass, ...closes]);
      if (closes.length === 0) await runtime.close();
    }
  });

  it("refuses timer, callable and driver-kick pump admission after close starts", async () => {
    const stopping = latch();
    const release = latch();
    const createSizer = artifacts.createArtifactsSizer;
    vi.spyOn(artifacts, "createArtifactsSizer").mockImplementation((...args) => {
      const sizer = createSizer(...args);
      return { ...sizer, async stop() {
        const done = sizer.stop();
        stopping.resolve();
        await release.promise;
        await done;
      } };
    });
    const factory = vi.spyOn(executionDriver, "createExecutionDriver");
    const runtime = await assembled(true);
    // Ruling (#644 round fourteen): measure an admitted pass through its first real service stage.
    const started = vi.spyOn(runtime.service, "systemDebugPass");
    let close: Promise<void> | undefined;
    try {
      await runtime.pump();
      expect(started).toHaveBeenCalledTimes(1);
      close = runtime.close();
      await stopping.promise;
      expect.soft(runtime.startPump(60_000)).toBe(false);
      await runtime.pump();
      expect.soft(started).toHaveBeenCalledTimes(1);
      const kickPump = factory.mock.calls[0]![0].kickPump!;
      kickPump(); // The callback actually handed to the real driver, without triggering its business workflow.
      await eventLoopTurn();
      expect(started).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await (close ?? runtime.close());
    }
  });

  it("joins an already-started shutdown before releasing the writer", async () => {
    const runtime = await assembled(true);
    const release = latch();
    const driver = runtime.driver!;
    const originalStop = driver.stop.bind(driver);
    const stop = vi.spyOn(driver, "stop").mockImplementation(async () => {
      await originalStop();
      await release.promise;
    });
    const shutdown = runtime.shutdown();
    const close = runtime.close();
    const done = Promise.allSettled([shutdown, close]);
    try {
      await eventLoopTurn();
      await expectWriterHeld(runtime.store.stateDir);
      expect(stop).toHaveBeenCalledTimes(1);
      release.resolve();
      expect(await shutdown).toBe(true);
      await close;
      const reopened = await openControlStore({ stateDir: runtime.store.stateDir });
      try { expect(shutdownCommands(reopened)).toEqual([{ id: shutdownCommandId(runtime.epoch) }]); }
      finally { reopened.close(); }
    } finally {
      release.resolve();
      await done;
    }
  });

  it("holds the writer after a stop rejects until the remaining stop settles", async () => {
    const failure = new Error("sizer stop failed");
    const createSizer = artifacts.createArtifactsSizer;
    vi.spyOn(artifacts, "createArtifactsSizer").mockImplementation((...args) => ({
      ...createSizer(...args), stop: async () => { throw failure; },
    }));
    const runtime = await assembled(true);
    const release = latch();
    const driver = runtime.driver!;
    const stop = driver.stop.bind(driver);
    const driverStopped = vi.fn();
    let driverDone: Promise<void> | undefined;
    vi.spyOn(driver, "stop").mockImplementation(() => {
      driverDone = stop().then(async () => {
        await release.promise;
        runtime.store.assertOwner();
        driverStopped();
      });
      void driverDone.catch(() => undefined);
      return driverDone;
    });
    const close = runtime.close();
    const result = close.catch((error: unknown) => error);
    try {
      await eventLoopTurn();
      await expectWriterHeld(runtime.store.stateDir);
      release.resolve();
      expect(await result).toBe(failure);
      expect(runtime.close()).toBe(close);
      expect(driverStopped).toHaveBeenCalledTimes(1);
      (await openControlStore({ stateDir: runtime.store.stateDir })).close();
    } finally {
      release.resolve();
      await Promise.allSettled([result, driverDone]);
    }
  });
});

describe("the execution driver in the panel's assembly (spec §2.1)", () => {
  it("is absent without an execution port, and no run or workspace directory is created", async () => {
    const runtime = await assembled(false); try {
      expect(runtime.driver).toBe(null);
      expect(existsSync(`${runtime.store.stateDir}.runs`)).toBe(false);
      expect(existsSync(`${runtime.store.stateDir}.workspaces`)).toBe(false);
    } finally { await runtime.close(); }
  });

  // Fix round 1 (controller ruling, spec §2.1): the repository a workspace mode is set on is known only
  // to a panel with a configured port. Unconfigured, set-workspace-mode refuses every repository, as
  // before this slice.
  it.each([false, true])("knows its own repository for set-workspace-mode only with a configured port (configured=%s)", async (configured) => {
    const runtime = await assembled(configured); try {
      const repoId = controlRepoKey("proj");
      expect(runtime.service.repositoryKnown(repoId)).toBe(configured);
      const set = await runtime.service.setWorkspaceMode({
        schema: "orca-raw-command-v1", commandId: "mode", actorId: "human", verb: "set-workspace-mode",
        target: { kind: "repository", repoId }, expectedRevision: 0, payload: { workspaceMode: "clone" },
      } as never);
      if (configured) expect(set).toMatchObject({ result: { kind: "workspace-mode-set", repoId, workspaceMode: "clone" } });
      else expect(set).toMatchObject({ error: { code: "control-target-not-allowed" } });
    } finally { await runtime.close(); }
  });

  it("is present with a configured port, with its roots created 0700 beside the store directory, and shuts down cleanly", async () => {
    const runtime = await assembled(true);
    expect(runtime.driver).not.toBe(null);
    expect(statSync(`${runtime.store.stateDir}.runs`).mode & 0o777).toBe(0o700);
    expect(statSync(`${runtime.store.stateDir}.workspaces`).mode & 0o777).toBe(0o700);
    expect(runtime.startPump(1_000)).toBe(true);
    expect(await runtime.shutdown()).toBe(true);
    expect(await runtime.shutdown()).toBe(false);
    // Controller ruling P10: the shutdown already stopped the driver and waited for it, so closing
    // afterwards starts no second, un-awaited stop.
    const stop = vi.spyOn(runtime.driver!, "stop");
    await runtime.close();
    expect(stop).not.toHaveBeenCalled();
  });

  // Working-tree delivery spec §7 (ruling Q4): the staging sweep runs at panel start and finishes before the driver's
  // first round -- no pass may stage while it sweeps. That first round is the kick at the end of `recover` (the timer
  // `startPump` arms comes later), so the moment measured is the kick.
  // Ruling: rewritten in the #365 review (session 3ba26002) under the human's 「这次批准改写所有必要的判据」 -- the earlier
  // criterion measured `driver.start`, after `recover`'s kick had already run a round beside the sweep.
  it("sweeps every registered repository's working-tree staging before the driver's first round (recover's kick)", async () => {
    const runtime = await assembled(true); try {
      const repo = runtime.config.listRepositories()[0]!.path;
      execFileSync("git", ["init", "-q", repo]);
      const staging = join(repo, ".git", "orca", "deliver-g1");
      await mkdir(join(staging, "tree"), { recursive: true });
      await writeFile(join(staging, "index"), "stale");
      const seenAtKick: boolean[] = [];
      const kick = vi.spyOn(runtime.driver!, "kick").mockImplementation(() => { seenAtKick.push(existsSync(staging)); });
      await runtime.recover();
      // Mutations: drop the sweep -> [true]; sweep without awaiting it before the kick -> [true]. Both red.
      expect(kick).toHaveBeenCalledTimes(1);
      expect(seenAtKick).toEqual([false]);
    } finally { await runtime.shutdown(); await runtime.close(); }
  });

  // Scoped fix (re-review item 2): the ladder pass collects a held run again through the service's scheduleTaskResults,
  // which the assembly wires to the driver's collector (its pass-to-deps step is ladderLevelOne.test.ts's criterion).
  it("wires the service's scheduleTaskResults to the driver's collector", async () => {
    const runtime = await assembled(true); try {
      const schedule = vi.spyOn(runtime.driver!, "scheduleTaskResults");
      // Mutation S2-M1 (drop the wiring in controlAssembly.ts) -> not a function / not called, red.
      runtime.service.deps.scheduleTaskResults!("run-held");
      expect(schedule).toHaveBeenCalledWith("run-held");
    } finally { await runtime.shutdown(); await runtime.close(); }
  });

  it("stops the driver on a close with no shutdown before it, and a stopped driver stays stopped (ruling P10)", async () => {
    const runtime = await assembled(true);
    const driver = runtime.driver!;
    const stop = vi.spyOn(driver, "stop");
    await runtime.close();
    expect(stop).toHaveBeenCalledTimes(1);
    // Idempotent: a second stop resolves, and nothing restarts a stopped driver.
    await expect(driver.stop()).resolves.toBeUndefined();
    expect(driver.start(1_000)).toBe(false);
  });

  // Final review I-1 (2026-09-26): the panel used to fail to assemble at all when the agents table file
  // had been deleted (e.g. while it is being regenerated) -- createTrustedControlConfig required it to
  // exist, which defeated ccloop T5 fix I-1 / wave-2 I-1's "a deleted table must not block recovering a
  // run already in flight" at the one place that guarantee is actually exercised in production
  // (controlAssembly.ts, before `server.ts` starts listening). Existence and content are ccloop's to
  // judge, at capabilities and accept, not assembly's.
  it("assembles and starts the driver when the agents table file has been deleted before assembly", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "orca-assembly-missing-table-")));
    roots.push(root);
    const repo = join(root, "repo");
    await mkdir(repo);
    const binary = join(root, "ccloop");
    await copyFile(resolve("tests/control/fixtures/fake-ccloop-control.mjs"), binary);
    await chmod(binary, 0o700);
    const table = join(root, "agents.json");
    await writeFile(table, "{}", { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ORCA_CONTROL_DIR: join(root, "control"), ORCA_CCLOOP_BIN: binary, ORCA_AGENTS_TABLE: table };
    const { rejection, ...control } = resolveControlOptions([], env, [{ projectKey: "proj", path: repo }]);
    expect(rejection).toBe(null);
    await unlink(table);
    const runtime = await assembleControlRuntime({ control, repos: [{ projectKey: "proj", path: repo }], epoch: "epoch-missing-table", env });
    expect(runtime).not.toBe(null);
    try { expect(runtime!.driver).not.toBe(null); } finally { await runtime!.close(); }
  });
});
