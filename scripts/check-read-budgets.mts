#!/usr/bin/env node
// P0.5 of the 2026-12-06 refactor plan: deterministic read budgets for the routine gate.
//
// Routine CI must not depend on wall-clock thresholds (they flake under load). What it CAN pin is the shape of the work:
// how many SQL statements a named read issues, how many times it parses a JSON body, and whether that count grows with
// the number of tasks or with archived history. This script builds a real control store with the repository's own
// fixture, runs the named reads, counts, and exits non-zero when a budget is exceeded.
//
//   node --import tsx scripts/check-read-budgets.mts
//
// The budgets are set from measured values with headroom (see docs/research/evidence/644-read-budgets-baseline.log); a
// change that re-introduces a quadratic read (task count squared) or a history-proportional health read fails here.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await realpath(await mkdtemp(join(tmpdir(), "orca-read-budget-")));
process.env.ORCA_PERFORMANCE_ROOT = join(root, "fixture");
const failures: string[] = [];
const note = (line: string): void => { console.log(line); };

try {
  const { buildControlPollFixture } = await import("../tests/control/fixtures/controlPollPerformance.ts");
  const { installControlReadCounters } = await import("../tests/control/fixtures/controlReadCounters.ts");
  const { readControlGroup, readControlSummary } = await import("../src/panel/controlViews.ts");
  const { acceptanceCommands } = await import("../src/control/groupAcceptance.ts");
  const { readQueueHealth, readStoreHealth } = await import("../src/panel/panelHealth.ts");

  /** A read's SQL executions and JSON parses, counted from the fixture's own instrumentation. */
  let workload = 0;
  const measure = async (live: number, archived: number, tasks: number, read: (f: any) => void) => {
    // Each workload gets its own fixture root: the same shape measured twice must not share an existing store.
    process.env.ORCA_PERFORMANCE_ROOT = join(root, `f-${++workload}-${live}-${archived}-${tasks}`);
    const fixture = await buildControlPollFixture({ liveGroups: live, archivedGroups: archived, tasksPerGroup: tasks, now: 1791518400000 });
    const counter = installControlReadCounters(fixture.store);
    try {
      read(fixture);
      const snapshot = counter.snapshot();
      return { sql: snapshot.executions.length, parses: [...snapshot.parses.values()].reduce((a, b) => a + b, 0),
        groupParses: [...snapshot.groupParses.values()].reduce((a, b) => a + b, 0) };
    } finally { counter.restore(); await fixture.dispose(); }
  };

  // 1. A group detail read is linear in tasks: 50 tasks must not cost what 1,250 would (the old O(N^2) did).
  const detail15 = await measure(1, 0, 15, (f) => readControlGroup(f.store, "gate", f.liveGroupIds[0]!));
  const detail60 = await measure(1, 0, 60, (f) => readControlGroup(f.store, "gate", f.liveGroupIds[0]!));
  note(`group detail: 15 tasks -> ${detail15.sql} SQL, 60 tasks -> ${detail60.sql} SQL`);
  if (detail15.sql > 300) failures.push(`group detail (15 tasks) issued ${detail15.sql} SQL (budget 300)`);
  if (detail60.sql > 4 * detail15.sql) failures.push(`group detail SQL grew ${(detail60.sql / detail15.sql).toFixed(1)}x for 4x tasks (budget 4x; a quadratic read fails this)`);

  // 2. The summary is linear per group, not quadratic in the store's size.
  const summarySmall = await measure(4, 4, 10, (f) => readControlSummary(f.store, "gate", null));
  const summaryLarge = await measure(16, 16, 10, (f) => readControlSummary(f.store, "gate", null));
  note(`summary: 8 groups -> ${summarySmall.sql} SQL, 32 groups -> ${summaryLarge.sql} SQL`);
  if (summaryLarge.sql > 4 * summarySmall.sql) failures.push(`summary SQL grew ${(summaryLarge.sql / summarySmall.sql).toFixed(1)}x for 4x groups (budget 4x)`);

  // 2c. One group body parse per group read, not two (#644 S4): the detail reader and the authority reader parse the
  // same stored body; sharing the parse is what this budget keeps. The counter counts body text parses, so a
  // reintroduced second parse shows up as ×2 exactly.
  note(`summary group-body parses: 8 groups -> ${summarySmall.groupParses}, 32 groups -> ${summaryLarge.groupParses}`);
  if (summarySmall.groupParses !== 8) failures.push(`summary parsed 8 group bodies ${summarySmall.groupParses} time(s); every group body is parsed once per read (#644 S4)`);
  if (summaryLarge.groupParses !== 32) failures.push(`summary parsed 32 group bodies ${summaryLarge.groupParses} time(s); every group body is parsed once per read (#644 S4)`);

  // 2b. The acceptance union is one group validation per read: linear in tasks, never quadratic (#644).
  const accept15 = await measure(1, 0, 15, (f) => acceptanceCommands(f.store, f.liveGroupIds[0]!, "all"));
  const accept60 = await measure(1, 0, 60, (f) => acceptanceCommands(f.store, f.liveGroupIds[0]!, "all"));
  note(`acceptance union: 15 tasks -> ${accept15.sql} SQL / ${accept15.parses} parses, 60 tasks -> ${accept60.sql} SQL / ${accept60.parses} parses`);
  if (accept15.sql > 200) failures.push(`acceptance union (15 tasks) issued ${accept15.sql} SQL (budget 200)`);
  if (accept60.sql > 4 * accept15.sql) failures.push(`acceptance union SQL grew ${(accept60.sql / accept15.sql).toFixed(1)}x for 4x tasks (budget 4x; a quadratic read fails this)`);
  if (accept60.parses > 4 * accept15.parses) failures.push(`acceptance union parses grew ${(accept60.parses / accept15.parses).toFixed(1)}x for 4x tasks (budget 4x)`);

  // 3. The health read is bounded and history-independent: its cost must be the same with 40 archived groups as with 2.
  const healthSmall = await measure(1, 2, 5, (f) => { readQueueHealth(f.store); readStoreHealth(f.store, f.store.stateDir); });
  const healthLarge = await measure(1, 40, 5, (f) => { readQueueHealth(f.store); readStoreHealth(f.store, f.store.stateDir); });
  note(`health: 2 archived -> ${healthSmall.sql} SQL, 40 archived -> ${healthLarge.sql} SQL`);
  if (healthSmall.sql > 20) failures.push(`health read issued ${healthSmall.sql} SQL (budget 20)`);
  if (healthLarge.sql !== healthSmall.sql) failures.push(`health SQL changed with archived history (${healthSmall.sql} -> ${healthLarge.sql}); it must be history-independent`);

  if (failures.length > 0) {
    console.error(`read budgets: ${failures.length} failure(s):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log("read budgets: ok");
} finally {
  await rm(root, { recursive: true, force: true });
}