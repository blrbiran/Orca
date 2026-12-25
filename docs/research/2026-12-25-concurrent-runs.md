# How many tasks can run at the same time

Orca session `c0a392e9`, 2026-12-25, Orca `466bfc5da`, ccloop pin `d6a43344`. Machine: 10 cores, 32 GB, macOS; load average 8 to 23
during the runs, most of it other programs.

**Answer.** About 20 on this machine today, and Orca's own driver sets that limit, not the machine. The earlier figure, 1,700 from
the process limit, was only calculated and has no practical meaning.

## Method

One group of N independent tasks, the real driver and the real ccloop, an isolated state directory, and a scripted agent that
sleeps in its execute phase so that all are held there together. The harness is beside this file (`-harness.ts.txt`; it was run as
a test file in a throwaway clone). The process sampler ran in a separate process once a second.

## Results

| N | hold in execute | runs | all claimed | all in execute | all finished | most together | failed |
|---|---|---|---|---|---|---|---|
| 3 | 5 s | 1 | 0.8 s | 3.0 s | 20 s | 3 | 0 |
| 10 | 20 s | 3 | 6.5 to 6.9 s | 11.7 to 13.3 s | 70 to 72 s | 10 | 0 |
| 20 | 90 s | 2 | 27.2, 27.6 s | 36.6, 38.4 s | 251, 253 s | 20 | 0 |
| 20 | 30 s | 1 | 27 s | 80 s | 191 s | 18 | 0 |
| 40 | 50 s | 1 | not in 420 s | not in 420 s | 8 of 40 in 420 s | 21 | 0 |
| 40 | 160 s | 1 | not in 420 s | not in 420 s | none in 420 s | 35 | 27 |

The 27 failures are the harness's own: it held the agent for 160 s and the contract allows an attempt 120 s. The two rows for 40 were
stopped at 420 s. In no run did a process fail to start or a store write fail.

## What limits it

**The driver visits its active runs one after another, and each visit starts a ccloop process and waits for it** (`for (const runId of
visitOrder(...)) await advance(...)`, `executionDriver.ts`). One collect takes 0.13 s. With 20 runs there were 646 and 644 collects,
83.6 and 83.3 s of waiting; with 10 runs 138 and 136 collects, 18 s. So a round grows with the number of active runs, every step of
every run waits for a round, and the time to start all tasks grows with the square of their number: 12 s for 10, 37 s for 20, over
420 s for 40. Reading the evidence of finished runs, also one at a time, was another 28 s at 20.

The computer is not busy meanwhile: Orca's event loop was late by 78 ms at the 99th percentile with 20 runs, and its memory stayed near
640 MB.

**After that, memory.** A running task is two processes: ccloop's worker, 80 MB, and the agent. The scripted agent took 51 MB. The
five large `claude` processes running on this machine at the time took 348 to 443 MB each. So about 0.5 GB for each task, and 32 GB
would hold some 50 beside the person's own programs. That number is an estimate from these sizes; no real agents were run. The
process limit (5,333) and the file limit (245,760) are far away.

## Recommendation

1. Collect from all active runs at once, a few at a time, before the round visits them; the writes stay in the round, one by one. This
   needs a design of its own, because the order of steps within a round is relied on. Expected effect: a round's waiting falls by
   about the number collected at once.
2. No limit setting now. Nothing fails with more tasks; they only start later, and the driver itself holds the number down.
   When (1) is done, measure again with real agents and then add a limit by memory.
