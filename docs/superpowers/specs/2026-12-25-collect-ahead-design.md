# A round reads its runs' reports a few at a time

Orca session `c0a392e9`, 2026-12-25, base `aa908e447`. The owner chose this work in a question dialog the same day. Evidence:
`docs/research/2026-12-25-concurrent-runs.md`.

## Problem

A driver round visits its runs one after another. For each accepted run, step C starts `ccloop control collect` and waits for it,
0.13 s, almost all of it a Node process starting. A group claims at most one task a round (`replenishStartWakes`), and a
new run moves one step a round. So with n active runs a round costs n reads and the time to start all tasks grows with n squared:
12 s for 10, 37 s for 20, more than 420 s for 40. The machine is idle meanwhile.

**Failing observation.** Eight accepted runs over a port whose `collect` takes 100 ms: the round takes at least 800 ms, and never
more than one `collect` is open.

## Decision

The round starts the reads of the next runs before it reaches them, at most `COLLECT_AHEAD` = 4 ahead of the visit it is
in. The visit takes its run's read and does everything else as before, in the same order, one run at a time. A read holds its place from its start
until it has ended *and* its visit has taken or refused it. That one rule bounds both the open processes and the age of an answer.

- **D1. Only the read moves.** What runs early is `collectReportEvidence(port, envelope, highWater, true)`. It changes no run state, in Orca or
  in ccloop. For a stopped run ccloop may store the stop proof, which is named by its content and safe to repeat (`proveStopped`).
  It opens no evidence reader: that happens at the first `readEvidence`, which stays in the visit. Every write, landing and block
  stays in the visit.
- **D2. Which runs.** A work or single-call run that is `accepted`, has no open handoff request, no `mode`, no `recoveryOf`, and no
  reproduce-first check in progress. Every other path reads for itself, as today.
- **D3. When a read may be used.** At the visit the round waits for the early read to end, then reads the run again. The report is taken only if
  the run would ask the same question now: same state, generation, `executionId`, start envelope hash and `highWater`, and still a run
  of D2. Otherwise it is closed and the visit asks itself. There is no await between this check and the use.
- **D4. An older answer is a correct answer.** The visit already acts on an answer as old as the call took. Events are read from `highWater` and
  booked once by id; a terminal and a stop proof are final; older live and context usage is ignored; progress, transcripts and session
  cleanup are overwritten each round; `undetermined` only starts or checks a ten-minute grace. A `lost` worker is safe because
  `settleLostWorker` collects again before it settles; **that second call must never use an early read**. An early read can say "not
  finished yet" for a run that has just finished; the next round sees it.
- **D5. An early read that failed is dropped, and the visit asks for itself.** Only the visit's own answer or error counts, so retries, blocks
  and error text are as today. (Carrying the error over would block four runs for one moment in which ccloop's file was missing.) The same
  holds if the read cannot be prepared.
- **D6. Nothing outlives the run loop.** However the loop ends (done, stopped, draining, a crash), a `finally` around it waits for reads not taken
  and closes them. They run side by side, each bounded by the port's timeout. No read starts before the loop (raised ceilings are
  delivered first, as today), or once the driver is stopped or the panel drains; the visit in progress still uses the answer it has.
- **D7. No setting.** 4 is a chosen number: a collect is a Node process of some tens of MB that uses a core for 0.13 s, and the machine is also running
  the agents. A run whose visit has come is never read ahead: with one active run nothing
  changes, its failures included (the gate found this: the first version read the visited run ahead too and swallowed its first failure).

## Rejected

- *Visiting runs in parallel.* Steps rely on the order (a breach in one run holds the next; landings of one group are ordered).
- *A long-lived ccloop server.* It would remove the process start itself, but needs a protocol, a lifetime, and version-drift rules in two
  repositories. Not needed for the gain; can still follow.
- *Skipping runs whose files did not change.* Orca would have to know ccloop's private layout.
- *Reading all runs first, then visiting.* The first visit would wait for all, and the last answer would be as old as the round.

- *Not asking a run again within a second of its last answer.* It would cut repeated reads while tasks start, but needs a wake-up of its own and
  makes a finished run wait. Deferred, not refused: this design divides a round's waiting by up to 4, and the growth with n squared
  remains. The measurement decides whether that is still worth solving.

## Not in scope

Step H (runs being stopped), saved-result recovery, `accept`, and failed-run cleanup keep their own serial calls.

## Checks

1. The failing observation above, turned: at most 4 reads ahead beside the visit's own, more than 1 open, and visits in the old order.
2. A run that changes between the read and its visit (new `highWater`; a handoff request opened by an earlier visit) does not get the old answer.
3. A rejected early read has no effect on any run, and there is no unhandled rejection.
4. A round cut by stop, draining or a crash leaves no open read, and closes the ones not taken.
5. The measurement of the research note again, before and after, at 10, 20 and 40, and also with the panel's real 5 s wake interval
   (the note used 50 ms, which it did not say).

## Review

An independent agent reviewed the first text against the code on 2026-12-25: eight findings, all taken except sharing the first `features`
probe between concurrent calls (harmless, once per start). D1 and D3 to D7 above are the revised text.
