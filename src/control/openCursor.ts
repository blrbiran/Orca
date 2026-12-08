import { ControlError } from "./errors.js";
import type { ControlStore } from "./store.js";

/**
 * #644 #646e open deltas (spec 2026-12-08-open-group-deltas-design.md §2.4): the generation of an open-groups cursor.
 *
 * Every in-process write that can move open membership or a terminal key goes through `groupWrites.ts` and is journaled
 * (Fact A, `tests/control/groupWriteBoundary.test.ts`). Anything else was committed by another connection, and SQLite
 * changes `PRAGMA data_version` exactly then -- never for this connection's own commits (Fact B, measured in
 * journal_mode=DELETE). So a counter of observed changes, per process and per store, tells a cursor whether the journal
 * alone still describes what happened since it. The epoch covers a restart; the counter lives in memory.
 *
 * Call it inside a read snapshot after its first statement, so the value belongs to the rows that read sees; outside a
 * transaction a commit could land between this observation and the reads that follow, so that is refused.
 */
const observed = new WeakMap<ControlStore, { dataVersion: number; generation: number }>();

export function observeForeignCommits(store: ControlStore): number {
  if (!store.db.isTransaction) throw new ControlError("control-projection-transaction-missing");
  const dataVersion = Number(store.db.prepare("PRAGMA data_version").get()?.data_version);
  const seen = observed.get(store);
  if (seen === undefined) { observed.set(store, { dataVersion, generation: 0 }); return 0; }
  if (seen.dataVersion !== dataVersion) { seen.dataVersion = dataVersion; seen.generation += 1; }
  return seen.generation;
}
