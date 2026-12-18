import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalBytes } from "../../../src/control/canonicalJson.js";
import type { ControlStore } from "../../../src/control/store.js";

/**
 * Tester #717: a committed checkpoint as the store holds one -- its file under the run and its row, the row's body the
 * file's bytes and its hash their sha256 (src/control/committedCheckpoint.ts). Canonical bytes, the form the handoff settle
 * wrote before 2026-12-19, so fixtures also keep that historical form verifying. Synchronous, for use in a transaction.
 */
export function insertCommittedCheckpoint(store: ControlStore, runId: string, checkpointId: string, candidate: unknown): { hash: string } {
  const bytes = canonicalBytes(candidate), hash = createHash("sha256").update(bytes).digest("hex");
  const dir = join(store.stateDir, "checkpoints", runId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `${checkpointId}.json`), bytes, { mode: 0o600 });
  store.db.prepare("INSERT INTO checkpoints(id,run_id,hash,body) VALUES (?,?,?,?)").run(checkpointId, runId, hash, bytes.toString("utf8"));
  return { hash };
}
