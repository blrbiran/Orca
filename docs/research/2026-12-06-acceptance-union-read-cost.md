# Group acceptance union read cost (#644)

2026-12-06 · Orca session `cb24af09` · observed at Orca `626473a2` (`chore(checkpoint): orca-dev-f21bfbe8, level 551761 of 1000000`).

## Question

The base-first plan fixed the group **detail** read's quadratic work (`readScope`). The acceptance path derives the same
group authority through a different entry, `acceptanceCommands`, which is not wrapped in a read scope. Does it pay the
same repeated derivation?

## Method

Same fixture and counters the read-budget guard uses, on the acceptance union entry with `which: "all"`:

Run from the repository root with Node 22.23.4 or 24.22.3. The command used `node --import tsx -e` with the same body. The reproduction uses stdin for readability and adds `finally` cleanup.

```sh
node --import tsx --input-type=module <<'JS'
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-accept-probe-')));
try {
  process.env.ORCA_PERFORMANCE_ROOT = join(root, 'fixture');
  const { buildControlPollFixture } = await import('./tests/control/fixtures/controlPollPerformance.ts');
  const { installControlReadCounters } = await import('./tests/control/fixtures/controlReadCounters.ts');
  const { acceptanceCommands } = await import('./src/control/groupAcceptance.ts');
  console.log('runtime', process.version);
  for (const tasks of [5, 15, 30]) {
    process.env.ORCA_PERFORMANCE_ROOT = join(root, `f-${tasks}`);
    const fixture = await buildControlPollFixture({ liveGroups: 1, archivedGroups: 0, tasksPerGroup: tasks, now: 1791518400000 });
    const counter = installControlReadCounters(fixture.store);
    try {
      const started = performance.now();
      const result = acceptanceCommands(fixture.store, fixture.liveGroupIds[0], 'all');
      const elapsed = performance.now() - started;
      const counts = counter.snapshot();
      const parses = [...counts.parses.values()].reduce((total, count) => total + count, 0);
      console.log(tasks, counts.executions.length, parses, elapsed.toFixed(1), result.checks.length);
    } finally {
      counter.restore();
      await fixture.dispose();
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
JS
```

Both runs exited 0. Logs `/private/tmp/orca-accept-probe.log` and `/private/tmp/orca-accept-probe22.log`. Darwin 25.6.0 arm64 (`uname -smr`). Loads from `uptime` after the runs were 4.51/7.85/7.93 (Node 24) and 5.59/7.53/7.80 (Node 22).

A third execution of the exact command block above (Node 22.23.4) reproduced all three SQL and parse counts
(331/40, 4,891/270, 32,731/990) with elapsed 40.9 / 654.3 / 4,674.9 ms, exit 0. Elapsed time varies between runs;
the counters did not.

Documentation-tree gates at the same commit, exit 0 each: `npm run gate` (`/private/tmp/644-design-gate.log`, which
reports `0 test files selected` because only two Markdown paths changed, plus read budgets ok),
`node scripts/check-deletion-ledger.mjs`, and `node scripts/check-imports.mjs` (11 cycles / 253 files / 1,183 cyclic
edges / 1 boundary violation, all at baseline). No product source was modified in this session.

## Result

| Tasks | SQL executions | work/run body parses | Elapsed (ms), Node 24 | Elapsed (ms), Node 22 |
|---:|---:|---:|---:|---:|
| 5 | 331 | 40 | 42.3 | 43.3 |
| 15 | 4,891 | 270 | 621.2 | 626.9 |
| 30 | 32,731 | 990 | 4,151.8 | 4,488.7 |

The counters are identical on both runtimes; only elapsed time differs. Tripling tasks 5→15 multiplies SQL by 14.8×;
15→30 multiplies by 6.7×. Work/run body parses grow as 40→270→990,
i.e. proportional to tasks squared (N² × constant), the signature the detail read had before `readScope`.

## Mechanism (read from source, not inferred from the numbers)

`acceptanceCommands` (`src/control/groupAcceptance.ts:189`) loads every task row and maps
`readConfirmedTaskExecution(store, groupId, taskId)` over them. That reader
(`src/control/executionSnapshot.ts:410`) re-reads the group's proposal and archived plan and validates **every** work
item through `validateRetryGrantSource` on each call. This gives quadratic work-body decoding for N selected tasks in
an N-task group. Each inner retry-source check calls `readBudgetProposal` again, which validates archived contracts
across the group. The nested validations can make SQL and canonical record work grow faster than the body-decode
counter. `landingWatch.ts:94-95` calls the union twice in one pass (landed subset, then `"all"`).

Production callers of the union: `groupAcceptance.ts:301`, `deliveredAcceptance.ts:101`, `landingWatch.ts:94-95`,
`baseCheck.ts:74`, `requirementReview.ts:1085,1270`. These are write/acceptance paths, so they are not covered by the
read-budget guard's three named reads.

## What this does not establish

Each run makes one call per fixture size. Node 22 was run twice (626.9 and 654.3 ms at 15 tasks); the counts matched on every run. This is a work-shape observation, not a latency claim, and not a measured production acceptance pass. No fix was
attempted and no criterion was changed in this session. The elapsed column is reported only to show the scale of the
repeated work; the counters are the evidence.

## Follow-up (2026-12-06, session `644` continuation): the slice landed

`readConfirmedTaskExecution` now validates the group once per synchronous read (`readScope.ts` memo, key
`executions`) and answers each task from that index; `acceptanceCommands` wraps its union in one read scope, and
`acceptanceCommandViews` serves the landing watch's landed subset and its `all` view from a single validation.
The per-task checks are unchanged: the same proposal, archived plan, every work item's retry source, the frozen
snapshot's identity and allocations, each derived contract, the frozen agent entry and skills entry, the same
precedence (a corrupt sibling refuses the whole group), `recovery-blocked` for the same failures.

Re-measured with the same fixture and counters (Node 22.23.4, Darwin arm64, commit `afbaa094`):

| Tasks | SQL before | SQL after | parses before | parses after | elapsed after (ms) |
|---:|---:|---:|---:|---:|---:|
| 5 | 331 | 21 | 40 | 15 | 3.8 |
| 15 | 4,891 | 51 | 270 | 45 | 7.3 |
| 30 | 32,731 | 96 | 990 | 90 | 14.5 |
| 60 | — | 186 | — | 180 | 27.1 |

Cost is now proportional to the tasks the union selects. The routine guard (`scripts/check-read-budgets.mts`) pins it:
15 tasks ≤ 200 SQL, and 4× tasks may not grow SQL or parses by more than 4×. Mutations that remove the read scope, that
remove the memo, and that skip sibling validation each turn a named criterion red (clone `/tmp/644-mut-t6.*`).
