import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LevelConfigRejection, loadLevelConfig } from "../../src/level/config.js";
import { bandOf, effectiveThresholds } from "../../src/level/trigger.js";
import type { Reading } from "../../src/level/types.js";

const OPUS_1M = 1_000_000;
const HAIKU = 200_000;

function window(windowTokens: number): Reading {
  return { kind: "reading", runtime: "claude-code", sessionRef: "s", promptTokens: 0, outputTokens: 0, windowTokens, observedAt: "2026-12-18T00:00:00.000Z" };
}

async function repoWith(content?: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-level-config-"));
  if (content !== undefined) {
    await mkdir(join(dir, ".orca"));
    await writeFile(join(dir, ".orca", "level.json"), content);
  }
  return dir;
}

describe("loadLevelConfig (D spec 4: thresholds live in repository config)", () => {
  // #709: the defaults are shares of the model window. On the 1M window they were tuned on they keep today's
  // 330,000 and 450,000; on Haiku's 200K window T1 now fires before the window ends instead of never.
  it("defaults to window shares that keep 330,000/450,000 on a 1M window and both bands on Haiku's 200K", async () => {
    const config = await loadLevelConfig(await repoWith());
    expect(effectiveThresholds(window(OPUS_1M), config)).toEqual({ t1: 330_000, t2: 450_000 });
    const haiku = effectiveThresholds(window(HAIKU), config);
    expect(haiku).toEqual({ t1: 66_000, t2: 90_000 });
    expect(bandOf(haiku.t1, haiku)).toBe(1);
  });

  it("lets an absolute token override in .orca/level.json win over the window share on every window", async () => {
    const config = await loadLevelConfig(await repoWith(JSON.stringify({ t1: 120_000 })));
    expect(effectiveThresholds(window(HAIKU), config)).toEqual({ t1: 120_000, t2: 90_000 });
    expect(effectiveThresholds(window(OPUS_1M), config)).toEqual({ t1: 120_000, t2: 450_000 });
  });

  it("reads a window-share override", async () => {
    const config = await loadLevelConfig(await repoWith(JSON.stringify({ t1: { fraction: 0.5 }, t2: { fraction: 0.8 } })));
    expect(effectiveThresholds(window(HAIKU), config)).toEqual({ t1: 100_000, t2: 160_000 });
  });

  it("reads thresholds and the window table from .orca/level.json", async () => {
    const repo = await repoWith(JSON.stringify({ t1: 1000, t2: 2000, windows: { "claude-opus-5": 200_000 } }));
    expect(await loadLevelConfig(repo)).toEqual({ t1: 1000, t2: 2000, windows: { "claude-opus-5": 200_000 } });
  });

  it("refuses a config that is not JSON, naming the file", async () => {
    await expect(loadLevelConfig(await repoWith("{"))).rejects.toThrow(".orca/level.json is not JSON");

    // Correction 1, E2-2: .orca/level.json existing as a directory (EISDIR) is a distinct "cannot be read"
    // branch from the missing-file (ENOENT) default path above.
    const repo = await mkdtemp(join(tmpdir(), "orca-level-config-"));
    await mkdir(join(repo, ".orca"));
    await mkdir(join(repo, ".orca", "level.json"));
    await expect(loadLevelConfig(repo)).rejects.toThrow(LevelConfigRejection);
    await expect(loadLevelConfig(repo)).rejects.toThrow(".orca/level.json cannot be read");
  });

  it("refuses an unknown key instead of ignoring it", async () => {
    await expect(loadLevelConfig(await repoWith(JSON.stringify({ t3: 1 })))).rejects.toThrow(LevelConfigRejection);
  });

  // #709 rewrote this case: with share defaults a lone token t1 is not comparable to t2 until a window is known,
  // so the load-time refusal applies when both thresholds use the same form.
  it("refuses t1 at or above t2 when both use the same form", async () => {
    await expect(loadLevelConfig(await repoWith(JSON.stringify({ t1: 450_000, t2: 450_000 })))).rejects.toThrow(
      "t1 (450000) must be below t2 (450000)",
    );
    await expect(loadLevelConfig(await repoWith(JSON.stringify({ t1: { fraction: 0.5 } })))).rejects.toThrow(
      't1 ({"fraction":0.5}) must be below t2 ({"fraction":0.45})',
    );
  });

  it("refuses a window share outside (0, 1]", async () => {
    await expect(loadLevelConfig(await repoWith(JSON.stringify({ t2: { fraction: 1.5 } })))).rejects.toThrow(LevelConfigRejection);
  });
});
