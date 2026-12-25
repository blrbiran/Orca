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

## Update, same day: both recommendations done, and real agents measured

Same session, third round. This section replaces the answer above where they differ; the numbers above stay as the state before.

**Answer now.** 24 real agents ran together and no task failed for want of a process or memory; the driver starts them all in about 40 s. Nothing
larger was run with real agents. Memory is the next limit: 0.42 GB a task was measured, so about 50 tasks on 32 GB beside the
person's own programs, still an estimate.

Two changes were made, each with its own spec: reports are read ahead, four at a time (`2026-12-25-collect-ahead-design.md`), and a
group checks one merge at a time (`2026-12-25-one-landing-check-at-a-time-design.md`).

### Starting: until all N are in execute (scripted agents, load average 20 to 60)

| N | driver's interval | before (`aa908e447`) | reports read ahead (`d1fcc2fc9`) |
|---|---|---|---|
| 10 | 50 ms | 12.8, 13.5 s | 9.1, 11.4 s |
| 20 | 50 ms | 42.6, 50.7 s | 25.3, 33.9 s |
| 20 | 5 s, the panel's | 60.1 s | 33.9 s |
| 40 | 50 ms | 32 of 40 after 130 s | all 40 after 82.5 s |

No run failed. The last two rows are one run each. Part of the first pair for N=10 and N=20 ran beside another test suite, so the spread is wide.

### Real agents (claude-haiku-5-5, ten small text files a task, a check that they are not empty, interval 200 ms)

| N | revision | most at once | last agent ended | last landing after that | peak memory of all task processes | cost |
|---|---|---|---|---|---|---|
| 2 | `d1fcc2fc9` | 2 | - | - | 1.6 GB | 0.05 USD |
| 12 | `d1fcc2fc9` | 12 | - | - | 5.5 GB | 0.19 USD |
| 24 | `d1fcc2fc9` | 24 | 118 s | 270 s | 9.3 GB | 0.43 USD |
| 24 | `b7accbd7b` | 24 | 112 s | 88 s | 10.1 GB | 0.42 USD |

One run each. A fifth run (24, `b7accbd7b`, 0.27 USD reported) was ended by the script at the first blocked run, before most had landed;
the script was changed to let the others finish. Its numbers are not used, except for the finding below. At 24 the memory was: ccloop
4.4 GB, claude 4.2 GB (about 170 MB each, much less than the 348 to 443 MB of the long sessions seen earlier), the script's own output recorder 1.3 GB, which a normal run does not have.

**What limited landing.** Before, every finished run merged and checked on the same tip, one landed, and the others did it again: the gap
between two landings was 19 s with all waiting and 3 s at the end. After, 21 of the 24 landed within 31 s, 1 to 2 s apart. Of the 88 s,
the first 57 went by with only three landings, while the driver took the evidence of the finished runs one after another. That is the next thing to improve, if anything.

**One attempt was lost to the answer's format.** In 6 of 86 execute calls the agent did the work and called it `partial`; three of the six
said that they could not produce the patch text. Five passed their checks anyway. One wrote failure fields without `completionStatus: "partial"`, and ccloop refused the whole answer. See the handoff, "等人定".

### Until all have landed (scripted agents, N=20, 15 s in execute, 5 s interval)

| revision | all finished, in the order before, after, after, before | last start to all finished |
|---|---|---|
| `d1fcc2fc9`, before the landing rule | 162, 193 s | 56, 81 s |
| `b7accbd7b`, after | 146, 126 s | 40, 34 s |

Two runs each, load average 10 to 25, no failure. The gain is smaller than with real agents because the first tasks finish while the last are still
being started: at most 11 to 14 were in execute together, so fewer finished runs waited at once.
