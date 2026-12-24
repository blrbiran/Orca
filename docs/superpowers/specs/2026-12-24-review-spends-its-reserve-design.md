# The requirement review spends the reserve that is kept for it

Session `3cfef477`, 2026-12-24, base `3c164c867`. The person chose this over deleting the reserve and over only lowering it.

## 1. What is wrong

A group that is imported or accepted keeps a `goal-review` allocation: 1,000,000 tokens by default, part of `reserved` from
the first day and mirrored as `group.reviewRemaining`. It was meant for a `goal-review` work item. No code creates one any more;
`claimWork`'s `goal-review` branch is the only place that lowers `reviewRemaining`. The review that does run (the
`requirement-review` group call) asks `boundedGroupGrant` for `limit - used - reserved`, which leaves the reserve out.

- A limit of 1,000,000 funds nothing: the reserve takes it all (`limit-below-allocations`, "no lane can be funded now").
- Tasks can use the rest of the group, and then the review ends `unfunded` and waits for a person while its own reserve is full.
- The forecast adds the whole reserve forever, and also adds each review's real use.
- While a review runs, `reserved` holds its grant, but `assertKnownConservation` does not count it, so every budget command on
  the group is refused `recovery-blocked`. The same holds for the no-change judge.

Measured on the live store: 11 reviews, 6,041 to 48,665 tokens each; the most one group used is 178,525 over four rounds.

## 2. Rules

R1. A review call is funded from the reserve first, then from what the group has left. With `draw` = per dimension
`min(grant, reviewRemaining)`:

- tokens: unlimited group: the ask (600,000), as today. Finite group:
  `min(ask, reviewRemaining + max(0, limit - used - reserved))`; below the 50,000 floor it is `unfunded: tokens`, as today.
- other dimensions: `used + reserved + (grant - draw) <= limit`, else `unfunded: <dimension>`.
- the spend cap is asked for the whole grant, as today: caps count active runs, never the reserve.

R2. The claim moves `draw` out of the reserve and books only the rest anew: `reviewRemaining -= draw`,
`reserved += grant - draw`. The run holds the whole grant, as today.

R3. The reserve is spent first. When the call ends (settled, interrupted or stopped) with `left` of its grant unused, then per
dimension `back = min(left, max(0, draw - (grant - left)))`, `reviewRemaining += back`, `reserved -= left - back`. So a call that
used nothing restores the group exactly, and one that used less than `draw` lowers the reserve by its use and nothing else.

R4. `draw` is frozen in the call's contract (`reviewDraw`), the record the end already reads for the group call. A call claimed
before this change has none: it drew nothing and gives nothing back to the reserve, which is what it did.

R5. Conservation counts the active group calls: `reserved = task commitments + reviewRemaining + live ceilings + the remaining
work grant of every active group call`. A budget command during a review or a judge is then answered on its merits.

R6. The default reserve is 200,000 tokens: above the most one group has used, a fifth of the old one. The person's own value
(`proposal set-budget --goal-review`) is not touched, and neither are groups that exist; those only begin to spend theirs.
Attempts, sessions and time stay (1, 1, one hour): a second round draws those from the group's rest, as every round does today.

R7. The no-change judge is about one task and does not draw on the reserve.

## 3. What does not change

No schema, no migration, no new key on the run or the group. `claimWork`'s `goal-review` branch is left alone: its work kind is
in the stored schemas. A review needing more than the reserve still takes it from the group's rest, so 200,000 is not a cap.
Fields and messages that name `goal-review` keep their names and are now true.

## 4. Failing observations first

1. Finite group, `reserved` = `reviewRemaining` = limit - used: the review is claimed. Today: `unfunded`.
2. Claim, then end unused: `reserved` and `reviewRemaining` equal the values before.
3. `draw` 200,000 of a grant of 600,000, 50,000 used: `reviewRemaining` 150,000 and `reserved` 150,000 higher than tasks hold.
4. Use above `draw`: the reserve ends at 0, never negative.
5. A budget command while a review call is active succeeds. Today: 423 `recovery-blocked`.
6. A call whose contract has no `reviewDraw` ends as today.
7. A fresh import reserves 200,000.

## 5. Rollback

The older code reads every group this writes: `reviewRemaining` below the allocation is already legal there. A call claimed by the
new code and ended by the older one gives its whole unused grant back to the group's rest instead of the reserve: `reserved`
would fall by `draw` more than the group booked. So the panel is not rolled back while a review is active (`orca status` names
running calls), which is the existing rule for every release.
