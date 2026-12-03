# Final Task Result Collection

Orca session `c151418a`, 2026-12-03. Follow-up to `2026-10-10-task-results-design.md` §8, without changing its wire contract.

## Evidence and scope

On the same candidate tree both exact ccloop pins passed the paired file in isolation. The previous integration report did not preserve the reason for its final missing `passed`. A local diagnostic clone delayed only a `task-results` request after revision 2 when the producer had published revision 3. The run settled, but the reader recorded `stale / task-result-rpc-timeout` at revision 2. Separately, the paired file's fixed verifier sleep has allowed its live-observation window to expire before the core probe. Neither fact establishes that #273 caused the gate failure.

## Decision

Keep the current per-RPC deadline and best-effort metadata semantics. At an explicit collector `flush`, after draining the current and dirty jobs, allow **one extra queued job** if the last job failed with `task-result-rpc-timeout` (outer guard) or `control-peer-timeout` (ccloop port). Derive that decision from that job's own outcome, not a stale projection. Concurrent flush callers for the same collector/run share one drain and its deadline. The retry starts from the last admitted cursor and uses the same owner checks and global queue; it does not fabricate `passed` or re-run business work. No retry for invalid, unsupported, ownership, missing, or other failures. Ordinary scheduling retains its existing behavior. Keep the existing 67-second total flush budget, including queue wait, retry and dirty jobs. On expiry or shutdown do not enqueue another job; existing cancellation/ownership fences remain binding. Persistent faults retain explicit stale/unavailable data and allow best-effort cleanup under the existing policy. No schema change and no production provider invocation.

This is narrower than raising every optional RPC deadline (which also lengthens live pressure), or refusing all source cleanup on optional errors (which strands terminal workspaces). It cannot promise retention if the timed reads keep failing. A later redesign of the optional transport is out of scope.

For the paired test, hold fake verify at a test-owned latch while proving `in-progress`, candidate and terminal absence, and available saved bytes. Release only after those assertions, then prove settled and final `passed`. Hold pre-verifier execute in the handoff case only if the same test-owned mechanism can preserve the actual boundary instead of forcing an artificial outcome. The latch has its own deadline and teardown path. No new runtime configuration.

## Acceptance

- Synthetic transient timeout during final flush: action settles independently, one queued retry retains genuine final evidence before destructive cleanup. Permanent timeout retries only once; a validation failure never retries. Test both deadline codes and shared concurrent flush callers. Preserve existing 67-second total queue budget and cancellation coverage; new fault shapes go red before implementation or under isolated named mutations.
- Exact pinned `taskResultPaired.test.ts`: the live assertion holds verify independent of wall-clock delay; the final assertion is unchanged. No test-only production behavior; use a synthetic provider.
- After the implementation gate, stage package and lockfile through `scripts/pin-ccloop.mjs` against published `3c880e8`; run the non-vacuous changed-set gate with an exact clone build and record deferrals/skips. Do not restart the actual panel as a test substitute.

## Independent review resolution, 2026-12-04

- A flush retry uses the original registered run authority, including generation and execution, both at enqueue and start. Stopped/draining/replaced collectors cannot start the extra read. Cancellation diagnostics must not be written under a replacement owner. Verify the absent-registration case at deletion too.
- The first flush establishes the absolute deadline; joins do not move it. Drain ordinary dirty work first, retry only the last timeout once, and drain any ordinary dirty follow-up without replenishing the retry. At deadline synchronously forbid new retry work. Include a queued retry spending the remainder of the original budget, and success of an ordinary dirty follow-up without a gratuitous retry.
- At actual source removal, after the last asynchronous source-identity check, synchronously recheck registration, run identity and absence of a new active/queued result job. If newly scheduled work exists, defer cleanup using the existing outbox retry path; do not delete underneath it. Keep this rule even on the path that began with no registration. Test the cleanup interleaving, not just a direct flush.
- Scope the fake shim to the paired file; hold the real fake-provider call, not a fabricated result. For handoff, release the held execute only after the durable request was delivered to ccloop (`collecting`), not merely accepted by Orca. A teardown path releases the shim; keep the existing assertions and note the human authorization for changing test timing.
