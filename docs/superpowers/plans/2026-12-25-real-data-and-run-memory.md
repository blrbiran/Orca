# Plan: the real-data criterion (#806) and memories by goal

Orca session `c0a392e9`, 2026-12-25. Two independent changes, in this order.

**A. Real data** (`../specs/2026-12-25-real-data-criterion-design.md`)
1. `REAL_DATA_RULE` in clarify version 7, in the single and the several-directories frame; golden prompt and version tests.
2. Paid runs of the shipped text: positives, negatives, an answer that names the place, splits; one end-to-end run.
3. Affected gate, its deferred files, fast-forward into main.

**B. Memories by goal** (`../specs/2026-12-25-run-memory-by-task-design.md`; ccmem's plan `2026-12-25-run-memory-one-ranking.md`)
1. One parser for `orca-run-memory-v2`; the goal on stdin; fixed failure codes. Tests: `ccmemExport`, `bundle`.
2. No order, filter or switch of Orca's own; the evaluator goes. Tests: `memoryEnvelope`, `outcomeOutbox`.
3. Both real programs together; old with new in each direction.
4. Affected gate, its deferred files; merge ccmem first, then Orca; deploy.
