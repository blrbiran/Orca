export type DurableCommandErrorStatus = 400 | 404 | 409 | 422 | 423;

/**
 * Stable V1 classification for errors that are safe to persist as immutable
 * command outcomes. Every other ControlError code must be explicitly classified
 * in the disjoint non-durable catalog below and escape for transaction rollback.
 */
export const durableCommandErrorStatuses = {
  // The raw envelope is already valid when command processing starts. These
  // are the remaining payload/value validation errors that command handlers
  // can discover.
  "control-invalid-stop": 400,
  "control-non-canonical-json": 400,
  "control-non-json-payload": 400,
  // Integration spec §8: a branch or remote name, the remote's existence or its GitHub identity failed the setter's check;
  // the detail names the check.
  "integration-invalid": 400,
  // Control run decisions plan Task 9: the approved undo.how still fails the tier-0 gate (detail: the reason), or the
  // refused entry is invalid for another reason no undo.how can fix (detail: the reason).
  "decision-undo-not-executable": 400,
  "pending-decision-entry-invalid": 400,
  // Debug task plan Task 11 (correction-record / correction-close): the corrections store's and `orca dev correct --close`'s
  // own refusals, booked under their own names (CorrectRejection codes, 1:1). closing-row-refused: the ledger writer
  // refused the closing row (the detail is its reason; an undo.how the tier-0 gate refuses is the usual one).
  "correction-row-invalid": 400,
  "no-chose-instead": 400,
  "close-argument-conflict": 400,
  "target-not-a-git-repo": 400,
  "closing-row-refused": 400,

  // Resource lookup.
  "artifact-not-found": 404,
  // Tester #469 (spec 2026-11-24-artifact-integrity-design.md, revision): the artifact's row is present but its `data`
  // file (or its whole directory) is gone. The detail is the artifact id. Apart from artifact-hash-mismatch (tampering).
  "artifact-data-missing": 409,
  "checkpoint-not-committed": 404,
  "group-not-found": 404,
  "handoff-work-not-found": 404,
  "run-not-found": 404,
  // Tester #732: an unknown schedule id is not found, not a target the caller may not touch.
  "schedule-not-found": 404,
  "start-intent-missing": 404,
  "task-checkpoint-not-committed": 404,
  "work-not-found": 404,
  "command-result-not-found": 404,
  "control-target-not-allowed": 404,
  "route-not-found": 404,
  // Accounts final review: a `repo:<id>` spend cap for a repository the panel does not hold; the detail names the id.
  "spend-cap-repository-unknown": 404,
  // Control run decisions plan Task 9: no pending decision of this group has the id.
  "pending-decision-not-found": 404,
  // Kanban spec §9a: no flagged decision of this group has the id.
  "flagged-decision-not-found": 404,
  // Tester follow-up G §6.3 (#189).
  "allowance-not-found": 404,
  "allowance-request-invalid": 422,
  // Scheduled flows and groups spec §5.6: no plan library entry (or no version of it) has the id; the detail names it.
  "plan-library-entry-not-found": 404,
  // Kanban spec §3.3: add-group-dependency names a prerequisite group that does not exist (detail: its id).
  "group-edge-prerequisite-not-found": 404,
  // Debug task plan Task 6 (correction-debug-open): no stored correction has the id; no configured repository has the
  // correction's projectKey; the decision a correction names is in no ledger source (Task 3's DECISION_NOT_FOUND), or the
  // pending item it names has no control-DB row (Task 3's PENDING_DECISION_NOT_FOUND).
  "correction-not-found": 404,
  "correction-repository-unknown": 404,
  "original-decision-not-found": 404,
  "original-pending-decision-not-found": 404,
  // Debug task plan Task 11 (fix round 1): correction-withdraw's membership guard, the panel withdraw route's own 404.
  "decision-not-found": 404,

  // Kanban spec §3.3, §9a.1: an edge would close a cycle; the dependent already started (an edge would change nothing);
  // the two groups are in different repositories (detail: both repoIds); a second prerequisite not delivered locally
  // (the dependent can stack on only one branch; detail: the ids); a group named as its own prerequisite.
  "group-edge-cycle": 409,
  "group-edge-dependent-started": 409,
  "group-edge-repository-mismatch": 409,
  "group-edge-stack-ambiguous": 409,
  "group-edge-self": 400,
  // Issue #133 (session 3cfc2e73): an archived group named as a prerequisite (it takes no new work, so it may never be
  // done; detail: its id); a start or resume of a group whose prerequisites are not done (detail: their ids, comma-joined).
  "group-edge-prerequisite-archived": 409,
  "group-dependency-unmet": 409,
  // Checks spec 2026-10-22 §2.2: a check setting's value fails its shape or bound (a trigger, a cron); the detail names
  // which. A schedule whose cron fires more often than once an hour (spends review budget unattended).
  "control-argument-invalid": 400,
  "check-schedule-too-frequent": 400,
  // Scheduled flows and groups spec 2026-10-24 §6.1: a schedule start's image param is an absolute path; a fire reads it
  // inside the folder, so only a folder-relative value is storable (the detail names the param).
  "schedule-param-absolute": 400,
  // Checks spec 2026-10-22 §2.4: a 9th scheduled check in one layer (project or global); §4.2: a project value looser
  // than a global lock allows (the detail names the lock); a schedule evaluated in a time zone the host cannot read.
  "check-schedule-limit": 409,
  "check-setting-locked": 409,
  // Scheduled flows and groups spec §5.6: archiving an entry a schedule (enabled or not) still pins.
  "plan-library-entry-in-use": 409,
  // Scheduled flows and groups spec §6.3: a project already has the most schedules it may (8); the detail is the limit.
  "schedule-limit": 409,
  // Flow engine spec §11.2: a project flow setting looser than a global lock allows (the detail names the lock), and a
  // value only the person token may set (irreversible apply-flag; refused from every channel in phase 1).
  "flow-setting-locked": 409,
  "flow-setting-needs-person-token": 422,
  // Flow engine spec §14.2 (plan Task 15): the flow verbs' refusals, the spec's codes verbatim (a `:<detail>` suffix of the
  // kernel's code -- role-unresolved:<role>, flow-param-invalid:<id> -- is the error's detail). `flow-refused`: any other
  // kernel refusal, its code as the detail. `flow-unavailable`: a panel with no execution driver runs no flow.
  "flow-run-not-found": 404,
  "flow-step-not-found": 404,
  "flow-message-target-missing": 404,
  "flow-template-invalid": 422,
  "flow-template-version-missing": 422,
  "flow-param-invalid": 400,
  "flow-answer-invalid": 400,
  "flow-command-missing": 422,
  "role-unresolved": 422,
  "flow-profiles-unresolved": 422,
  "flow-ask-closed": 409,
  "flow-effect-not-staged": 409,
  "flow-effect-closed": 409,
  "flow-plan-stale": 409,
  // Gaps spec §5.5, §13: the step is not one this choice can answer in the running plan.
  "flow-plan-step-not-candidate": 409,
  // Gaps spec §4.7: an upload that is not a png/jpg/webp by its bytes, or larger than 5 MiB.
  "flow-attachment-invalid": 400,
  "flow-run-stopped": 409,
  // Live transcript spec §10.5.1 (plan T1): the child's stop came from a flow pause or note, so only the flow resumes it.
  "flow-pause-resume-via-flow": 409,
  "flow-refused": 409,
  "flow-unavailable": 409,
  "check-time-zone-invalid": 400,

  // Optimistic concurrency, immutable identity, and ownership conflicts.
  // Agent selection spec §6.4 step 3 (W6-12): the selections a confirmation resolves are no longer the ones the
  // operator saw (the previewed selectionsHash, or a layer that moved while ccloop answered).
  "agent-selection-changed": 409,
  // Issue-fixes spec §6.3: archive is refused while the group still has work in motion; each guard has its own code. The
  // detail of archive-stop-pending is `<mode>:<state>`, of archive-call-in-flight `estimate` or `requirement`.
  "archive-call-in-flight": 409,
  "archive-integration-resolving": 409,
  "archive-run-active": 409,
  "archive-stop-pending": 409,
  "artifact-id-conflict": 409,
  "checkpoint-id-conflict": 409,
  "checkpoint-identity-conflict": 409,
  "checkpoint-run-settled": 409,
  "checkpoint-usage-high-water": 409,
  "continuation-identity-conflict": 409,
  // Control run decisions plan Task 9: approve while a run of the group reconciles (the commit would move the tip under
  // it, Review Focus 3); the group branch kept moving past three tries.
  "decision-approve-reconciling": 409,
  "decision-approve-tip-moved": 409,
  // W6 (loop plans spec §5.1): the estimate was built from contracts a set-task-loop change has since replaced.
  "estimate-stale": 409,
  "execution-identity-conflict": 409,
  "graph-version-conflict": 409,
  "group-already-exists": 409,
  // Issue-fixes spec §6.3: an archived group refuses every group-targeted command but unarchive-group.
  "group-archived": 409,
  // Tester #355: a closed group refuses every group-targeted command but unclose-group and archive-group; only a done group
  // closes.
  "group-closed": 409,
  "group-not-done": 409,
  // #355 review (I1): a done group whose delivery is still owed (pushing, backing off, a conflict, a draft pull request
  // not yet ready) is not closed -- the integration pass skips a closed group, so the delivery would be frozen silently.
  "close-delivery-pending": 409,
  "group-graph-conflict": 409,
  "group-project-conflict": 409,
  "handoff-identity-conflict": 409,
  "handoff-request-conflict": 409,
  // Integration spec §3.2-§3.4, §6.5, §7: the integration refusals (none retryable).
  "integration-busy": 409,
  "integration-history-frozen": 409,
  "integration-history-invalid": 409,
  "integration-no-checks": 409,
  "integration-not-blocked": 409,
  // Delivery tail spec D6 (#333): integrate-now's refusals.
  "integration-not-configured": 409,
  "integration-not-idle": 409,
  "integration-not-ready": 409,
  "integration-up-to-date": 409,
  "integration-preflight-failed": 409,
  "integration-unapproved": 409,
  // Labels and progress spec §3.1 (§8 R7): the task's labels moved since the person read them (plan finding F17).
  "labels-version-conflict": 409,
  "landing-branch-conflict": 409,
  // Control run decisions plan Task 9: the pending decision was rejected; it cannot be approved now.
  "pending-decision-settled": 409,
  // Control run decisions plan Task 10: rejecting could not record its correction (detail: the CorrectRejection code);
  // the item stays pending.
  "pending-decision-correction-failed": 409,
  // Control run decisions plan Task 10 (cross-plan resolution 5): the correction names a pending item, not a recorded
  // decision, so there is no ledger row to overturn. `orca dev correct --close` refuses it by the same name.
  "correction-target-not-a-decision": 409,
  // Debug task plan Task 6: the integration target (or HEAD) already holds the correction's closing row; the decision is
  // not in HEAD's ledger, where the debug branch starts (it is only on a group branch, in the working tree, or on a
  // target HEAD does not contain); a reopen while the newest debug group is live; the correction was withdrawn
  // (decisions review withdraw spec §5.3); the withdrawals file has a line that does not parse (nothing is opened).
  "correction-already-closed": 409,
  "correction-decision-not-integrated": 409,
  "debug-group-not-reopenable": 409,
  // Controller ruling (debug plan Task 4/7): a debug group whose task's checks are still the placeholder is not confirmed or started.
  "debug-checks-unnamed": 409,
  // Controller ruling (Task 7): no original contract and no `checks` in the open; refused before anything is written.
  "debug-checks-required": 409,
  "correction-withdrawn": 409,
  "correction-withdrawals-unreadable": 409,
  // Debug task plan Task 10 (fix round 1): GET /api/control/corrections over a corrections.jsonl with a line that does not
  // parse; the list is not answered as if that row were absent.
  "corrections-store-unreadable": 409,
  // Debug task plan Task 11: the remaining CorrectRejection codes of correction-record, correction-close and
  // correction-withdraw (the store's and --close's, 1:1); a manual close while a debug group of the correction is live
  // (design §12.1: archive or stop it first); the withdrawal refusals of decisions review withdraw spec §5.2; and the two
  // partial outcomes, as the panel routes answer them 409: the correction was recorded but its reviewed mark was not
  // written, or it was withdrawn but a step after the withdrawal failed (detail: `<correctionId>:<step>:<code>`).
  "correction-already-recorded": 409,
  "duplicate-correction-id": 409,
  "corrections-store-busy": 409,
  "target-mid-git-operation": 409,
  "ledger-commit-refused": 409,
  "debug-group-active": 409,
  "correction-not-yours": 409,
  "correction-already-withdrawn": 409,
  "correction-closed": 409,
  "correction-recorded-unreviewed": 409,
  "correction-withdrawn-incomplete": 409,
  // correction-withdraw: the panel's ledger scan (the withdraw route's closed rule) refused; the detail names its gate code.
  "correction-closed-state-unknown": 409,
  "plan-version-conflict": 409,
  "profile-changed": 409,
  "proposal-version-conflict": 409,
  // Integration spec §7: resolve-integration-conflict when the group cannot afford the resolution's token budget.
  "reconcile-budget": 409,
  "reconcile-version-conflict": 409,
  "report-commit-invalid": 409,
  "report-identity-conflict": 409,
  "report-path-conflict": 409,
  "resume-artifact-conflict": 409,
  "resume-bundle-exists": 409,
  "revision-conflict": 409,
  "run-already-settled": 409,
  "run-usage-not-settleable": 409,
  "run-stop-proof-required": 409,
  "run-usage-pending": 409,
  "run-usage-settled": 409,
  "run-usage-not-unknown": 409,
  "run-generation-conflict": 409,
  "run-grant-conflict": 409,
  "run-owner-conflict": 409,
  // Issue fixes spec §4.2(3): recovery-retry on a run ccloop ended failed; only retry-task moves it.
  "run-terminal-failed": 409,
  // Terminal run closure #169: the named run is not a proved terminal failure, or its evidence no longer supports authority.
  "run-closure-not-terminal": 409,
  "run-closure-not-current": 409,
  "run-closure-request-open": 409,
  "run-closure-process-live": 409,
  "run-closure-evidence": 409,
  "run-closure-invalid": 409,
  // Reviewed acceptance (spec 2026-11-11 §7): why an owner's accept-attempt is refused before anything is recorded.
  "accept-attempt-run-not-terminal": 409,
  "accept-attempt-run-not-settled": 409,
  "accept-attempt-run-succeeded": 409,
  "accept-attempt-run-not-current": 409,
  "accept-attempt-debug-in-progress": 409,
  "accept-attempt-group-reconciling": 409,
  "accept-attempt-unsupported": 409,
  "accept-attempt-snapshot-missing": 409,
  "accept-attempt-snapshot-partial": 409,
  "accept-attempt-pending": 409,
  "accept-attempt-person-required": 409,
  // #539 Revision 4: --accept-red names a check that is not the task's required check, or a run that did not fail one.
  "accept-red-not-required": 422,
  "accept-red-unbound": 409,
  // Stuck-runs spec 2026-11-17 S2: why a person's abandon-run is refused before anything is recorded.
  "run-abandon-not-running": 409,
  "run-abandon-unsupported": 409,
  "run-abandon-pending": 409,
  "run-abandon-person-required": 409,
  // Tester follow-up E §5 (#241): recheck and waive answer a failed group acceptance only; a waiver names a person.
  "group-acceptance-not-failed": 409,
  "group-acceptance-shortfall-not-waivable": 409,
  "group-acceptance-test-change-not-pending": 409,
  "group-acceptance-test-change-stale": 409,
  // Pre-existing failures spec L2 (#341): an answer names a command the group has a row for, and a person.
  "preexisting-failure-not-reported": 409,
  // Tester #402: the --command matched several rows; the refusal names them.
  "preexisting-failure-command-ambiguous": 409,
  "preexisting-failure-person-required": 409,
  // Task 2 review I-1: a group with no requirement review (plan file, flow child, debug, multi-directory, dir) is not answered.
  "preexisting-failure-not-answerable": 409,
  "group-acceptance-person-required": 409,
  // Tester follow-up G Part 5: a note for a done task (the box is disabled), or a 17th queued note for one task.
  "live-note-task-finished": 409,
  "live-note-queue-full": 409,
  // Tester follow-up G Part 4.7: GET .../handoffs/:taskId/:runId names no stored record.
  "handoff-not-found": 404,
  "start-contract-conflict": 409,
  "start-envelope-conflict": 409,
  "start-state-conflict": 409,
  // Start guard spec (2026-10-15) §3.2: a start while the group's execution is pending or running (feedback #53).
  "group-execution-pending": 409,
  "stop-already-active": 409,
  "stop-mode-conflict": 409,
  "target-version-conflict": 409,
  // Loop plans spec §5.2 step 3: the task's plan moved since the person read it.
  "task-loop-version-conflict": 409,
  // Issue fixes spec §4.2(2): retry-task on a task whose current run is not one ccloop ended failed (the detail names why).
  "task-not-retryable": 409,
  // Tester follow-up G spec §1.4: reopen-task on a task that is not a provable no change on that run (the detail names why).
  "task-not-reopenable": 409,
  // Tester follow-up G spec §10.1: accept-no-change on a task that is not stopped as a provable no change (the detail says why).
  "no-change-not-acceptable": 409,
  // Tester follow-up G spec §3.5: a review exit on a review that is not `not-passed` (the detail names its state).
  "requirement-review-not-open": 409,
  // #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.2, §2.6-§2.7, R1.10): amend-criterion's refusals; a review-fix
  // after an amendment before the next round settled; a library or schedule copy of a group whose criteria were amended.
  "requirement-criterion-unknown": 422,
  "requirement-criterion-unchanged": 409,
  "requirement-amend-person-required": 409,
  "requirement-review-stale": 409,
  "requirement-criterion-amended": 409,
  // CLI v2 spec §14 R2: retry-task named a run that is no longer the task's current run (the detail names the run sent).
  "task-run-moved": 409,
  "saved-result-unavailable":409,
  "saved-result-source-stale":409,
  "saved-result-usage-unsettled":409,
  "control-saved-result-unsupported":409,
  "usage-event-conflict": 409,
  "work-already-active": 409,
  "work-already-done": 409,

  // Valid commands that cannot be represented or performed in current state.
  // Agent selection spec §6.3 (e) and §4.6 (M5): no layer chose an agent; an answer did not echo a requested field.
  "agent-unselected": 422,
  "agent-selection-invalid": 422,
  // Spec §6.4 step 2 (W6-12): a slot ccloop refused; the detail is `<taskId|reconcile>:<ccloop code>`.
  "agent-selection-rejected": 422,
  // Tester round 2 spec §7.2 condition 10 (round 2 N5): Orca's automatic confirm could not resolve every agent slot with
  // the group's own choices (orca-auto has no operator preferences); booked once per proposal version.
  "auto-confirm-selections-unresolved": 422,
  "cleanup-not-recoverable": 422,
  "budget-overflow": 422,
  // Loop plans spec §4.3 (C6): a loop task's work allocation is changed only by set-task-loop.
  "budget-owned-by-loop-plan": 422,
  // Budget defaults spec 2026-11-11 §7 item 3: in a group with no token limit an estimate's task work is an expectation,
  // never applied as a ceiling (a person's own finite value still is).
  "estimate-advisory-in-unlimited-group": 422,
  // Tester follow-up G spec §10.3: the hard switch exists only in a group created under the follow-up G model, and only for
  // a task's work tokens with a value.
  "hard-cap-legacy-group": 422,
  // Spec §2.2: in a follow-up G group an estimate's task work is an expectation too, whatever the group limit.
  "estimate-advisory-in-expectation-group": 422,
  // Spec §2.5: a decision on a task that is not waiting at its pause line; a continue that would leave it no token to use.
  "usage-pause-not-waiting": 409,
  "usage-pause-no-headroom": 422,
  // Tester #305 (follow-up J): a continue whose next line half the group's remainder cannot lift above what the task used;
  // the detail names `orca group set-limit`.
  "usage-pause-group-headroom": 422,
  // Tester #479: a person's confirm with a finite group limit below the authored goal-review + handoff allocations.
  "limit-below-allocations": 422,
  // Tester #551: a requirement names a full suite no task runs and the project sets no full-suite command; accept and a
  // person's confirm need `withoutFullSuite` (the detail is the suite's command).
  "requirement-full-suite-unset": 422,
  "requirement-idea-shapes-changed": 422,
  "hard-cap-needs-tokens": 422,
  "continuation-budget-unavailable": 422,
  "continuation-predecessor-unrecoverable": 422,
  "control-capability-unsupported": 422,
  "control-token-policy-unsupported": 422,
  "active-unbounded-budget-conflict": 409,
  "control-evidence-unavailable": 422,
  "control-plan-rejected": 422,
  // Assembly spec §3 / ruling R5: no execution port is configured on this process. Durable, so a
  // person sees a named outcome rather than a rolled-back command, and 422 rather than 5xx because
  // the request was understood perfectly -- the environment simply cannot carry it out.
  "control-port-unconfigured": 422,
  // Assembly spec §10 / ruling R7: this process was started without an estimator profile and mode.
  // Same shape and same reason as the line above: a state a person is told about, not a crash.
  "control-estimator-unconfigured": 422,
  "control-protocol-unavailable": 422,
  // Agent selection spec §7 (W6-11/W6-12): ccloop's named refusals of a selection or table, which the port rethrows
  // under their own names. Durable and 422 like the port codes above: understood, and not performable as asked.
  // (agent-unselected and agent-selection-invalid are registered above, by plan T8.)
  "agent-context-unsupported": 422,
  "agent-installation-missing": 422,
  "agent-version-drift": 422,
  "agents-table-invalid": 422,
  "control-terminal-pending": 422,
  "dependency-not-done": 422,
  "duplicate-proposal-target": 422,
  "duplicate-task-id": 422,
  "estimate-in-flight": 422,
  "execution-policy-unrepresentable": 422,
  "grant-amendment-unsupported": 422,
  "graph-change-needs-handoff": 422,
  "graph-cycle": 422,
  "graph-dangling-dependency": 422,
  "group-budget-unavailable": 422,
  "agent-group-cap-invalid": 422,
  "group-deadline-expired": 422,
  "group-project-binding-required": 422,
  // Loop plans spec §5.2 (step 6): a raise the group's reserve cannot cover; the detail is `<dimension>:<shortfall>`.
  "group-reserve-insufficient": 422,
  "group-review-budget-unavailable": 422,
  // Retry work top-up spec 2026-11-06 §2: retry-task `work` refusals, booked. unsupported: the task's branch (detail
  // finite-legacy | saved-result-no-dispatch); empty: no dimension above 0; no-effect: a token top-up on an unbounded
  // task (detail tokens); not-authorized: an agent while agentTopUpCap is null; cap-exceeded: the group's agent top-ups
  // would pass the cap (detail the dimension); dispatched-run: a run Orca dispatched sent it.
  "retry-top-up-unsupported": 422,
  "retry-top-up-empty": 400,
  "retry-top-up-no-effect": 422,
  "retry-top-up-not-authorized": 422,
  "retry-top-up-cap-exceeded": 422,
  "retry-top-up-dispatched-run": 422,
  "saved-result-top-up-unsupported": 422,
  "saved-result-top-up-empty": 400,
  "saved-result-top-up-no-effect": 422,
  "saved-result-top-up-not-authorized": 422,
  "saved-result-top-up-cap-exceeded": 422,
  "saved-result-top-up-dispatched-run": 422,
  "observed-paths-unavailable": 422,
  "observed-paths-not-allowed": 422,
  "observed-paths-invalid": 422,
  "observed-paths-conflict": 409,
  // Off-plan writes plan Task 3 fix round 1: a confirmed task's change whose own targets meet its frozen siblings' claims.
  "off-plan-claims-overlap": 409,
  // Off-plan writes plan Task 6: `retry-task --after <sibling>` with observed paths, under a running attempt, after a task
  // that is not a frozen sibling, or into a dependency cycle.
  "after-with-observed-paths": 422,
  "after-task-has-live-run": 409,
  "after-not-a-sibling": 422,
  "after-cycle": 409,
  "group-state-invalid": 422,
  // Issue #147 (session 3cfc2e73): an estimate asked for on a confirmed proposal, whose answer could never apply.
  "proposal-confirmed": 422,
  // Flow engine spec §10.3 (W-76): a revision after a split draft was accepted, and one that changes nothing.
  "requirement-already-accepted": 422,
  // Tester #379: requirement-resplit on a group whose split is not accepted (still clarifying, or no requirement at all).
  "requirement-not-accepted": 422,
  // #379 review (I1): requirement-resplit on a group another group waits for, or that waits for another (detail:
  // `prerequisites:<ids>` and/or `dependents:<ids>`, `;`-joined); the edges name the group the re-split archives.
  "requirement-resplit-group-edges": 409,
  // Issue #211 (session 9179cdad): requirement-open with a limit below one requirement call's grant; the detail names
  // each short dimension with the minimum it needs (`tokens:1000000`).
  "requirement-limit-too-low": 422,
  // Flow engine spec §5.1 [IR-I7]: a flow group on a `dir` workspace delivers `keep`, fixed by code.
  "flow-group-delivery-fixed": 422,
  // Flow engine spec §6.2, §9.6: a flow run's hidden child is the kernel's; retry the step through the run instead.
  "flow-child-managed": 422,
  // Review finding I4: a flow starts only on a registered `dir` project's folder.
  "flow-dir-unregistered": 422,
  // Dir-requirements spec §5.1, §9.3: a dir project's folder is gone (or not a directory) when a requirement is opened on it.
  "dir-folder-missing": 422,
  // Dir-requirements spec §5.2: import-plan and the debug opens on a `dir` project (only a requirement gets a dir workspace).
  "dir-project-plan-import-unsupported": 422,
  // Dir-requirements spec §7, §9.3: a dir group's delivery is placement into its folder; no integration setter applies.
  "dir-group-delivery-fixed": 422,
  // Multi-directory projects spec §4.3, §5.3: a multi-dir body/member list is invalid (open freezes the list); a multi id
  // has no single path; a group on one has no single target repository; its settings live on the member projects.
  "multi-dir-invalid": 422,
  "multi-dir-no-single-path": 422,
  "multi-dir-group-no-single-repo": 422,
  "multi-dir-project-setting-unsupported": 422,
  // Dir-requirements spec §9.2, §9.3: no folder change waits for this answer on the group (or the answer is one this
  // state cannot take: take-folder outside folder-changed, withhold with nothing withheld-able).
  "folder-change-not-pending": 409,
  // Multi-directory projects spec §9.2, §9.7, §9.8: a frozen delivery that cannot be carried; a delivery setter on a
  // multi group; a folder answer that names no member of a multi group (or names one on any other group).
  "multi-dir-delivery-unsupported": 422,
  "multi-dir-delivery-fixed": 422,
  "folder-change-dir-mismatch": 409,
  // Multi-directory projects spec §12: a multi id takes no imported plan, no flow and no debug open; each is refused by
  // name before the dir or repository lookup would answer for it.
  "multi-dir-plan-import-unsupported": 422,
  "flow-project-multi-dir-unsupported": 422,
  "debug-multi-dir-unsupported": 422,
  // Multi-directory projects spec §9.7: no stopped landing waits for this answer on the group.
  "multi-dir-landing-not-pending": 409,
  // Scheduled flows and groups spec 2026-10-24 §5: the plan library. A document over 2 MiB canonical; a version whose
  // stored bytes no longer hash to its sha256; an entry of another project than the command's; a CLI-read plan file whose
  // targetRepo is not the project's path, or whose contract path is outside the repository or reached through a link.
  "plan-library-doc-too-large": 422,
  "plan-library-hash-mismatch": 422,
  "plan-library-project-mismatch": 422,
  "plan-library-target-mismatch": 422,
  "plan-library-contract-path-refused": 422,
  "revision-unchanged": 422,
  "group-stopped": 422,
  "handoff-budget-unavailable": 422,
  "handoff-grant-insufficient": 422,
  "handoff-parent-invalid": 422,
  "identity-space-exhausted": 422,
  // Labels and progress spec §3.1 (§8 R8): an input label the vocabulary or the format refuses; the detail names it.
  "labels-invalid": 422,
  "landing-not-confirmed": 422,
  "landing-needs-review": 422,
  // Loop plans spec §3.2 / §5.2 step 4: the expansion refused the plan or its inputs; the detail names the reason.
  "loop-plan-invalid": 422,
  "no-op-command": 422,
  "numeric-overflow": 422,
  "reconcile-budget-unapproved": 422,
  "reconcile-registration-invalid": 422,
  "recovery-validation-failed": 422,
  // N1 spec §11.1 (DR27): a requirement's export has not landed yet, so its group cannot start.
  "requirement-export-pending": 422,
  // N1 spec §4.1 (DR6): a clarifying group has no plan, proposal or work items yet.
  "requirement-not-split": 422,
  "resume-predecessor-unrecoverable": 422,
  "resume-handoff-invalid": 422,
  "resume-source-dir-not-absolute": 422,
  "run-stop-unconfirmed": 422,
  // Syncskill integration spec §10.5 / §10.8 C4: confirm freezes each task's skill set. A task with skills on an agent other
  // than claude; a profile with no members, or a member breaking the name rule (§10.4); and the lookup's own failures,
  // under syncskill-failed:<E_CODE|status>. Durable and 422 like control-port-unconfigured and agent-installation-missing:
  // the request was understood, and this process cannot carry it out as asked (syncskill unset, not absolute or not
  // startable, too slow, or answering something unreadable). Each refusal leaves the group unconfirmed.
  "skills-profile-empty": 422,
  "skills-shape": 422,
  "skills-unsupported-agent": 422,
  "syncskill-failed": 422,
  "syncskill-missing": 422,
  "syncskill-output-invalid": 422,
  "syncskill-output-too-large": 422,
  "syncskill-timeout": 422,
  "syncskill-unconfigured": 422,
  // Control run decisions plan Task 10 (review fix 3): this process was given no corrections store or identity, so
  // reject-pending-decision cannot record its correction. Same shape and reason as control-port-unconfigured.
  "corrections-store-unconfigured": 422,
  "snapshot-partial": 422,
  "snapshot-invalid": 422,
  "snapshot-required": 422,
  // Loop plans spec §5.2 steps 2-3: a task that has started, or that has no loop plan, cannot be changed.
  "task-already-started": 422,
  "task-has-no-loop-plan": 422,
  "usage-gap": 422,

  // A durable recovery lock is immutable for this command ID.
  "control-recovery-required": 423,
  // Debug task plan Task 11: another orca process holds the repository's lock, so correction-close cannot close now.
  "repo-locked": 423,
  "agent-installation-update-stale": 409,
  "agent-installation-update-conflict": 409,
  "agent-installation-update-invalid": 422,
  "control-agent-update-unsupported": 422,
  "agent-installation-update-pending": 423,
  "recovery-blocked": 423,
} as const satisfies Record<string, DurableCommandErrorStatus>;

