import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ExecutionPort } from "../../src/control/executionPort.js";
import { assembleControlRuntime } from "../../src/panel/controlAssembly.js";
import { resolveControlOptions } from "../../src/panel/controlOptions.js";

/**
 * #644 S14-2: the report-scoped reader registers at the panel's existing lifecycle boundary. Shutdown and close must
 * close admission and abort every owned child, so a delayed evidence frame cannot land after cancellation and the
 * process does not exit with a reader still running.
 */
const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });

async function runtimeWithReaders() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-readers-lifecycle-")));
  roots.push(root);
  const repo = join(root, "repo");
  await mkdir(repo, { recursive: true });
  const repos = [{ projectKey: "proj", path: repo }];
  const { rejection, ...control } = resolveControlOptions(["--by", "t"], { ORCA_CONTROL_DIR: join(root, "control") }, repos);
  expect(rejection).toBe(null);
  const calls: string[] = [];
  const assembled = await assembleControlRuntime({ control, repos, epoch: "epoch-readers", env: {},
    wrapPort: (port: ExecutionPort): ExecutionPort => ({
      ...port,
      async closeEvidenceReaders() { calls.push("close"); },
    }) });
  expect(assembled).not.toBe(null);
  return { runtime: assembled!, calls };
}

describe("the panel lifecycle closes scoped reader admission", () => {
  it("aborts owned readers during shutdown", async () => {
    const { runtime, calls } = await runtimeWithReaders();
    try {
      await runtime.shutdown();
      // Asserted BEFORE close(): if shutdown's drain hook is removed, close() must not be able to mask it.
      expect(calls).toContain("close");
    } finally { await runtime.close(); }
  });

  it("aborts owned readers when the process closes without a shutdown", async () => {
    const { runtime, calls } = await runtimeWithReaders();
    await runtime.close();
    expect(calls).toEqual(["close"]);
  });
});