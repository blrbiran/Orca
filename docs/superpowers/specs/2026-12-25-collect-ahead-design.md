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

The round starts the reads of the next runs before it reaches them; at most `COLLECT_AHEAD` = 4 are started and not yet taken. The
visit takes its run's read and does everything else as before, in the same order, one run at a time.

- **D1. Only the read moves.** What runs early is `collectReportEvidence(port, envelope, highWater, true)`. It writes nothing, in the
  store or in ccloop. It opens no evidence reader: that happens at the first `readEvidence`, which stays in the visit. Every
  write, landing and block stays in the visit.
- **D2. Which runs.** A work or single-call run that is `accepted`, has no open handoff request, no `mode`, no `recoveryOf`, and no
  reproduce-first check in progress. Every other path reads for itself, as today.
- **D3. When a read may be used.** The visit reads the run again. The early read is taken only if the run would ask the same question
  now: same state, generation, `executionId`, start envelope hash and `highWater`, scoped reads allowed. Otherwise it is closed and the
  visit asks itself.
- **D4. An older answer is a correct answer.** The visit already acts on an answer that is as old as the call took. ccloop's report only moves
  forward: events are read from `highWater` and booked once by id, a terminal and a stop proof are final, a lost worker stays
  lost. An early read can say "not finished yet" for a run that has just finished; the next round sees it. The window of 4
  bounds the age to the visits of the runs just before it.
- **D5. A failed read fails its own run's visit**, with the same error and the same transient-retry count. It never fails another run or
  the round. If the read cannot even be prepared (no profile, unreadable envelope), nothing is started and the visit meets the error
  where it does today.
- **D6. Nothing outlives the round.** However the pass ends (done, stopped, draining, a crash), it waits for reads not taken and closes
  them. `stop()` therefore waits for at most 4 bounded reads instead of 1. No new read starts once the driver is stopped or the
  panel drains.
- **D7. No setting.** 4 is the number of evidence readers the port already allows at once. With one active run nothing changes.

## Rejected

- *Visiting runs in parallel.* Steps rely on the order (a breach in one run holds the next; landings of one group are ordered).
- *A long-lived ccloop server.* It would remove the process start itself, but needs a protocol, a lifetime, and version-drift rules in two
  repositories. Not needed for the gain; can still follow.
- *Skipping runs whose files did not change.* Orca would have to know ccloop's private layout.
- *Reading all runs first, then visiting.* The first visit would wait for all, and the last answer would be as old as the round.

## Not in scope

Step H (runs being stopped), saved-result recovery, `accept`, and failed-run cleanup keep their own serial calls.

## Checks

1. The failing observation above, turned: at most 4 reads open, more than 1, and visits in the old order.
2. A run that changes between the read and its visit (new `highWater`; a handoff request opened by an earlier visit) does not get the old answer.
3. A rejected read hits only its run, once, as a transient failure; the others move on in the same round; no unhandled rejection.
4. A round cut by stop, draining or a crash leaves no open read, and closes the ones not taken.
5. The measurement of the research note again, before and after, at 10, 20 and 40, and also with the panel's real 5 s wake interval
   (the note used 50 ms, which it did not say).
