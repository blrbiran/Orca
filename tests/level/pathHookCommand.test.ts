import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PATH_LEVEL_HOOK_COMMAND } from "../../src/gate/settings.js";

// Spec 2026-12-20-dev-checkpoints-outside-repo D7, C10: the hook ccmem and ccloop run.
const run = (path: string) => spawnSync("/bin/sh", ["-c", PATH_LEVEL_HOOK_COMMAND], { input: "{}", encoding: "utf8", env: { PATH: path } });

describe("PATH_LEVEL_HOOK_COMMAND (spec 2026-12-20 D7, C10)", () => {
  it("exits 0 with no output when orca is not on PATH", async () => {
    const empty = await mkdtemp(join(tmpdir(), "orca-nopath-"));
    const r = run(`${empty}:/usr/bin:/bin`);
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
  });

  it("passes orca's output through, and turns a failing orca into exit 2 with the reason", async () => {
    const bin = await mkdtemp(join(tmpdir(), "orca-fakebin-"));
    const orca = join(bin, "orca");
    await writeFile(orca, '#!/bin/sh\n[ "$*" = "dev level --hook claude-code" ] || exit 9\necho injected\n');
    await chmod(orca, 0o755);
    expect([run(`${bin}:/usr/bin:/bin`).status, run(`${bin}:/usr/bin:/bin`).stdout]).toEqual([0, "injected\n"]);
    await writeFile(orca, "#!/bin/sh\nexit 3\n");
    const failed = run(`${bin}:/usr/bin:/bin`);
    expect([failed.status, failed.stderr]).toEqual([2, "orca level: no reading — hook command failed (exit 3)\n"]);
  });
});
