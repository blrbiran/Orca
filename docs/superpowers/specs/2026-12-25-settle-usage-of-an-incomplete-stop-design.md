# Unknown usage is settled whether or not the checkpoint is whole

Orca session `c0a392e9`, 2026-12-25, base `b80664588`. The person chose this gap on 2026-12-25. It builds "Rule 3" of D4 in
`2026-12-23-group-dead-ends-design.md`, which that spec left out for want of a disposition.

## 1. Today

A handoff stop ends a run `settled-unrecoverable`, and its request keeps the reasons joined by `;`. `task settle-usage` takes the
run only when the reason is exactly `usage-unsettled`. With `usage-unsettled;missing:submodule:vendor` it refuses
(`stopped-handoff`), `task retry` refuses (`usage-unknown`), and the group claims nothing while a run's usage is unknown. In a
group with a token limit the only way out is to archive the group, sibling tasks included. In a group without one, Orca's own
settlement is refused for the same reason.

## 2. Rule

**Settling the usage gives the state the stop would have reached had the usage been known.** Two facts decide it: the reasons that
remain once `usage-unsettled` is taken away, and nothing else.

- **R1. Reasons remain** (`missing:…`, `snapshot-missing`, `unresolved-requests`): disposition `unrecoverable`, new. The charge is
  booked by the acknowledgement as for every other settlement. The run stays `settled-unrecoverable`, `recoverable: false`; its
  failure code and its request's become the remaining reasons. That is exactly the record of a partial stop with known usage, so
  `task retry` (D4) takes it with no change of its own, and a selection for continuation is still refused.
- **R2. No reason remains**: `recovered` or `released`, as today, byte for byte.
- **R3. Reservations.** Under the optional policy the stop kept the reservation (allocations `unknown`): the settlement releases
  what is left of it once, makes the allocations `terminal` and marks the work item `fundingReleased`. Under finite-legacy the stop
  already released it: only `used` grows.
- **R4. The task's own budget.** A remaining-grant charge is the group's, not the task lineage's, for `unrecoverable` as it is for
  `recovered`: otherwise the retry it exists for is refused as over budget. The group's limit still decides whether a new run fits.
- **R5. Proof.** The marker names the request, the full earlier failure code, and the checkpoint's id and hash. The checkpoint must
  belong to the run, carry its isolated stop proof, and every artifact it *does* name must be present. What it says is missing is
  not required: that is the reason it is unrecoverable. `hasValidUsageSettlement` checks the same, and that the request still
  carries the remaining reasons.
- **R6. A run whose outcome was `succeeded`** but never landed is taken too: with known usage it is retried the same way.
- **R7. Orca's own settlement** (no token limit) goes through the same admission, so there no person is needed.
- **R8. Advice** follows the admission, as today: the row names `settle-usage`, then `task retry`.

Not covered: a usage event past a gap (`run-usage-pending`), and an abandoned run whose only reason is unknown usage; both keep
their present refusal.

## 3. Compatibility

An older release does not know the disposition or the longer failure code in a marker and answers `recovery-blocked` for the
group. No migration. Nothing already stored changes meaning.

## 4. Checks, each with the mutation that turns it red

1. Both funding modes: stop with unknown usage and a submodule, resume, settle, retry, a new run lands. `used` grows by the charge;
   `reserved` equals that of the same stop with known usage. Mutations: release twice; do not release.
2. After the settlement a continuation of that run is still refused. Mutation: disposition `recovered`.
3. A retry after a remaining-grant charge is not refused for the task's own budget. Mutation: drop R4.
4. The marker is refused once the request, the checkpoint or a named artifact no longer matches. Mutations: one each.
5. No token limit: the driver's round settles it with no command. Mutation: admission as before.
6. A succeeded, unlanded run. Mutation: keep the `succeeded` refusal.
7. A failed run is settled the same way; the existing `recovered` and `released` suites pass unchanged.

## 5. Revision 1 (independent review by a subagent of session `c0a392e9`, 2026-12-25; where it differs, this section rules)

The rule of §2 stands and is now applied to every stop, not only to those with a second reason:

- **A1. R2 changes.** A stop whose only reason is unknown usage and whose checkpoint is whole is `recovered` also for a failed run
  under the optional policy, and for a `succeeded` run that never landed. Both used to be refused for good. `released` stays the
  answer for a failed finite-legacy run.
- **A2. The remaining reasons are derived from the checkpoint**, by the function the stop itself uses (`checkpointStopReasons`), not
  by editing the stored string. The settlement and `hasValidUsageSettlement` compare the request with it.
- **A3. The evidence depends on the disposition** (`settlementEvidence`): a whole checkpoint for `recovered`, the run's own incomplete
  one for `unrecoverable`. The panel's advice asks the same function, so it never names a command that will be refused.
- **A4. An optional-policy stop gives back the whole reservation it kept**, also for a run whose worker was lost and which is
  charged less than its remainder; the rest used to stay reserved.
- **A5. Compatibility.** In a group whose settlement Orca already sent and was refused, the refusal is a stored command row and is
  not sent again: a person runs the one command the list names. An abandoned run stays refused, whatever its reasons (ruling of
  2026-11-18).
- **A6. Evidence that is gone** (an artifact the checkpoint names) refuses with `run-stop-proof-required`; the advice is then to
  archive.
- **Criteria changed** (rewriting was authorised for this round): in `partialHandoffRetry.test.ts` "archiving is the only way when
  the usage is unknown and the checkpoint is incomplete too" now settles and retries; the archive advice is checked with missing
  evidence. In `softModeLoopRunSettlement.test.ts` the failed optional-v1 stop is settled; O16's permanent admission refusal is
  checked with an abandoned run.

**After the code review (2026-12-25).** A `succeeded` run that never landed and whose checkpoint is whole is `recovered` (A1), and its
row lists `task continue` and `task retry`; the retry was refused. It is now taken where the reservation was released (the optional
policy), and its receipt names the attempt it discards. Under finite-legacy, once the whole remaining grant was charged, only
`task continue` works; the list still names both.