export type NonDurableControlErrorClassification = "internal" | "transient";

/**
 * ControlError codes that must never become immutable command
 * outcomes. Internal/background failures roll back; transient failures are
 * retried under a new attempt rather than frozen under the command ID.
 */
export const nonDurableControlErrorClassifications = {
  "archive-not-regular": "internal",
  "archive-source-invalid": "internal",
  "artifact-hash-mismatch": "internal",
  "checkpoint-hash-mismatch": "internal",
  "cleanup-path-invalid": "internal",
  "cleanup-source-reused": "internal",
  "command-id-conflict": "internal",
  "control-agents-table-invalid": "internal",
  "control-async-transaction": "internal",
  "control-binary-invalid": "internal",
  "control-capability-probe-failed": "transient",
  "control-command-result-invalid": "internal",
  "control-effective-command-identity-mismatch": "internal",
  "control-evidence-context-missing": "internal",
  "control-global-authority-requires-explicit-groups": "internal",
  "control-host-identity-unavailable": "internal",
  "control-host-mismatch": "internal",
  "control-nested-transaction": "internal",
  "control-node-unsupported": "internal",
  "control-operation-in-progress": "transient",
  "control-owner-changed": "transient",
  "control-owner-invalid": "internal",
  "control-path-not-directory": "internal",
  "control-path-escape": "internal",
  "control-path-changed": "internal",
  "control-path-symlink": "internal",
  "control-path-unsafe-file": "internal",
  "control-peer-exit": "transient",
  "control-peer-timeout": "transient",
  "control-port-options-invalid": "internal",
  "control-profile-invalid": "internal",
  "control-projection-state-missing": "internal",
  "control-projection-transaction-missing": "internal",
  "control-recovery-busy": "transient",
  "control-response-invalid": "transient",
  "control-response-too-large": "transient",
  "control-schema-unsupported": "internal",
  "control-sequence-overflow": "internal",
  "control-store-closed": "internal",
  "control-trusted-config-invalid": "internal",
  "control-writer-active": "transient",
  "handoff-outcome-unknown": "internal",
  "landing-outcome-unknown": "internal",
  "panel-draining": "transient",
  "flow-folder-too-large": "internal",
  "query-invalid": "internal",
  // Panel id resolution spec 2026-12-19 (#732): GET resolve-ids answers these; a read refusal, never a command outcome.
  "id-ambiguous": "internal",
  "task-not-found": "internal",
  "resume-bundle-hash-mismatch": "internal",
  "resume-bundle-unsafe-file": "internal",
  // Change-sized runs spec 2026-11-19 §5.6 (P0): removeResultCopies' refusals -- no archive row holds the run's result
  // copy (a broken call-site order), or the run can still get a ccloop control call that reads the copy.
  "result-copy-run-active": "internal",
  "result-copy-unarchived": "internal",
  // Change-sized runs spec 2026-11-19 §7.2 (P2): snapshot v2 verification -- the bundle's header is not exactly base..attempt
  // at the pin; the target lacks the base; the attempt's tree is not the recorded one; the target cannot be resolved.
  "store-snapshot-source-missing": "internal",
  "store-snapshot-exists": "internal",
  "store-snapshot-name-invalid": "internal",
  "store-snapshot-integrity": "internal",
  "store-restore-snapshot-missing": "internal",
  "store-restore-integrity": "internal",
  // #644 P0.4: a restore verifies the sidecar manifest before it replaces anything. Missing names a snapshot with no
  // manifest (its bytes alone are not lineage); mismatch names a manifest that does not describe these bytes.
  "store-restore-manifest-missing": "internal",
  "store-restore-manifest-mismatch": "internal",
  "store-restore-would-lose-work": "internal",
  "snapshot-base-unavailable": "internal",
  "snapshot-bundle-heads-mismatch": "internal",
  "snapshot-repository-unavailable": "internal",
  "snapshot-tree-mismatch": "internal",
  "snapshot-head-mismatch": "internal",
  "snapshot-index-hash-mismatch": "internal",
  "start-outcome-unknown": "internal",
  "usage-query-invalid": "internal",
  "usage-regression": "internal",

  // V1 background reason codes are projected on runs/groups, not returned as
  // immutable outcomes of the already accepted command.
  "budget-overrun": "internal",
  "claim-capability-unavailable": "internal",
  "context-observation-gap": "internal",
  "context-observation-invalid": "internal",
  "estimate-blocked-capability": "internal",
  "estimate-capability-degraded": "internal",
  "estimate-input-too-large": "internal",
  "handoff-capability-unavailable": "internal",
  "request-bound-proof-invalid": "internal",
  "shutdown-frozen-set-inconsistent": "internal",
  "start-proof-outcome-unknown": "internal",
  // N1 spec §11.1 (DR27): reason codes projected on a requirement's rounds, drafts and export, never command outcomes.
  "clarify-call-failed": "internal",
  "clarify-output-invalid": "internal",
  "requirement-agent-quota": "internal",
  "requirement-budget-exhausted": "internal",
  "requirement-export-conflict": "internal",
  "requirement-export-path-blocked": "internal",
  "split-call-failed": "internal",
  "split-output-invalid": "internal",
  "split-validation-exhausted": "internal",
} as const satisfies Record<string, NonDurableControlErrorClassification> &
  Partial<Record<keyof typeof durableCommandErrorStatuses, never>>;

