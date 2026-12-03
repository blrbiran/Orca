import { execFileSync } from "node:child_process";
import { copyFile, chmod, mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assembleControlRuntime } from "../../src/panel/controlAssembly.js";
import { controlRepoKey, resolveControlOptions } from "../../src/panel/controlOptions.js";

// Execution driver spec §2.1: the driver exists only with a configured port; without one the panel is
// byte-for-byte what it was, which includes creating no run or workspace directories.
const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

async function assembled(configured: boolean) {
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
  const runtime = await assembleControlRuntime({ control, repos: [{ projectKey: "proj", path: repo }], epoch: "epoch-driver", env });
  if (runtime === null) throw new Error("no runtime");
  return runtime;
}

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
