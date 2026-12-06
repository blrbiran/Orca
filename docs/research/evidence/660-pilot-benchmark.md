# 660 pilot interleaved benchmark

Clone `/private/tmp/orca-644-local-clone.I7QGeS/orca`, Node 22.23.4, `TMPDIR=/tmp`,
`vitest run --maxWorkers=1 --reporter=dot` on the same two file paths, `/usr/bin/time -p`.
Arm order: baseline merged merged baseline baseline merged (script `bench-pilot.sh` in the clone root).

| run | arm | real s |
|---|---|---|
| 1 | baseline (2 files) | 1.39 |
| 2 | merged (1 file) | 0.77 |
| 3 | merged | 0.82 |
| 4 | baseline | 1.18 |
| 5 | baseline | 1.10 |
| 6 | merged | 0.70 |

Baseline median 1.18 s; merged median 0.77 s. Whole-runner wall time including Node startup;
the mechanism is one fewer per-file setup pass (five global setupFiles), not faster assertions.
Load during the run: see `uptime` in the gate logs (~12–22). This is a test-runner measurement,
not a product latency claim; n=3 per arm, interleaved to spread load drift.
