# Work-health cost readout (#646)

2026-12-12/13 · Orca session `43674fb0` · product observation: checkpoint commit `b461e0d821e797950adc3aad350f4654fddb08cd` (observation anchor, not current HEAD) · Node 22.23.4 with both installed and explicit exact S14 `8f520378e0f294c2e4adaec389b2ad2537c09051`.

The summary dominates this synthetic historical workload. Do not narrow recovery or change `totalGroups` first: the status endpoint spends nearly all its time building validated per-group summaries, including archived groups. A proposed first slice is to reuse validated ladder and criteria-review candidate rows by parent group in the existing request-local read scope (`src/control/readScope.ts`), keeping the candidate selection, order and per-parent evaluation in `src/control/systemDebug.ts`. Scope reuse to the same snapshot and retain fresh reads outside it. This would bound the two observed repeated queries without a new writer, API, or long-lived cache. Require byte/denial parity for malformed markers, settled and active debug groups, and snapshot replacement, plus a measured improvement. Whether exact summary membership can be maintained without reading historical records is not established by these measurements.

## Verified observations

These are independent section medians, each in ms, over five warmed requests per route/setup; SQL counted in separate runs. No pending archive wake rows for the first three fixtures. Four open groups, twelve tasks and four live runs stayed fixed. SQLite read snapshot, shared cache and call order remained in place. Successful compact responses were byte-equal against the uninstrumented current route for every sample. Work entered each measured section; summary fills the shared cache before overview. No provider spend or production state. Host's installed panel was not used.

| Fixture | Mode | Summary p50 | Overview p50 | Recovery p50 | Handler p50 |
|---|---|---:|---:|---:|---:|
| 0 draft archives | verified | 4.64 | 0.48 | 0.72 | 6.25 |
| 200 draft archives | verified | 72.17 | 0.50 | 0.70 | 73.45 |
| 2,000 draft archives | verified | 719.31 | 0.65 | 0.89 | 721.93 |
| 200 draft archives, 600 pending archive wakes | verified | 76.35 | 0.56 | 8.98 | 85.98 |
| 8 draft archives | verified | 7.83 | 0.47 | 0.71 | 9.04 |
| 8 actual settled archives, no pending wakes | verified | 9.82 | 0.42 | 0.70 | 11.09 |

In the verified 2,000-draft arm, summary made 34,098 of 34,132 counted executions. At 0 and 2,000 archives, verified overview/recovery were 14/19 executions. The largest repeated query shapes included `sysdebug-ladder-*` and `sysdebug-criteria-review-*`, each executed 2,004 times in one request; both use an index range plus a temporary sort. A per-group run-record query has plan `SCAN runs`. SQL counts omit transaction `exec` and are not a scanned-row count. The times do not say which single query contributes how many milliseconds. Other session workloads remain a covariate, not a filter; the controller's ccmem full gate ran in an earlier interval and was not concurrent with either main matrix, although smaller concurrent checks remain possible. The overview window is incremental, not standalone. The CLI exact stdout/stderr/exit and old-peer fallback were checked on equivalent snapshots; no rerouting was shipped. No larger settled arms, 2,000 pending arm, or product parity under malformed input was qualified.

## Reproduce from the preserved isolated clone

- `/bin/bash /private/tmp/orca-646-attribution.vyqxNj/orca/run-646.sh a0 a200 a2000 p200` → exit 0, `.646/r.dSTsmz/{full.log,exit}`; independent readout recomputed warm medians from five `event: "timing"` rows per label/mode with `round > 0`.
- `/bin/bash /private/tmp/orca-646-attribution.vyqxNj/orca/run-646.sh a8 s8` → exit 0, `.646/r.23JKfK/{full.log,exit}`. Settled rows were produced by the real orchestration path with a fixture provider and observed as `settled`, `active=0` plus `done` work item.
- `summary-plans.log` and `a2000-verified-warm-sql.json` under `.646/r.dSTsmz/` hold actual query shapes and counts; `.646/scope.log` shows zero tracked product changes. One earlier run exited 1 on a CLI experimental warning containing a runtime PID; preservation at `.646/r.EUwhIn/full.log`. The final script disabled only that warning in CLI child output. The probe, instrumented copies and bootstrap stay in that private clone and are not shipped.
