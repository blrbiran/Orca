# A multi-directory delivery waits for its remote off the round

Orca session `c0a392e9`, 2026-12-25, base `b80664588`. The person chose this gap on 2026-12-25. It ends the exception to I1 that
revision 1 of `2026-12-24-remote-delivery-off-the-round-design.md` left (its B1, B2).

## 1. Today

`landMultiDirGroups` is awaited in the driver's round. A group with a `push-target` member talks to that remote three times: it
fetches the base in the pre-check, asks whether the target already holds the commit, and pushes. A remote that hangs stops every
group for up to `ORCA_INTEGRATION_TIMEOUT_MS` each time.

The whole turn cannot simply move to the lane: it may also move a local branch (with the person's checkout) and write the person's
folder, and the round does the same for other groups.

## 2. Design

- **D1. Split by what is touched.** Steps that talk to a remote run on the existing remote lane: the pre-check of a group with a
  carried `push-target` member, and the publication of a `push-target` entry. Steps that move a local branch or write a folder stay in the round.
- **D2. One step machine, two callers.** `landOne` takes `where: "round" | "lane"`. At a step of the other side it stops: the round hands
  the group to the lane, the lane returns and asks for a round. The journal (`landing.pending`) already says which entries are
  done, and is already replayed after a crash, so a hand-over needs no new state.
- **D3. The group is `busy` while the lane holds it**, and the round then skips it before any work on it, as for a single
  repository. The turn reads the group again and repeats the pass's own checks (archived, stopped, reconciling, complete).
- **D4. Order.** The plan's registered order does not change: a push that fails before anything landed still leaves nothing landed.
- **D5. A target that moved is computed again, once, also after something landed.** Rounds now run between two entries of one plan,
  so another group can move a local target in between. Today `moved` after a landing ends `partial` and asks a person, whose answer
  (`retry-rest`) pre-checks the directories that are left. Orca does that itself the first time: the record goes back to `idle`, what
  landed stays in `lastLanded`, and the next turn pre-checks the rest. A second move, or a conflict, asks as today.
- **D6.** Without a lane (a direct caller) everything runs in the pass, as today.

## 3. Invariants

I1 (no round waits for a delivery's remote) now has no exception. I2 to I5 of the earlier spec hold: one action per group, one lane,
unchanged records, `stop()` waits for the lane, a crash point on the lane ends the driver.

## 4. Checks, each with the mutation that turns it red

1. A multi group whose push never answers: another group's run is claimed and advances. The same with a hanging fetch.
   Mutations: publish in the round; pre-check in the round.
2. While it hangs, no second turn of the group starts. Mutation: `busy` ignored.
3. Plan `[push, local, place]`: the local branch and the folder are written in a round, never on the lane. Mutation: lane does not stop.
4. A local target moved between two entries after one landed: the rest lands with no person; moved twice: `partial`.
   Mutations: no second try; try without a limit.
5. Group stopped or archived while queued: nothing is published. Mutation: no second look.
6. Crash after the push and before its record: replay records it and does not push again (existing cases, now on the lane).
