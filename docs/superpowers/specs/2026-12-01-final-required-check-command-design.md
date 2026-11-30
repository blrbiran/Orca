# Show the final required check in the group brief (#605)

Design for Orca session `a166a5aa`, 2026-12-01, based on `docs(handoff): the ccmem expiry/attribution half is implemented and migrated`. The CLI and board should name the required check that ended the task's current run once Orca has admitted its verification evidence.

## Approach

The driver records the terminal cause and `finalAttempt` at step C. `drive.lastFailure` describes a rejection after which ccloop retried, so it can refer to an earlier attempt. An asynchronous brief-only artifact read could reuse `finalRejectionOf` but leaves the synchronous board card without the same fact. Putting the command in the ccloop terminal response would require coordinated protocol updates and a new pin. Use the existing collector, which already checks the run owner and hashes before admitting verification evidence and invalidates the group's projection when it admits a page.

Decode completed verification using the existing verifier schema. For a rejected `required-check-failed` verification with a nonempty command, store an optional bounded display summary beside the verification observation in the task-results row. The summary is admitted atomically with that observation. Make the display one line, remove terminal controls, and cap it at 512 UTF-8 bytes. Treat it as data throughout. Existing verification parsing, `readOwnedTaskResultEvidence`, and prior-failure behavior keep their existing contracts.

The card reads the summary for the currently displayed required-check failure only. Match the stored and manifest identities to the current run (group, work item, run, generation, graph and target versions, execution, and envelope). Require the driver's terminal verify cause and positive `finalAttempt`. Use the newest admitted verification observation of that exact attempt and require a failed verification with a valid summary. Keep the field optional when evidence has not arrived or the row predates summary capture. A stale or unreadable row should leave the command absent and the existing recovery actions visible. The card performs one keyed local store read for the displayed failure. No front-end round trip or evidence-file load is needed.

Expose an optional `failingCommand` in `card.firstFailure`. Print it as its own labelled line in the CLI and render it as text in the board. Keep the existing base-red lines and retry/accept-attempt behavior. Linking the observed check to a base-red policy decision is a separate change that needs exact command identity and must not use truncated display text. No schema migration or repin is required.

## Acceptance

- A collector fixture with different commands in attempts 1 and 2 publishes only attempt 2's command in the brief/card when `finalAttempt` is 2. Before evidence admission the field is absent and the existing exit is available. Page admission advances the projection.
- An earlier-only, foreign-identity, unavailable, or malformed verification contributes no command. A newer non-failing verification for the same attempt prevents reading stale failure text. Existing records are readable without a backfill.
- The CLI separates command text from executable `next` and `or` lines. Board renders it with normal text escaping. Verify a long or multiline command is bounded and cannot create a new output line.

## Independent review corrections

- The shipped ordinary loop publishes completed verification for required-check rejection. Verification-only recovery can return the same cause without publishing a task-result verification. It keeps its existing exits with no command summary.
- The collector's preliminary `currentAttemptFact` save also advances the projection. In the admission criterion, pause the evidence read after this preliminary save and check the projection again only after releasing it. Choose the greatest verification revision for the exact `finalAttempt` before checking its verdict or its summary. A newer unavailable or summary-less observation suppresses older text. Compare `taskId` as part of the identity.
- The display formatter flattens CR, LF, NEL and Unicode line/paragraph separators to spaces, strips terminal and bidi controls, and applies the 512-byte cap at a whole UTF-8 character boundary.
