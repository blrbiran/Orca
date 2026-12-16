// Handoff §4.0 item 5 (2026-12-03), the same shape as closeAwaitsArtifactsSizer.test.ts: the pump starts a corrections
// export pass without awaiting it, so close() resolved while ccmem was still being called, and the pass wrote
// ccmem-exports.json afterwards, into a corrections directory its caller may already be removing. The ccmem here is a
// slow shell script, and every directory is temporary (Rule 17).
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readExports } from "../../src/memory/correctionExport.js";
import { assembleControlRuntime, type ControlRuntime } from "../../src/panel/controlAssembly.js";
import { resolveControlOptions } from "../../src/panel/controlOptions.js";
import { until } from "../helpers/loadScale.js";

// One closed correction of the configured repository, so the pass the pump starts has exactly one ccmem call to make.
vi.mock("../../src/control/correctionState.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/control/correctionState.js")>();
  return { ...real, readCorrectionsForPublication: async (deps: Parameters<typeof real.readCorrectionsForPublication>[0]) => [{
    correction: { id: "c1", projectKey: "example.invalid/o/r", kind: "wrong", because: "why", at: "2026-12-03T00:00:00.000Z", by: "owner" },
    repositoryPath: deps.listRepositories()[0]!.path, withdrawn: null,
    source: { state: "landed", oid: "fixture", original: null, decision: { chose: "persist", because: "why" } },
  }] as never };
});

describe("a control runtime's close() and the corrections export", () => {
  it("close() resolves only after the export pass the pump started has written its record", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "orca-close-export-")));
    let runtime: ControlRuntime | null = null;
    const release = join(root, "ccmem-release");
    try {
      const repo = join(root, "repo"); await mkdir(repo);
      const dir = join(root, "corrections"); await mkdir(dir, { mode: 0o700 });
      const started = join(root, "ccmem-started"), bin = join(root, "ccmem");
      // The fake answers only when the test releases it, not after a wall-clock guess.
      // Orca #644: it also stops once the root is gone -- an earlier copy outlived its removed root for five days, polling.
      await writeFile(bin, `#!/bin/sh\n/bin/cat > /dev/null\n: > '${started}'\nwhile [ ! -f '${release}' ] && [ -d '${root}' ]; do /bin/sleep 0.02; done\necho '{"memoryId":1}'\n`, { mode: 0o755 });
      const env: NodeJS.ProcessEnv = { ORCA_CONTROL_DIR: join(root, "control") };
      const { rejection, ...control } = resolveControlOptions([], env, [{ projectKey: "proj", path: repo }]);
      expect(rejection).toBe(null);
      runtime = await assembleControlRuntime({ control, repos: [{ projectKey: "proj", path: repo }], epoch: "epoch", env,
        corrections: { dir, by: "owner" }, ccmemCorrections: { ccmemBin: bin, env: {} } });
      if (runtime === null) throw new Error("no runtime");
      await runtime.pump();
      await until(() => existsSync(started), 10_000, "the ccmem call to start", 10);
      expect((await readExports(dir)).rows.c1).toBeUndefined();
      let closed = false;
      const closing = runtime.close().then(() => { closed = true; });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(closed).toBe(false);
      await writeFile(release, "", { mode: 0o600 });
      await closing;
      // mutation: controlAssembly's close waits on the artifacts sizer only (drops correctionExporter?.stop()) -> close()
      // resolves while ccmem is still sleeping, no row yet, red here.
      expect((await readExports(dir)).rows.c1).toMatchObject({ state: "exported", memoryId: 1 });
    } finally {
      await writeFile(release, "", { mode: 0o600 });
      await runtime?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
