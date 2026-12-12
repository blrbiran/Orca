# Attribute work-health read costs (#646)

Orca session 43674fb0, 2026-12-12. The private CLI A/B in the previous handoff identified work-health as the expensive route without attributing its internal cost. This slice qualifies an isolated measurement only. Preserve production readers and response semantics.

## Choice

Measure existing canonical calls before deciding whether to narrow the route. Reusing the open-groups projection directly cannot establish `totalGroups`: the legacy value counts only successfully summarized non-flow groups, including valid archived and closed groups. Skipping unrelated recovery validation could silently change the old blocker count, which is zero when recovery refuses. Do not add a third status derivation or a new projection before proving the input facts and parity. The first eventual optimization should eliminate measured duplicate work inside the same canonical readers when no safe broader replacement exists.

## Qualification contract, after independent review

Use a private ordinary clone, exact S14 installed and verified build identities where needed, and private process, CLI and Git environments. Instrument only the isolated clone's real compact socket handler: non-overlapping summary, overview, needs-you/confirm decoration, recovery, health-fold/schema validation, and residual snapshot/handler time. Report serialization/request totals separately. Preserve the existing synchronous `readOnlySnapshot`, request cache, call order, and response. The overview window is incremental after the summary has filled the cache, not the removable cost of the whole overview. There must be a positive entry witness per window for valid samples.

Use a frozen fixture matrix with fixed open work and 0/200/2,000 historical groups; include independently counted legal settled archive runs and a no-archive-wake primary arm, with unrun archive and pending-wake contrasts separated where feasible. Verify expected state before measurement, full recovery success on timing arms, actual selector readiness and intended fallback. Compare full successful compact bodies for every sample with the unmodified compact handler on the same fixture state. The CLI has a separate end-to-end view; compare its complete output and status only on equivalent snapshots. Record first route call versus repeated warmed route calls, rotate arm order, and distinguish synthetic results from production. Use a light wall-clock probe separately from SQL counters; report prepared statements, executions and rows, and identify any statements such as transactional `exec` not counted. Where a lead matters, record the actual plan, not just statement counts. No thresholds for synthetic milliseconds.

For any later product optimization, qualify refusal as well as success. Include readable and unreadable terminal groups, flow/done-without-mark, dirty/fallback projection, summary-refused cleanup, ownerless/archived/missing/healthy blockers, stale/corrupt recovery inputs, needs-you fallback and confirmation. Keep exact legacy `totalGroups`, error envelope, compact shape and old-panel fallback unless a separate product decision changes them. If no safe direct fold exists, retain it and choose one measured redundant query inside its reader. No production rollout or gain claim follows from this measurement.

## Review disposition

Independent reviewer required separation of the decoration/fold and transaction windows, qualification of real settled history versus retained wakes, exact compact-route oracle, and explicit count/error semantics including unrelated recovery refusals. The qualification contract above takes all four; optional larger fixture arms remain explicitly named if not run.