/**
 * The closed construction contract: adding a code requires one classification.
 * The non-durable catalog's `never` constraint rejects overlap at compile time.
 * Helpers must accept this union (or a classified subset), never raw strings.
 */
export type KnownControlErrorCode =
  | keyof typeof durableCommandErrorStatuses
  | keyof typeof nonDurableControlErrorClassifications;

export type NonDurableControlErrorCode = keyof typeof nonDurableControlErrorClassifications;

/** Audited V1 error and typed failure codes named by the Web control spec. */
export const v1WebErrorCodes = [
  "budget-overrun",
  "claim-capability-unavailable",
  "command-id-conflict",
  "command-result-not-found",
  "context-observation-gap",
  "context-observation-invalid",
  "control-capability-unsupported",
  "control-writer-active",
  "correction-target-not-a-decision",
  "corrections-store-unconfigured",
  "decision-approve-reconciling",
  "decision-approve-tip-moved",
  "decision-undo-not-executable",
  "duplicate-proposal-target",
  "estimate-blocked-capability",
  "estimate-capability-degraded",
  "estimate-in-flight",
  "estimate-input-too-large",
  "execution-policy-unrepresentable",
  "flow-child-managed",
  "flow-dir-unregistered",
  "flow-group-delivery-fixed",
  "grant-amendment-unsupported",
  "group-acceptance-test-change-not-pending",
  "group-acceptance-test-change-stale",
  "group-budget-unavailable",
  "group-state-invalid",
  "handoff-capability-unavailable",
  "handoff-grant-insufficient",
  "identity-space-exhausted",
  "no-op-command",
  "numeric-overflow",
  "panel-draining",
  "pending-decision-correction-failed",
  "pending-decision-entry-invalid",
  "pending-decision-not-found",
  "pending-decision-settled",
  "plan-version-conflict",
  "profile-changed",
  "proposal-version-conflict",
  "recovery-blocked",
  "request-bound-proof-invalid",
  "requirement-already-accepted",
  "revision-conflict",
  "revision-unchanged",
  "route-not-found",
  "shutdown-frozen-set-inconsistent",
  "start-proof-outcome-unknown",
  "stop-already-active",
  "stop-mode-conflict",
] as const satisfies readonly KnownControlErrorCode[];

