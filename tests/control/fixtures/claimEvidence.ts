import type { ControlStore } from "../../../src/control/store.js";

/** A run claimed without the Web claim row, as before the driver: the only kind a shutdown freezes (dead ends spec 2026-12-23 D2). */
export function dropClaimEvidence(store: ControlStore, groupId: string): void {
  const { changes } = store.db.prepare("DELETE FROM outbox WHERE id LIKE ?").run(`work:${groupId}:%`);
  if (Number(changes) !== 1) throw new Error(`expected one claim row for ${groupId}, dropped ${changes}`);
}
