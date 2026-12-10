/**
 * Tester follow-up I: a real panel's log held ~260 lines `orca-control: flow pass failed: control-peer-exit:ENOENT`, one
 * per pump pass, while the ccloop file its execution port starts (node_modules/ccloop/dist/cli.js) was missing -- every
 * pass lists the agents through ccloop first, flow runs or not. The line said neither what was missing nor stopped
 * repeating. Now the failure names the path ccloop could not be started from, is logged once until it changes or a pass
 * succeeds, and an open flow run shows it on its page (lastError). All state lives in a temp dir (Rule 17).
 */
import { copyFile, chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getFlowRun } from "../../src/flow/store.js";
import { flowWorld } from "./fixtures/flowWorld.js";
import { assembleControlRuntime } from "../../src/panel/controlAssembly.js";
import { resolveControlOptions } from "../../src/panel/controlOptions.js";

const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

async function runtimeWithPort() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-flow-once-")));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo);
  const binary = join(root, "ccloop");
  const install = async () => { await copyFile(resolve("tests/control/fixtures/fake-ccloop-control.mjs"), binary); await chmod(binary, 0o700); };
  await install();
  const table = join(root, "agents.json");
  await writeFile(table, "{}", { mode: 0o600 });
  const env: NodeJS.ProcessEnv = { ORCA_CONTROL_DIR: join(root, "control"), ORCA_VAULT_DIR: join(root, "vaults"), ORCA_CCLOOP_BIN: binary, ORCA_AGENTS_TABLE: table };
  const { rejection, ...control } = resolveControlOptions([], env, [{ projectKey: "proj", path: repo }]);
  expect(rejection).toBe(null);
  let reads = 0;
  const runtime = (await assembleControlRuntime({ control, repos: [{ projectKey: "proj", path: repo }], epoch: "epoch-flow-once", env,
    wrapPort: (port) => ({ ...port, async listAgents() { reads++; return port.listAgents(); } }),
  }))!;
  return { runtime, root, binary, install, reads: () => reads };
}

async function catalogueLogs(action: () => Promise<void>): Promise<string[]> {
  const written: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { written.push(String(chunk)); return true; });
  try { await action(); } finally { spy.mockRestore(); }
  return written.filter((line) => line.startsWith("orca-control: flow catalogue failed"));
}

describe("a flow pass that fails the same way every pass (tester follow-up I)", () => {
  it("does not read the installation table on three idle pump turns (#644)", async () => {
    const {runtime, reads} = await runtimeWithPort();
    try {
      const before = reads();
      const autoStart = vi.spyOn(runtime.service, "autoStart");
      for (let i = 0; i < 3; i++) await runtime.pump();
      expect(autoStart).toHaveBeenCalledTimes(3);
      expect(reads() - before).toBe(0);
    } finally { await runtime.close(); }
  });
  // Ruling (#644 round fourteen): preserve the deduplication and recovery witness on demanded reads, not idle polls.
  it("names the missing peer once across repeated demands, and again after a healthy read", async () => {
    const { runtime, binary, install } = await runtimeWithPort();
    try {
      const demand = () => runtime.flow!.deps.agents();
      expect(await demand()).toEqual([{ agent: "codex", model: "fixture-model", tier: "high" }]);
      const message = `the agents could not be listed: control-peer-exit:ENOENT:${binary}: ccloop could not be started (ENOENT)`;
      await rm(binary);
      const lines = await catalogueLogs(async () => {
        for (let i = 0; i < 3; i++) await expect(demand()).rejects.toThrow(message);
      });
      expect(lines).toEqual([`orca-control: flow catalogue failed: ${message}\n`]);
      await install();
      expect(await demand()).toHaveLength(1);
      await rm(binary);
      expect(await catalogueLogs(async () => { await expect(demand()).rejects.toThrow(message); })).toEqual(lines);
    } finally { await runtime.close(); }
  });

  // Ruling (#644 round fourteen): insert a valid roleless work run; only an actual reader holds a catalogue error.
  it("keeps unaffected work moving while roleless work records why selection cannot proceed", async () => {
    const { runtime, root, binary } = await runtimeWithPort();
    try {
      const template = (step: string) => `format: orca-flow-v1\nid: ${step}\nworkspace: {kind: dir}\nbudget: {tokensPerRun: 1200}\nsteps:\n  - {id: task, kind: ${step}, ${step === "work" ? "prompt: p.md" : 'acceptance: {checks: [{run: "true", role: gate}]}'}}\n`;
      const w = await flowWorld({ work: { yaml: template("work"), assets: { "p.md": "Write one note." } }, check: { yaml: template("check") } },
        { harness: { root, store: runtime.store, dispose: async () => {} } });
      const { flowRunId } = await w.start({ templateRef: "builtin/work" });
      const check = await w.start({ templateRef: "builtin/check" });
      await rm(binary);
      await runtime.pump();
      expect(getFlowRun(runtime.store, flowRunId)?.body).toMatchObject({ lastError: {
        message: `the agents could not be listed: control-peer-exit:ENOENT:${binary}: ccloop could not be started (ENOENT)`,
      } });
      expect(getFlowRun(runtime.store, check.flowRunId)?.state).toBe("done");
    } finally { await runtime.close(); }
  });
});
