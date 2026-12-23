# Outbox queue classification in health and pruning

2026-12-22 · feedback tranche · base `e0da91e6c` · #768.

## Intent

`delivered=0` means work remains only for queue kinds. RECORD rows are durable history and their old `delivered` bit is not a pending signal. Health counts and record-prune protection must use the existing authoritative kind classification so old records neither look like live work nor pin unrelated payloads forever.

## Approaches

1. Filter the panel health count but leave prune blocked. This fixes the displayed number while retaining the wrong cleanup behavior.
2. Reinterpret/backfill old RECORD rows to delivered=1. This changes durable history without an actual consumer and creates a needless data rewrite.
3. **Recommended:** apply the existing `OUTBOX_QUEUE_KINDS` list to both readers. Make `recordPrune` query only undelivered queue IDs/kinds/body, preserving reference checks for actual queues. Keep unknown kinds conservative for the rows they name; never classify unknown as record or queue by default.

## Read and index shape

The durable partial index `outbox_undelivered` currently indexes all `delivered=0`. Add an additive partial index on `kind` for `delivered=0`, then use it for the health count and prune's queue-only body read. Derive placeholders and kind parameters from `OUTBOX_QUEUE_KINDS`; do not copy the list into a second SQL constant. An explicit `INDEXED BY` is acceptable only if the migration supplies the named index and plan tests verify both queries; otherwise query-plan results must demonstrate SQLite uses the index under production-shaped cardinalities.

In a synthetic in-memory SQLite check with 100,000 rows, 2/3 undelivered and 10% queue rows, the kind index changed health count median from about 1.3ms to 0.16ms over seven observations and changed candidate body fetch from table scan about 19ms to indexed lookup about 6.5ms. This is a CPU/memory-only fixture, not real-store evidence. The partial index adds one small entry per undelivered row, updates on queue settlement, and requires a normal additive schema migration. Before acceptance, repeat with realistic mix and verify the production query plan; if the real store/cardinality does not justify it, omit the index and keep correct classification with the existing index.

## Boundaries

No outbox rewrite, deletion, attempt to infer whether a RECORD was consumed, protocol change or queue state transition. Keep orphan/artifact reclamation's current shared kind semantics. `schedulerWakes` is independent and remains counted. Unknown outbox kind remains a diagnostic problem and conservatively protects only the records it explicitly names.

## Acceptance evidence

A health fixture containing undelivered QUEUE and RECORD rows counts only queues; delivered queue rows do not count. Record-prune fixtures prove RECORD references do not block unrelated eligible snapshots, queue references still block, unknown kinds follow the conservative case, and a queue that changes after planning cannot be pruned using stale evidence. Assert the kind list feeds both SQL paths. Prove the old record body remains byte-identical. Check the migration is additive and its rollback/read compatibility against the supported previous store. Capture the no-filter and filtered `EXPLAIN QUERY PLAN` output plus bounded synthetic timing/spread; do not report these as production latency.

## Cost and decision

The new index trades a small amount of space and write work for filtering health/prune through matching queue kinds without materializing every historical record body. No backfill is needed: index creation only changes access paths, not row content or `delivered`.

## Independent review disposition (2026-12-23)

Health counts undelivered known QUEUE kinds only; its strict response shape is unchanged. Prune reads undelivered rows excluding known RECORD kinds, retaining both QUEUE and unknown kinds. Preserve the existing conservative substring reference check on both row ID and body for those rows, including when the body cannot be decoded. An unknown row can therefore block pruning of a matching snapshot with the existing reason, but does not become a counted queue item. Do not broaden the pruning change to delivered unknown rows or introduce a new health field. Keep the in-transaction replan.

The queue-only body benchmark above does not qualify the final prune query. Land the correctness change with the existing index unless an isolated measurement of the exact revised SQL, with all three classes, warrants an index. If justified, install an idempotent read-path index through `readPathIndexes`, not a new schema marker; do not force it in a query that may run on a store without it. The correctness acceptance does not depend on the optional index.