// Store-copies spec 2026-12-20 (#725): a copy Orca takes is a snapshot whose manifest says why. Tests that used to look
// for `control.sqlite.pre-v<N>-<ms>` / `control.sqlite.bak.<ms>` read the snapshots of one reason instead.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The `.snapshot` files in `dir` whose manifest names `reason`, oldest first. */
export function snapshotsOf(dir: string, reason: "migration" | "carry-over" | "release-switch" | "manual"): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(".snapshot")).filter((name) => {
    try { return (JSON.parse(readFileSync(join(dir, name.replace(/\.snapshot$/, ".manifest.json")), "utf8")) as { reason?: string }).reason === reason; }
    catch { return false; }
  }).sort();
}

/** The automatic snapshot name for a clock reading in ms (`control-<ISO>.snapshot`). */
export const automaticName = (ms: number): string => `control-${new Date(ms).toISOString().replace(/[:.]/g, "-")}.snapshot`;
