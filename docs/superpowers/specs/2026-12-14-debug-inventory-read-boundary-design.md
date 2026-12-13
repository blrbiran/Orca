# Debug inventory read boundary (#646)

2026-12-14 · continuation of the #646 current-work-health work · base: `docs(handoff): record merged work-health slices and measured read limits`. Candidate for independent review; no deployment, repin or new persistent status.

## Intent and why

`orca status` and every group summary read `escalationsOf` and `criteriaReviewsOf` to show a group's escalation ladder and its criteria-review judges. Both go through `debugCandidatesOf`, which today reads **every** `sysdebug-<kind>-*` group of that kind, parses each body, and only then filters by parent group in JavaScript (`src/control/systemDebug.ts:565`).

Measured on the recorded qualification harness (`node_modules/.health-bench/debug-slope.mts`, Node 22.23.4, private socket, `docs(handoff): record merged work-health slices and measured read limits`):

```text
{"arm":"base","debugRows":0,"debugBodyParses":0,"selectedRunRows":1}
{"arm":"unrelated-archive-debug","debugRows":200,"debugBodyParses":200,"selectedRunRows":1}
{"arm":"add-selected-history","debugRows":200,"debugBodyParses":200,"selectedRunRows":201}
```

One `/open-groups` request decoded 200 unrelated archived debug bodies. The cost scales with **all** debug history, not with what the request asked about. The `runs(group_id)` index (#646, already merged) fixed the runs axis; this slice fixes the debug axis, which is the remaining linear term a selected-group read pays.

## Goals

1. A request that reads one group decodes only that group's debug rows.
2. One implementation: the same `escalationsOf` / `criteriaReviewsOf` path, no second derivation, no new wire field, no new route.
3. Identical results for every existing fixture, including malformed bodies, wrong-kind marks and duplicate task rows.
4. The query is served by an index: its plan must show an index SEARCH for the parent lookup.

## Non-goals

- No `/api/control/work-health-v2`, no CLI negotiation chain, no persistent status table. The V2 design stays recorded and unactivated: it duplicates health semantics for a benefit this slice may already remove. Reopen V2 only on a measurement showing a remaining full-history read after this change.
- No change to `systemDebugGroups` (the pump's own full read), to `V1 /summary` fields, to `totalGroups`, or to recovery refusal semantics.
- No change to the group-history (`readGroupSnapshot`) path. A selected group's own old runs stay in scope and are measured, not reduced, here.

## Approach chosen

Push the parent selector into SQL and keep the existing parse/validate/skip logic behind it.

- Add a non-partial expression index over the stored debug parent id, built with the same writable-open mechanism as the other read-path indexes (`readPathIndexes` in `src/control/migrations.ts`, `CREATE INDEX IF NOT EXISTS`, idempotent, no schema step):

  ```sql
  CREATE INDEX IF NOT EXISTS groups_debug_parent
    ON groups(CASE WHEN json_valid(body) THEN json_extract(body,'$.systemDebug.source.groupId') END)
  ```

  A partial index keyed on `id GLOB 'sysdebug-*'` was measured and rejected: SQLite does not reason over GLOB when deciding whether a query implies the partial predicate, so the plan fell back to a scan. A non-partial expression index keeps one entry per group (a few hundred) and is matched exactly.

- `debugCandidatesOf(store, kind, groupId)` reads

  ```sql
  SELECT id, body FROM groups
  WHERE (CASE WHEN json_valid(body) THEN json_extract(body,'$.systemDebug.source.groupId') END) = ?
  ORDER BY rowid
  ```

  then applies the **existing** parse, `readSystemDebugMark`, kind check and task-id check. The SQL is a superset selector on the parent alone; every rejection that exists today still happens on the same input. Rows with invalid JSON extract NULL and never match; rows with a valid JSON but an invalid mark still reach the same skip-on-validation-error path.

- Drop the per-snapshot `snapshotInventories` WeakMap and the `readSnapshotOf` branch in this function. With the index, the "inventory" is not needed: one lookup per (parent, kind) is bounded to that parent's 0–3 rows. A request-scoped memo keyed by parent and kind keeps the duplicate `escalationsOf` + `criteriaReviewsOf` call from issuing two identical statements in one read; outside a read scope it recomputes, which is what the snapshot-scope test already asserts about scopes.

- `systemDebugGroups` keeps its `rowid`-ordered multi-prefix read: the pump genuinely wants every debug group.

## Why not the alternatives

- **Filter in JS after a narrower prefix read** (for example one prefix per kind and a shorter LIMIT): still decodes unrelated rows; the slope is in decoding, not statement count.
- **Memoize the full inventory per snapshot** (the current shape): removes repeats inside one request but keeps the O(all debug history) cost on the first read of every request, which is precisely the measured slope.
- **Materialize a parent column on the group**: a schema change plus a second owner of the derivation; rejected for the same reason V2's status table is rejected.

## Contract details

- Index definition lives in `readPathIndexes` so every writable open installs it; read-only opens of an older store keep the legacy scan until a writable process (panel or CLI write) opens the store. `CREATE INDEX` through this path is already how `runs_by_group` shipped.
- `readSystemDebugMark` and its error codes are unchanged. `criteriaReviewTerminalDependents` is unchanged.
- The SQL selector and the mark schema must not drift: the test that pins the query plan also pins the selector expression text through the index definition and the query, so a rename of `body.systemDebug.source.groupId` fails both.

## Acceptance

1. Query plan: for both kinds, `EXPLAIN QUERY PLAN` of the parent lookup contains `SEARCH groups USING INDEX groups_debug_parent`.
2. Equivalence: on one store containing unrelated, wrong-kind, malformed-JSON, malformed-mark, no-task, duplicate-task and archived rows, `escalationsOf` / `criteriaReviewsOf` return the same arrays before and after the change, in rowid order (the existing `controlSummaryDebugInventory` expectations become the golden).
3. Read boundary: with N unrelated archived debug groups, one `/open-groups` request (or the equivalent `readOpenGroupSummary` call) decodes only rows whose parent is a selected group. Witnessed by `installControlReadCounters` counting `groupParses` for `groups:sysdebug-*` keys, not by response size.
4. No regression: the malformed-but-matching mark still throws where it throws today (`group-archived-invalid` in `criteriaReviewsOf`); unrelated malformed marks are still skipped silently.
5. Gate: affected `npm test` on candidate and on the merged tree; typecheck 0; import-boundary gate 0.

## Qualification notes

- The harness must show the two arms separately: unrelated archived debug history, and the selected group's own inactive runs. This slice claims the first only.
- No provider call, no live panel, no production store in the measurement.

## Correction after independent review (controlling)

Do not admit the first draft's parent-only selector. Preserve the kind's exact prefix and the JavaScript mark validator, parent comparison and rowid order. SQLite JSON and JavaScript disagree on duplicate keys and depth. These are real inputs to existing readers, not a proven store invariant. A narrow selector must not change the older result under either parent.

Qualify a partial derived expression index, populated only for the two existing ID-prefix populations. Its parent key is non-null only if SQLite certifies valid JSON, no Unicode escapes anywhere in the body (conservatively escapes that can spell a path key or alter a string value), exactly one raw spelling of `systemDebug` in the body, of `source` in the extracted mark object and of `groupId` in the extracted source object, and a text parent. String-content coincidences may force fallback, never exclusion. Use lazy `CASE`, not evaluation order of `AND`, before extracting from a possibly invalid object; absent, ambiguous or over-depth values yield SQL NULL. A read unions the equality and NULL ranges within the same kind, and passes all returned rows through the original JS validator and parent comparison. Select with `INDEXED BY` only in normal stores where writable-open installs the index, otherwise preserve the original prefix scan on the same connection. No request-wide memo; if retaining memoization, it is confined to the actual SQLite snapshot token, never the ordinary read scope. No cap on a selected parent's history, or on ambiguous rows. Keep this approach only if actual plans search both ranges and normal product fixtures do not migrate the history cost into the NULL arm. If compatibility or the read/write budget cannot be proven, retain the original reader and document the rejected candidate.

Add positive return/parse witnesses on the actual private socket open-groups route, duplicate-key/escaped-key/over-depth parity against the old reader, absent-index behavior, and skewed post-ANALYZE plans. Measure the two independent archive axes and same-durability write overhead, not just bytes returned or a fresh empty query plan. No V2 switch in this slice.

### Code review disposition

The expression and index DDL live alongside `readSystemDebugMark`, not in a new Web-reachable file. The import gate initially refused the extra source (93 vs cap 92); the final graph remains 92. Escape tests contain an actual backslash, including a differently attributed duplicate; raw NUL is also sent to the conservative branch, preserving the existing Node binding's text behavior. Writable open installs the derived index before publishing its store; cached statements and index presence last for the connection. Offline index replacements require a reopen, not a hot repair on a serving connection. Missing or differently defined indexes at open still select the old reader. In a Node 22.23.4 isolated v28 round trip, the old code opened the new indexed store, moved a debug row to another parent and inserted valid and malformed rows, then the new code read back the exact parents and `quick_check` was `ok`. This is not a live rollout drill.

A verified-membership private `open-groups` fixture reads no unrelated ordinary debug bodies, but selecting one parent with 200 unrelated NULL-key debug bodies still decoded all 200. The selected group's 201 old run rows still decode. NULL fallback scales with the ambiguous population and can be revisited per selected parent. The fixed-durability SQLite probe with 20,000 debug and 20,000 ordinary groups measures a write cost for debug row updates, not a write speedup. Neither the query probe nor the scoped fixture establishes a whole-status latency win.
