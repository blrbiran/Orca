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

## 5. Revision 1 (independent review by a subagent of session `c0a392e9`, 2026-12-25; it replaces D1 to D3)

The review found that a turn on the lane that also writes records needs every guard of the round a second time, and that a
pre-check that has begun a folder's placement cannot be handed over. So nothing is handed over:

- **D1'. The lane only asks.** Two questions go to it: the tips of the `push-target` branches a pre-check carries to (asked
  together, before the pre-check looks at anything else), and one push (which first looks whether the target already holds the
  commit). The question's answer is kept in memory (`multiRemoteAsks`); the group's turn in the round ends, and the round that finds
  the answer goes on from it. All records, local branches and folders are written in the round, by the code that wrote them before.
- **D2'. A question has a name** made of what it was asked about (work-branch tips; the entry and its commit). An answer under
  another name is not used, and an answer the group's next turn does not take is dropped. A lost answer (restart, stop) is asked
  again: reading a tip changes nothing, and a push looks first.
- **D3'. While a question is open the group's turn ends at it.** No second one starts. The lane looks at the group again (stopped,
  archived) before it asks.
- **D5 is narrowed**: on the automatic second try `pending.landed` stays on the record, so a second move is `partial`, as today.
- **B1.** A *checked-out* local branch that moved was refused as `integration-not-fast-forward`, which is no move and got no second
  try. It is now a move.
- **Criteria changed** (authorised for this round): the four cases in `multiDirPartial.test.ts` that expected `partial` at the first
  move now move the target twice.

### After the code review (independent subagent, 2026-12-25; each fault was reproduced)

- **A landing whose plan is done ends `idle`, not `landed`, when a carried work branch moved meanwhile.** Rounds now run while a push
  is open, so a task can land in that time; `landed` would have called the group done and released its dependents without that work.
- What landed stays on the record while the second try's checks run, so a restart there still ends `partial`.
- An archived group drops an answer it has not taken, as a stopped one does.
- Known, older than this change: with three groups landing on one push target at the same time, the third can end
  `multi-dir-target-moved` and ask a person.

*** CORRECTION (Orca session 1eec4433, 2026-12-26, on `main` after "docs(handoff): what was verified on the new pin"; approved by
the human that day) -- "moved twice: `partial`" and the known gap about three groups on one push target no longer hold. A target that someone else moved is nobody's question: Orca computes again at once, and if it moves again
waits 30 s, then 60 s and so on up to 10 min, for as long as it takes. The same now holds for a multi-directory landing whose
remote cannot be read or reached. A person is asked only for what a person can settle: a conflict, a red check, a refused push,
uncommitted changes. `movedBeforeAny` keeps its name for the records already on disk and now counts the tries in a row; what
landed stays landed between them. The old reasons keep their words in the panel for records that still carry them. ***
