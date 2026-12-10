# R10-A reuse ceiling (2026-12-10, tree 24104a77)

`node scan.mjs` over every test file with the gate's own `notCacheableReason`. Output in `output.txt`.

Only **101 / 1,476 = 6.8%** of test files can ever be cached under R10-A's conservative rule. The blocker is the code,
not the classifier: 1,127 files reach a module that spawns a process (a child's inputs cannot be hashed), 247 load a
module by a computed path, 1 computes a read path. `src/service/serviceLock.ts` alone reaches 495 tests.

Consequence: R10-A's reuse is capped at ~7% of the suite even on an unchanged tree, so it is **not** the per-round or
per-release order of magnitude §9.15 claimed. It is kept for the soundness of selection (a reused result is provably the
same input), not for speed. Widening the rule would cache a green whose inputs it cannot see, which is the failure the
design forbids. The ceiling is a property of the test corpus (nearly every test spawns), not of the tool.