export function durableCommandErrorStatus(code: string): DurableCommandErrorStatus | null {
  if (!Object.hasOwn(durableCommandErrorStatuses, code)) return null;
  return durableCommandErrorStatuses[code as keyof typeof durableCommandErrorStatuses];
}

/**
 * Tester #499: one budget dimension a ceiling cannot hold -- what it already carries (used + reserved) and what the
 * ceiling allows. Only tokens may be unbounded (`have: null`), and an unbounded ceiling never appears at all.
 */
export type BudgetShortfall = Partial<Record<"tokens" | "activeMs" | "attempts" | "sessions", { have: number | null; need: number }>>;

/** Refusal facts a verb attaches beside its code and detail; absent on every error that carries none. */
export interface ControlErrorDetails { shortfall?: BudgetShortfall }

export class ControlError extends Error {
  constructor(public readonly code: KnownControlErrorCode, public readonly detail?: string, public readonly details?: ControlErrorDetails) {
    super(detail === undefined ? code : `${code}:${detail}`);
    this.name = "ControlError";
  }
}

/** Tester #292 (follow-up J): one run that keeps a group from being archived, with the command that ends it (when one does). */
export type ActiveRunRef = { runId: string; state: string; blockedAt: string | null; next?: string };
/**
 * Tester #292: archive-run-active names every active run, its state and block point, and the command that moves it --
 * the bare code left a person with no way to tell which run, or what to do. The refusal stays a refusal (no force-archive).
 */
export class ArchiveRunActiveError extends ControlError {
  constructor(public readonly activeRuns: ActiveRunRef[]) {
    super("archive-run-active", activeRuns.map((run) => `${run.runId} ${run.state}${run.blockedAt === null ? "" : ` at ${run.blockedAt}`}${run.next === undefined ? "" : ` (${run.next})`}`).join("; "));
  }
}
