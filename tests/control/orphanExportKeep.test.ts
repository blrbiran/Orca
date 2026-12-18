import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportKeepMs, pruneExports } from "../../src/control/orphanGc.js";
import { ORPHAN_EXPORT_DIR } from "../../src/control/orphanRows.js";

// Owned-storage spec 2026-12-18 R2.5 (#670 余项): an orphan export outlives the reclaim it records -- max(ttl, 30) days;
// ttl "off" keeps 30. Mutation: a fixed 30-day keep -> the 40-day export under ttl 45 is removed, red.
describe("orphan export keep window", () => {
  const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 18);
  const at = (days: number) => `${NOW - days * DAY}.sqlite`;
  it.each([[45, [40], [46]], [10, [29], [31]], ["off", [29], [31]]] as const)("ttl %s keeps %j and removes %j", (ttl, kept, removed) => {
    const state = mkdtempSync(join(tmpdir(), "orca-export-"));
    try {
      const dir = join(state, ORPHAN_EXPORT_DIR);
      mkdirSync(dir);
      for (const days of [...kept, ...removed]) writeFileSync(join(dir, at(days)), "x");
      pruneExports(state, NOW, exportKeepMs(ttl));
      for (const days of kept) expect(existsSync(join(dir, at(days)))).toBe(true);
      for (const days of removed) expect(existsSync(join(dir, at(days)))).toBe(false);
    } finally { rmSync(state, { recursive: true, force: true }); }
  });
});
