# Escape hatch: `orca control get|send`

Hand-written. Use the `orca <domain> <action>` commands first (SKILL.md, the other references): they fill revisions,
hashes and pins from a fresh read. `orca control get|send` is the raw socket client, kept for what no command covers —
the escape-hatch-only verbs (`shutdown`, `system-debug-open`, `settle-approximate-usage`), a route a command does not reach yet, debugging.
It sends exactly what you give it; nothing is filled for you.

What follows is the text the orca-control skill carried before CLI v2 (moved here verbatim on 2026-10-22, plan Task 13),
including the route table and where each route's expected revision comes from.

> **Correction (CLI v2 spec §15.1, plan Task 10):** section 6 below predates the socket's access tiers. Over the socket
> today a verb is *open* (an attended agent may send it), *token* (it needs a person token: `orca auth login`, then
> `--as-person`; without one the answer is 403 `control-person-token-required`), or refused for a run Orca dispatched
> (403 `control-dispatched-run-refused`). The "Who may" line of each command in the generated references is current;
> a Web member still meets `control-verb-human-only` / `control-field-human-only` as section 6 says.

## Operating Orca with `orca control` (the text before CLI v2)

You act as the panel's operator through two commands. The CLI is a passthrough: the panel validates everything.
Use the checkout's `node_modules/.bin/tsx src/cli.ts` for `orca`; this package declares no global binary. The
installed ccloop pin remains `ab824d1`, so a locally paired newer peer's saved-result features are not proof that a
running panel or the default install supports them.

```
orca control get <path> [--control-state-dir <dir>] [--client-name <name>]
orca control send <route> --expected-revision <n> (--payload '<json>' | --payload-file <file>) [--command-id <id>] [--control-state-dir <dir>] [--client-name <name>]
```

## Quick start: read, decide, send, read again

A **group** is a task plan plus its budget and execution history. A **task** is one planned work unit; a **run** is one
execution attempt. A **requirement** is the same group while an idea is clarified and split; accepting the split turns
it into a draft task group. Read the returned state rather than infer success from a command being accepted.

1. Read `config`, `summary` and `recovery`. Choose a concrete registered repository; never guess a filesystem path.
2. Open a requirement only with a single-call capable agent (one whose `singleCallExecution` is not null in `orca agent list --json`), or import
   a registered plan. Read the group/requirement before each edit; use its current `commandRevision`.
   Clarification is capped by the requirement's class (`.clarify` of `get groups/<id>/requirement`: round 1's
   scope/clarity, the round cap and per-round caps). After the cap round is answered no next round is drafted: reach
   consensus, or send `requirement/clarify-more` for exactly one more round; `requirement/classify` sets the class.
3. Review task goals, acceptance, limits, optional token policy, workspace and integration. Check the effective worker,
   estimator and reconcile Agent selections, plus worker, handoff and goal-review profile bindings. Confirm the task
   plan with real profile/selection hashes from the reads, then send `groups/<id>/start` at the new revision.
   Confirmation and start are separate.
4. Poll `groups/<id>` every 30–60 seconds. The driver schedules dependencies within a started group automatically.
   A Web-started group's stored status stays `ready` (or `review`) while it runs; the summary's `state` reads `running` once a task is under way (running or settling) and `storedState` then gives the stored word. A start queued with nothing claimed yet keeps the stored `state`: read `executionPending` on the group summary -- while it is true the server refuses `start` with `group-execution-pending` (409); the group is already starting or running, and a second start is not needed. An archived group's `storedState ?? state` is the state it had.
5. On failure, read `groups/<id>`, `runs/<id>/activity`, `runs/<id>/evidence` and, for a saved execution failure,
   `runs/<id>/saved-result-eligibility`. Report the recorded phase, typed cause when present, raw code and run/attempt
   identity. Older unknown causes stay unknown; never infer token exhaustion from a decode error. Use only the
   evidence manifest's authorized routes. A successful command response does not prove provider completion.

Example diagnosis (replace ids with those returned by your reads):

```sh
orca control get summary
orca control get groups/<groupId>
orca control get runs/<runId>/activity
orca control get runs/<runId>/evidence
orca control get runs/<runId>/saved-result-eligibility
orca control get groups/<groupId>/decisions
```

### Recovery decisions

- `revision-conflict`: read again and reconsider the action; never automatically bump a revision.
- `agent-version-drift`: ask the human to review `orca agent init`'s draft and reload the panel. Preserve their custom
  configuration; never remove the live table or restart the service yourself.
- A terminal failed task uses `groups/<groupId>/retry-task` with `{"taskId":"<taskId>"}` at the current group revision.
  A completed handoff-stopped failure may also become retryable after the stop is explicitly resumed. Unknown usage,
  pending events or insufficient budget still block it. `recovery-retry` does not substitute for failed-task retry.
- A completed handoff can be resumed with an explicit empty continuation selection when no run should continue;
  first read the current stop revision and epoch and use the payload table below. Never delete stop records in SQL.
- Unknown-usage settlement (tester follow-up E §8): a socket/MCP agent without a person token may send
  `acknowledge: "charge-remaining-grant"` (books the whole remaining grant) or `"release-known-zero"` (only when ccloop
  proved the run spent nothing); `"release-unmetered"` is a person's (Web owner, or a person token). A run Orca dispatched
  is refused every form. Do not claim missing usage is zero or retry past an unresolved charge. The conservative charge
  is not provider-reported usage.
- Tester follow-up F §2 (#116): with a finite remainder and a floor ccloop observed (the run's `usageLowerBound`; the view
  offers `unknownUsageSettlement.observedFloor`), `acknowledge: "charge-observed-floor"` books only that floor, marked
  approximate; no person token needed. Without a floor it is refused `observed-floor-unknown` (charge the grant instead);
  an unlimited remainder keeps its forms. A blocked requirement or estimate call takes the same value on `recovery-retry`
  (`--acknowledge charge-observed-floor`); a flow call does not. Choosing it is a judgement that the floor is close
  enough to what was spent: the group's totals then read as a lower bound.
- Tester follow-up I: an expectation-model run (one with a live ceiling and no work grant) whose usage is unknown keeps its
  unused ceiling held until settled; it admits `charge-remaining-grant` (charges that whole unused part) and, when ccloop
  observed a floor, `charge-observed-floor` (books the floor, gives the held rest back). No floor: refused
  `observed-floor-unknown`; charge the remaining grant or wait.
- Tester follow-up I (seat K): a `worker-lost` run (its ccloop worker died) that observed some usage has the floor 0 when
  ccloop wrote none (the dead worker could not): `charge-observed-floor` books what it observed, no more. Settling it either
  way charges tokens only -- its unused attempts, sessions and time were never spent -- and Orca then restarts the task.
- Saved-result verification is a distinct action after the eligibility read says `eligible`; its source run, attempt
  and capsule hash come from that answer. It skips execution, but validation/verification may consume model usage.
  `unavailable` is a reason to inspect evidence or use an otherwise legal ordinary retry, not an invitation to guess
  source fields.
- `group-archived`: reads/evidence remain available. Unarchive deliberately before edits or new work. Never delete
  history or promise archive while a requirement call or stop remains in flight.
- `group-closed`: the group is done and someone closed it to hide it. Unclose only if the person wants it listed again;
  `archive` instead when it should read as set aside. Close is for a done group the work is finished with; a group that is
  not done and will not be finished is archived.
- A missing control plane, missing execution port, expired login and damaged recovery store are different problems;
  inspect the code/config and report the matching condition instead of recommending cookie resets for all of them.

The route and payload reference below is authoritative for this checkout. It includes access restrictions and schema
fields; a package version alone does not establish that another running panel supports the same commands.

## 1. Prerequisites

- A panel must already be running. You must never start a panel: no `orca panel`, no background process.
- `orca panel install|uninstall|start|stop|restart` change the human's running service. Never run them; ask the human. `orca panel status` is read-only and safe to run.
- `panel-not-running` (exit 1, retryable) means no panel answered on the socket. Ask the human to start it, then retry. Pass `--control-state-dir` only if the human says the panel uses a custom directory.

## 2. Reading

`get` takes a path without the `/api/control/` prefix; a query string is passed through.

- `summary` (or `summary?sinceChangeSeq=<n>`), `groups`, `groups/<id>`, `groups/<id>/requirement`, `groups/<id>/agent-preview`
- `recovery`, `config`, `agents`, `operator/agent-preferences`, `repositories/<id>/workspace`, `repositories/<id>/integration`, `runs/<id>/evidence` (manifest only; artifact downloads are refused with `control-cli-binary-route`), `runs/<id>/activity` (the newest 200 activity rows, newest first), `runs/<id>/saved-result-eligibility`
- Web owner-only read: `GET /api/control/operator/agent-installations`. The socket acts as Agent and returns `owner-required` for this route; it is not an `orca control get` path.
- `usage?scope=all|repo:<id>[&from=<ms>&to=<ms>][&groupBy=model|repo|day|week|month]`: `get usage?scope=all` reads tokens used per model and the caps (`orca-usage-view-v1`: `.headline` total/week/month, `.range.byModel`, `.caps[]` with `used`, `committed`, `headroom`, and `.spendRevision`)
- `groups/<id>/decisions` (`orca-group-decisions-v1`): per task and run, the decisions that landed and the first ref holding each (`where`), the items a landing refused (`pending`, with their `reason` and `state`), and, for a run that ended without landing, the entries it reported (`unlanded`). Approving or rejecting a pending item is owner-only (section 6).
- `corrections` (`orca-correction-list-v1`; `orca control get corrections`): every recorded correction with its repository (`repoId`, null when none is configured), its debug groups (`groupId`, `ordinal`, `live`, `state`), `withdrawn` (`by`, `at`, or null), the newest debug group's `closing`, and `closed`: `open`, or `closed` with the `ref` whose tree holds the closing rows and `via` (`debug-group` or `by-hand`). Computed from local refs on every read; nothing is fetched.
- saved results: `groups/<id>/results`, `runs/<id>/results`, and `runs/<id>/results/outputs/<outputId>` (preview JSON). Binary `?download=1` is Web-only and refused by the CLI with `control-cli-binary-route`.
- a past command's retained result: see section 4

An existing run with no activity answers `{"schema":"orca-run-activity-v1","runId":"<id>","entries":[]}`. Missing
runs and malformed/unavailable rows are errors. The Web panel displays that newest window chronologically; neither
view promises the full run history.

### Saved result interpretation

In the Web panel, completed groups default to Results even when the explanation is missing. Open a task from
Progress and switch to Results for its run-specific saved read. Runs and evidence keeps the original downloads.
Task acceptance/outcome, execution, actual controller verification, Agent explanation, group goal review and Git
delivery are independent facts; do not infer pass from Agent prose or infer task failure from a missing report.
Verification `not-run` and `in-progress` require actual admitted controller lifecycle evidence. Damaged or unknown
evidence is `unavailable`.

`currentAttempt` may be null. Only the current attempt's explanation belongs in the current result; older attempts,
retry runs and continuation predecessors are saved history. A newer source attempt can remain current while its
capture/report is missing. Report the `source.status` and reason verbatim: `unsupported` means an old peer lacks the
optional result channel, while `stale`/`unavailable` describe acquisition problems, not a new missing task outcome.

Outputs are immutable execution snapshots, identified by run/generation/execution/attempt and snapshot revision;
later verifier observations can raise observation/capture revision without recapturing files. Preview is inert text,
including HTML/links/images. Safe binary or large saved outputs may still have authorized exact-byte Web downloads;
unsafe/refused outputs do not. Hidden panes make no result reads, and scope/auth/epoch changes retire requests.
Never request an extra summarizer, backfill historical acceptance, or substitute current-tree files for saved bytes.
The installed producer remains pinned at `ab824d1`; a local paired feature build is test evidence only. Producer
publication, package repin and production service changes are separate human release steps.

## 3. Writing

1. Read first and take the current revision from the body; section 9 says which read and which field, per route.
2. `orca control send <route> --expected-revision <N> --payload '<json>'`. Payload shapes are in the table (section 8).
3. `revision-conflict` (409) means state moved since you read. Re-read and decide again; do not blindly resend with a bumped number.
4. Other 4xx bodies name the panel's reason code; read it, do not retry the same payload.
5. A ccloop failure answers 424 `ccloop-failed` with ccloop's own code and detail in the message (`ccloop-failed:<code>[: <detail>]`); it is a definite refusal, not an uncertain outcome, so fix the cause that code names before sending again.

## 4. Retries and idempotency

- Without `--command-id` the CLI generates `cli-<uuid>` and returns it as `commandId` in the output envelope. Keep it.
- After a timeout (`control-socket-timeout`: the CLI waits 120 s) or any `retryable: true` error, keep the original
  command id, route, payload and expected revision. **Look up the retained result first**, even if the group appears
  missing. A found result resolves the outcome; do not send again.
- Look up the id under its original scope: group commands `groups/<groupId>/commands/<commandId>`; repository verbs
  (`set-workspace-mode`, `set-integration-scheme`) `groups/@repository:<repoId>/commands/<commandId>`; operator verbs
  (`set-agent-preferences`) `groups/@operator:<operatorId>/commands/<commandId>`; spend verbs (`set-spend-cap`,
  `clear-spend-cap`, `set-usage-calendar`) `groups/@spend/commands/<commandId>`.
- A lookup miss does not prove the command never ran. If a genuine group scope no longer exists, preserve the unknown
  outcome and do not automatically resend; a deliberate later check performs one new lookup. `@repository:`,
  `@operator:` and `@spend` are command scopes, never missing-group heuristics. After a confirmed ordinary lookup miss
  in a still-existing scope, an otherwise legal retry uses the **same** command id, route, payload and expected revision;
  a known-id replay cannot execute twice. If lookup itself fails, repeat the read before deciding on a send.

## 5. Long work

Runs take minutes to hours. Do not wait on a command. After `start` or `continue-task`, poll `get groups/<id>` every 30-60 s and act on what it shows.
A confirmed group starts on its own once its slot is free (`.summary.orchestration.state`: `queued`, `waiting-slot`, `started`, …); do not send `start` after `confirm` unless it was confirmed with `"hold":true`.

## 6. What only a person does

The socket refuses these before anything runs (nothing is ledgered, the commandId is not burned):

- verb `set-limit` → 403 `control-verb-human-only`
- `requirement-open` with a `limit` field → 403 `control-field-human-only` (omit `limit`; the default applies)
- `proposal-edit` with a `proposedGroupLimit` field → 403 `control-field-human-only`
- the spend-cap verbs are owner-only: `set-spend-cap`, `clear-spend-cap`, `set-usage-calendar` → 403 `control-verb-human-only`
- `set-integration-scheme`, `set-group-integration`, `retry-integration` and `resolve-integration-conflict` (where a repository's or a group's finished work is carried: a local branch, a push, a GitHub PR; retrying a blocked integration; approving an agent to resolve an integration conflict) are owner-only → 403 `control-verb-human-only`. Confirming a group whose integration is not `keep` is owner-only (the `integrationHash` field is human-only).
- `approve-pending-decision` (giving a decision a landing refused an executable `undo.how` and writing it into the ledger) is owner-only → 403 `control-verb-human-only`.
- `reject-pending-decision` (rejecting a decision a landing refused, which records a correction in the owner's name) is owner-only → 403 `control-verb-human-only`.
- `ratify-flagged-decision` (accepting a landed decision Orca flagged for a person) is owner-only → 403 `control-verb-human-only`.
- `allow-request` and `revoke-allowance` (letting one request, or every request of its kind in this group, through -- a refused or flagged decision, or a task's allowlist-blocked paths -- and revoking that for later requests) are a person's or an orchestrating agent's: open on the socket, refused to a run Orca dispatched and to a Web member → 403 `control-verb-human-only`.
- `add-group-dependency` and `remove-group-dependency` (making a group wait until another has landed) are owner-only → 403 `control-verb-human-only`.
- `set-check-settings`, `set-scheduled-check`, `set-check-locks`, `run-check-now` and `resume-check` (the integration check and the model review: each kind's event trigger, fields such as the integration check's command or the review's token budget, scheduled checks, the global locks, a run now, re-arming a check paused after three errored runs; `orca check …` sends them) are owner-only → 403 `control-verb-human-only`. A project value looser than a global lock is refused 409 `check-setting-locked`; a 9th scheduled check in one layer 409 `check-schedule-limit`; a cron firing more often than hourly 400 `check-schedule-too-frequent`.
- `set-criteria-review` (whether Orca's automatic reviewer judges a flagged test change in this repository before a person sees it; unset follows the global default in `operator/set-orchestration-settings`, on unless switched off) is owner-only → 403 `control-verb-human-only`.
- `set-orchestration-settings` (how many groups run at once; a confirmed group starts on its own when a slot is free; optional `quotaWait`: the agent installations whose quota failures Orca retries after 30 min instead of leaving to a person) is owner-only → 403 `control-verb-human-only`. A `confirm` with `"hold":true` confirms without starting; `start` it later.
- `correction-debug-open` (opening a recorded correction's debug group; it spends nothing, and its group is `debug-<correctionId>`, or the next `-2`, `-3`, … with `"reopen":true` once the newest is stopped or archived) is open to an agent, but its `undoHow` field is human-only → 403 `control-field-human-only`. Send `expectedRevision` 0 for a new group, or the group's current revision. Add `"checks":["npm test"]` to name the checks the debug task is held to; they are added to the original contract's (never in place of them), and they are required (409 `debug-checks-required`) when the corrected run has no contract to inherit them from.
- `correction-record`, `correction-close` and `correction-withdraw` (recording a correction, closing one by hand with the owner's `undo.how`, withdrawing one) are owner-only → 403 `control-verb-human-only`. A close while a debug group of the correction is live is refused 409 `debug-group-active`.

Do not look for a way around them. Ask the human. To spend less, use `pause-dispatch` or `handoff-stop`.

The panel enforces this at every interface: the socket's agent can never do a human-only action, and the Web UI requires a logged-in owner. It is a boundary at the panel's interfaces, not against a process that edits Orca's files (accounts spec §2).

An agent's `import-plan` or `requirement-draft-accept` whose group limit would exceed the spend-cap headroom answers 403 `control-limit-over-cap-headroom`; a group waiting on a cap shows `spendCapBlock` (`spend-cap-reached`) and resumes by itself when the cap is raised or a new period starts.

## 7. Output and exit codes

stdout is exactly one JSON line:

```json
{"schema":"orca-cli-response-v1","status":200,"commandId":"cli-…","body":{…}}
```

- `status` is the panel's HTTP status, or `0` for a local refusal. `commandId` is present for `send` only. `body` is the panel's body verbatim; a local refusal is `{"error":{"code","message","retryable"}}`.
- Exit `0`: the panel answered 2xx. `1`: refused locally (bad arguments, `panel-not-running`, `control-socket-timeout`, `control-socket-error`, path problems). `2`: the panel answered non-2xx (the body names the code and `retryable`). `3`: reserved for a crash (an unexpected error; stdout may then be empty).
- `control-socket-error` is any other transport failure (`<code>: <message>`). A dropped connection (`ECONNRESET`, `EPIPE`) and `control-cli-response-invalid` are retryable because the command may have run: retain its id and follow the result-first lookup above.
- Parse stdout; stderr is free-form diagnostics.

## 8. Route table

`<param>` segments are filled with real ids. Payloads are minimal valid examples; ids, hashes and versions are placeholders (take real values from `get groups/<id>`; each `aaaa…` hash is 64 lowercase hex). `set-limit`, `repositories/<repoId>/integration`, the `repositories/<repoId>/checks/…` and `operator/checks/…` rows, `repositories/<repoId>/criteria-review`, `groups/<groupId>/integration`, `groups/<groupId>/integration/retry`, `groups/<groupId>/integration/resolve`, `groups/<groupId>/acceptance/waive`, `groups/<groupId>/acceptance/test-changes`, `groups/<groupId>/preexisting-failure`, `groups/<groupId>/decisions/approve`, `groups/<groupId>/decisions/reject`, `groups/<groupId>/decisions/ratify`, `groups/<groupId>/dependencies/add`, `groups/<groupId>/dependencies/remove`, the three `operator/set-spend-cap`, `operator/clear-spend-cap`, `operator/set-usage-calendar` rows and `operator/set-orchestration-settings` are listed for completeness and are owner-only (section 6).

<!-- generated:routes -->
| Route | Verb | Payload example |
| --- | --- | --- |
| `POST groups/import-plan` | import-plan | `{"groupId":"g1","repoId":"r1","planId":"p1"}` |
| `POST groups/<groupId>/proposal/edit` | proposal-edit | `{"baseProposalVersion":1,"operations":[{"target":{"scope":"task","taskId":"t1","allocation":"work","dimension":"tokens"},"value":500000,"provenance":"human"}]}` |
| `POST groups/<groupId>/proposal/agent` | proposal-set-agent | `{"baseProposalVersion":1,"scope":{"kind":"group","slot":"worker"},"partial":null}` |
| `POST groups/<groupId>/estimates` | estimate | `{"proposalVersion":1,"estimatorProfileId":"e1","estimatorProfileHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","estimateMode":"soft"}` |
| `POST groups/<groupId>/confirm` | confirm | `{"planHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","proposalVersion":1,"budgetMode":"strict","profileIds":{"estimator":"e1","worker":"w1","handoff":"h1","goalReview":"gr1"},"profileHashes":{"estimator":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","worker":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","handoff":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","goalReview":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"contextPolicy":{"handoffAtContextTokens":null},"selectionsHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}` |
| `POST groups/<groupId>/set-limit` | set-limit | `{"limit":{"tokens":1000000,"activeMs":3600000,"attempts":10,"sessions":10}}` |
| `POST groups/<groupId>/start` | start | `{}` |
| `POST groups/<groupId>/pause-dispatch` | pause-dispatch | `{}` |
| `POST groups/<groupId>/handoff-stop` | handoff-stop | `{}` |
| `POST groups/<groupId>/resume-dispatch` | resume-dispatch | `{}` |
| `POST groups/<groupId>/resume-from-handoff` | resume-from-handoff | `{"selections":[{"taskId":"t1","predecessorRunId":"run1","checkpointId":"cp1"}]}` |
| `POST groups/<groupId>/tasks/<taskId>/continue` | continue-task | `{"predecessorRunId":"run1","checkpointId":"cp1"}` |
| `POST groups/<groupId>/tasks/<taskId>/live-notes` | add-live-note | `{"text":"the fixture lives in test/data"}` |
| `POST groups/<groupId>/tasks/<taskId>/usage-pause` | usage-pause-decide | `{"decision":"continue","note":{"text":"finish the parser","scope":"next-attempt"}}` |
| `POST groups/<groupId>/tasks/<taskId>/labels` | set-task-labels | `{"labels":["area:cli"],"baseLabelsVersion":0}` |
| `POST groups/<groupId>/tasks/<taskId>/loop` | set-task-loop | `{"baseLoopVersion":0,"plan":"standard","inputs":{"goal":"g","successCondition":"s","targetPaths":["src"],"checks":["npm test"],"nonGoals":[],"relevantDocs":[],"protectedPaths":[],"maxFilesTouched":null},"work":{"tokens":500000,"activeMs":600000,"attempts":3}}` |
| `POST groups/<groupId>/retry-task` | retry-task | `{"taskId":"t1"}` |
| `POST groups/<groupId>/close-run` | close-run | `{"runId":"run-0123456789abcdef"}` |
| `POST groups/<groupId>/accept-attempt` | accept-attempt | `{"taskId":"a","runId":"run-a","note":"read the diff; land it after its checks"}` |
| `POST groups/<groupId>/abandon-run` | abandon-run | `{"runId":"run-a","note":"the criterion is about the plan, not the files"}` |
| `POST groups/<groupId>/reopen-task` | reopen-task | `{"taskId":"a","runId":"run-a","note":"the goal also needs the README updated"}` |
| `POST groups/<groupId>/accept-no-change` | accept-no-change | `{"taskId":"a","runId":"run-a","note":"base.txt already does this; no change was needed"}` |
| `POST groups/<groupId>/tasks/<taskId>/verify-saved-result` | verify-saved-result | `{"sourceRunId":"run1","sourceAttempt":1,"capsuleHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}` |
| `POST groups/<groupId>/settle-unknown-usage` | settle-unknown-usage | `{"taskId":"a","runId":"run-a","generation":1,"acknowledge":"charge-remaining-grant"}` |
| `POST requirements` | requirement-open | `{"groupId":"g1","repoId":"r1","idea":"what to build"}` |
| `POST groups/<groupId>/requirement/answer` | requirement-answer | `{"roundNo":1,"answers":[{"id":"R1.Q1","kind":"recommended"},{"id":"R1.Q2","kind":"text","text":"my answer"}],"glossaryDecisions":[],"adrDecisions":[]}` |
| `POST groups/<groupId>/requirement/consensus` | requirement-consensus | `{"roundNo":1}` |
| `POST groups/<groupId>/requirement/feedback` | requirement-draft-feedback | `{"draftNo":1,"feedback":"what to change"}` |
| `POST groups/<groupId>/requirement/accept` | requirement-draft-accept | `{"draftNo":1,"draftHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}` |
| `POST groups/<groupId>/requirement/edit` | requirement-draft-edit | `{"draftNo":1,"draftHash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","edit":{"kind":"add-implied-path","taskId":"cli","path":"README.md"}}` |
| `POST groups/<groupId>/requirement/clarify-more` | requirement-clarify-more | `{"roundNo":1}` |
| `POST groups/<groupId>/requirement/classify` | requirement-classify | `{"scope":"medium","clarity":"fair"}` |
| `POST groups/<groupId>/requirement/revise` | requirement-revise | `{"roundNo":1,"answers":[{"id":"R1.Q1","kind":"text","text":"CommonMark"}],"glossaryDecisions":[],"adrDecisions":[],"reason":"we publish on GitHub"}` |
| `POST groups/<groupId>/requirement/set-agent` | requirement-set-agent | `{"agent":{"model":"tokenswitch/mode-x"}}` |
| `POST groups/<groupId>/requirement/resplit` | requirement-resplit | `{"newGroupId":"g2","feedback":"what was wrong with the split"}` |
| `POST groups/<groupId>/requirement/criteria/amend` | requirement-amend-criterion | `{"ac":"AC1","text":"the corrected criterion","note":"why the accepted text was wrong"}` |
| `POST groups/<groupId>/integration` | set-group-integration | `{"integration":{"delivery":"keep"}}` |
| `POST groups/<groupId>/integration/retry` | retry-integration | `{}` |
| `POST groups/<groupId>/integration/now` | integrate-now | `{}` |
| `POST groups/<groupId>/integration/resolve` | resolve-integration-conflict | `{}` |
| `POST groups/<groupId>/acceptance/recheck` | recheck-acceptance | `{}` |
| `POST groups/<groupId>/acceptance/test-changes` | accept-test-changes | `{"note":"reviewed the changed test paths","tip":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","digest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}` |
| `POST groups/<groupId>/review/accept` | review-accept | `{"note":"AC2 is out of scope after all"}` |
| `POST groups/<groupId>/review/rerun` | review-rerun | `{"note":"look at docs/usage.md too"}` |
| `POST groups/<groupId>/review/fix` | review-fix | `{"goal":"add the usage section the review asked for","paths":["README.md"]}` |
| `POST groups/<groupId>/acceptance/waive` | waive-acceptance | `{"note":"the red test is the known flaky one; tracked in #12"}` |
| `POST groups/<groupId>/preexisting-failure` | answer-preexisting-failure | `{"command":"npm test","answer":"relative"}` |
| `POST groups/<groupId>/folder-change` | resolve-folder-change | `{"action":"take-folder"}` |
| `POST groups/<groupId>/multi-dir-landing` | multi-dir-landing | `{"action":"retry-rest"}` |
| `POST groups/<groupId>/archive` | archive-group | `{}` |
| `POST groups/<groupId>/unarchive` | unarchive-group | `{}` |
| `POST groups/<groupId>/close` | close-group | `{}` |
| `POST groups/<groupId>/unclose` | unclose-group | `{}` |
| `POST groups/<groupId>/decisions/approve` | approve-pending-decision | `{"pendingId":"pending-run-x-0","undoHow":"git revert --no-edit <sha>"}` |
| `POST groups/<groupId>/decisions/reject` | reject-pending-decision | `{"pendingId":"pending-run-x-0","because":"the premise was false"}` |
| `POST groups/<groupId>/decisions/ratify` | ratify-flagged-decision | `{"decisionId":"run-x/agent-0"}` |
| `POST groups/<groupId>/allowances/allow` | allow-request | `{"request":{"kind":"pending-decision","pendingId":"pending-run-x-0"},"scope":"group"}` |
| `POST groups/<groupId>/allowances/revoke` | revoke-allowance | `{"allowanceId":"allow-1"}` |
| `POST groups/<groupId>/dependencies/add` | add-group-dependency | `{"dependsOn":"g0"}` |
| `POST groups/<groupId>/dependencies/remove` | remove-group-dependency | `{"dependsOn":"g0"}` |
| `POST corrections/<correctionId>/debug-group` | correction-debug-open | `{"correctionId":"c_0123456789abcdef"}` |
| `POST corrections` | correction-record | `{"repoId":"repo-1","decisionId":"run-1/1","kind":"wrong","because":"the premise was false"}` |
| `POST corrections/<correctionId>/close` | correction-close | `{"correctionId":"c_0123456789abcdef","choseInstead":"a file lease","undoHow":"git revert --no-edit <sha>"}` |
| `POST corrections/<correctionId>/withdraw` | correction-withdraw | `{"correctionId":"c_0123456789abcdef"}` |
| `POST recovery/retry` | recovery-retry | `{"scope":"run","runId":"run1"}` |
| `POST repositories/<repoId>/workspace-mode` | set-workspace-mode | `{"workspaceMode":"worktree"}` |
| `POST repositories/<repoId>/integration` | set-integration-scheme | `{"integration":{"delivery":"keep"}}` |
| `POST repositories/<repoId>/checks/settings` | set-check-settings | `{"kind":"model-review","set":{"enabled":false},"clear":[]}` |
| `POST repositories/<repoId>/checks/scheduled` | set-scheduled-check | `{"id":"weekly","kind":"model-review","cron":"0 9 * * 1","enabled":true}` |
| `POST repositories/<repoId>/checks/run` | run-check-now | `{"kind":"model-review"}` |
| `POST repositories/<repoId>/checks/resume` | resume-check | `{"kind":"model-review"}` |
| `POST repositories/<repoId>/criteria-review` | set-criteria-review | `{"enabled":false}` |
| `POST repositories/<repoId>/flows/settings` | set-flow-settings | `{"set":{"effects":{"external":"confirm"}},"clear":[]}` |
| `POST operator/agent-preferences` | set-agent-preferences | `{"preferences":{"perAgent":{}}}` |
| `POST operator/set-spend-cap` | set-spend-cap | `{"scope":"all","period":"week","tokens":5000000}` |
| `POST operator/clear-spend-cap` | clear-spend-cap | `{"scope":"all","period":"week"}` |
| `POST operator/set-usage-calendar` | set-usage-calendar | `{"timeZone":"UTC","weekStart":1}` |
| `POST operator/set-orchestration-settings` | set-orchestration-settings | `{"maxRunningGroups":3}` |
| `POST operator/checks/settings` | set-check-settings | `{"kind":"integration-check","set":{"enabled":true,"command":null},"clear":[]}` |
| `POST operator/checks/scheduled` | set-scheduled-check | `{"id":"weekly","remove":true}` |
| `POST operator/checks/locks` | set-check-locks | `{"locks":["modelReview.budgetTokens"]}` |
| `POST operator/flows/settings` | set-flow-settings | `{"set":{"budgets":{"tokensPerRun":1000000}},"clear":["rerunReview"]}` |
| `POST operator/flows/locks` | set-flow-locks | `{"locks":["effects.irreversible"]}` |
| `POST flows` | flow-start | `{"template":"wechat-article","dir":"/Users/me/posts/tea","params":{"idea":"Tea for engineers"}}` |
| `POST flows/messages` | flow-message | `{"runId":"fr-00000000-0000-0000-0000-000000000000","kind":"feedback","target":{"kind":"step","stepKey":"voice"},"body":{"text":"warmer, please"}}` |
| `POST flows/plan` | flow-plan | `{"runId":"fr-00000000-0000-0000-0000-000000000000"}` |
| `POST flows/rerun` | flow-rerun | `{"runId":"fr-00000000-0000-0000-0000-000000000000","planNo":1,"skip":["cover"]}` |
| `POST flows/answer` | flow-answer | `{"runId":"fr-00000000-0000-0000-0000-000000000000","stepKey":"pick-title","values":{"title":"Tea, slowly"}}` |
| `POST flows/effect` | flow-effect | `{"recordId":"eff-00000000-0000-0000-0000-000000000000","action":"enact"}` |
| `POST flows/pool` | flow-pool | `{"runId":"fr-00000000-0000-0000-0000-000000000000","raiseTokens":500000}` |
| `POST flows/plan-step` | flow-plan-step | `{"runId":"fr-00000000-0000-0000-0000-000000000000","planNo":2,"stepKey":"cover","choice":"accept-unchanged"}` |
| `POST plan-library/save` | plan-library-save | `{"source":{"kind":"group","groupId":"g1"},"name":"weekly report"}` |
| `POST plan-library/import` | plan-library-import | `{"projectId":"r1","name":"weekly.json","doc":{"schema":"orca-plan-v1","goal":"g","successConditions":["s"],"tasks":[]},"provenance":{"fileName":"weekly.json","fileSha256":"0000000000000000000000000000000000000000000000000000000000000000","format":"orca-plan-v1"}}` |
| `POST plan-library/archive` | plan-library-archive | `{"entryId":"pl-0123456789abcdef"}` |
| `POST schedules/<scheduleId>` | schedule-set | `{"projectId":"r1","name":"weekly","cron":"0 9 * * 1","enabled":false,"start":{"kind":"flow","template":"wechat-article","params":{"idea":"a topic"}}}` |
| `POST schedules/<scheduleId>/enable` | schedule-enable | `{"enabled":true}` |
| `POST schedules/<scheduleId>/remove` | schedule-remove | `{}` |
| `POST schedules/<scheduleId>/resume` | schedule-resume | `{}` |
| `POST groups/<groupId>/schedule` | schedule-from-group | `{"scheduleId":"sch-weekly","name":"weekly","cron":"0 9 * * 1","enabled":false}` |
<!-- /generated:routes -->

Notes: `recovery-retry` also takes `{"scope":"group","groupId":"g1"}`. `handoff-stop` takes an optional `handoffDeadlineAt` (UTC, `YYYY-MM-DDTHH:mm:ss.sssZ`). A spend cap's `scope` is `all` or `repo:<repoId>` and its `period` is `total`, `week` or `month` (weeks and months in the usage calendar's time zone). Examples are checked against the raw payload schemas only; the panel also judges live state, so versions, hashes and ids must be real (for example a `set-task-loop` plan must exist, and a `proposal-edit` operation with provenance `model` needs an `estimateId`). `retry-task` starts again a task whose current run ccloop ended failed (in `get groups/<groupId>`, the current run has a non-succeeded `outcome` and is either terminally `blocked`, an eligible held `settled-recoverable` failure after handoff, or an eligible released `settled-failed` failure with a valid usage settlement), or whose current run ccloop ended `succeeded` but Orca's own harvest bound stopped (blocked at C with `blockedReason` `out-of-bounds:<paths>`, listed in `get recovery` `.terminalRuns[]` with `outOfBounds`; `close-run` closes it too): the run becomes `settled-failed` and a new run starts from the group branch's current head; any other task is refused with `task-not-retryable` (409). A `succeeded` run blocked at C for another reason (for example `multi-dir-writes-missing`) is refused by both. `recovery-retry` refuses such a run with `run-terminal-failed` (409) and still resumes a run blocked for any other reason. An archived group keeps every record and refuses every command but `unarchive-group` with `group-archived` (409); reads are unchanged and it is never claimed or integrated. A closed group (tester #355: `close-group` on a done group; the summary's `archiveKind` is `closed`) is frozen the same way: it refuses every command but `unclose-group` and `archive-group` with `group-closed` (409). An archived group also takes `close-group`, and a closed one `archive-group`: each converts the mark to the other kind (only a done group closes: `group-not-done`; and not while its delivery is still owed -- pushing, backing off, a conflict or block, a draft pull request not yet ready: `close-delivery-pending`, archive stays available). `archive-group` is refused while the group still has work in motion: `archive-run-active`, `archive-stop-pending` (a handoff or shutdown stop still `handoff-pending` or `handoff-unresolved`; `handoff-complete` and `handoff-partial` allow archive; a pause never blocks), `archive-integration-resolving`, `archive-call-in-flight` (an estimate or requirement call), and `flow-child-managed` on a flow's child group. `unarchive-group` never starts a group: when the group would run on its own (a queued start, re-arm or resume, a confirmed group the auto-start would start, or a started group with a claimable task) the unarchive pauses it and its result says `"paused": true`; `resume-dispatch` (`orca group resume`) lets it run.

## 9. Where the expected revision comes from

`--expected-revision` is checked against the revision of the command's scope; a stale number answers `revision-conflict` (409) with the current `commandRevision` in the error body.

| Route | `--expected-revision` |
| --- | --- |
| every `groups/<groupId>/…` route | `.summary.commandRevision` of `get groups/<groupId>`; for a clarifying group (its group view is refused) `.summary.commandRevision` of `get groups/<groupId>/requirement`; or that group's `.groups[].commandRevision` in `get summary` |
| `requirements` (requirement-open) and `groups/import-plan` | `0` for a groupId that does not exist yet; otherwise that group's `commandRevision` as above |
| `recovery/retry` | the `commandRevision` of the group it acts on: with `"scope":"group"` that `groupId`; with `"scope":"run"` the run's group (`get recovery` lists `.blockers[]` with `groupId` and `runId`; a clarifying group's blocked call is `.summary.requirement.blockedRun.runId` of `get groups/<groupId>/requirement`) |
| `repositories/<repoId>/workspace-mode` | `.revision` of `get repositories/<repoId>/workspace` (`orca-repository-workspace-v1`; `0` before the first change) |
| `repositories/<repoId>/integration` | `.revision` of `get repositories/<repoId>/integration` (`orca-repository-integration-v1`; the same revision as the workspace read: both settings share it) |
| `repositories/<repoId>/checks/settings`, `…/checks/scheduled`, `…/checks/run`, `…/checks/resume` | the same `.revision` (the project's check settings share the repository settings revision; run and resume do not move it) |
| `repositories/<repoId>/criteria-review` | the same `.revision` (the reviewer's switch shares the repository settings revision) |
| `repositories/<repoId>/flows/settings` | the same `.revision` (the project's flow settings share the repository settings revision) |
| `operator/agent-preferences` | `.revision` of `get operator/agent-preferences` (`orca-agent-preferences-v1`; `0` before the first change) |
| `operator/set-spend-cap`, `operator/clear-spend-cap`, `operator/set-usage-calendar` | `.spendRevision` of `get usage?scope=all` (one revision for all three; `0` before the first change) |
| `operator/set-orchestration-settings` | `.revision` of `get orchestration` (`orca-orchestration-v1`; `0` before the first change) |
| `operator/checks/settings`, `operator/checks/scheduled`, `operator/checks/locks` | the same `.revision` of `get orchestration` (the global check settings share it) |
| `operator/flows/settings`, `operator/flows/locks` | the same `.revision` of `get orchestration` (the global flow settings share it) |
| `schedules/<scheduleId>`, `…/enable`, `…/remove`, `…/resume` | `.revision` of `get schedules/<scheduleId>` (`orca-schedule-v1`; `0` for an id no schedule has yet, so a create and an edit share the route) |
| `groups/<groupId>/schedule` | the source group's `.commandRevision` as above (the verb saves a library version in the group's transaction) |

Where the ids come from:

- `repoId`: `get config` `.repositories[].repoId`.
- `planId`: `get config` `.plans[].planId` (each entry also names its `repoId`).
- `operatorId` (for `groups/@operator:<operatorId>/commands/<commandId>`): `get operator/agent-preferences` `.operatorId`.
- `groupId`: `get summary` `.groups[].groupId`; for `requirements` and `groups/import-plan` you choose a new one.
- `scheduleId`: you choose a `sch-…` id (the CLI derives one from the name), or `get schedules?repoId=<repoId>` `.schedules[].id` names the existing ones.
- `entryId` (a plan library entry): `get plan-library?repoId=<repoId>` `.entries[].entryId`.

D9 (2026-10-09, Codex implement_settlement, base 2c14e73): `settle-unknown-usage` is owner-only in an authenticated Web session. Member and socket/MCP agent calls receive 403 `control-verb-human-only`. The acknowledgement is not authentication. It conservatively charges both remaining grants and cannot be undone; use the Web read preview to see the amount.
Since then: an owner's person token settles on the socket too (spec 2026-10-29), and since tester follow-up E §8
(2026-11-11) a socket agent without a token may charge the remaining grant or settle a proved known zero, booked to the
agent's own principal; `release-unmetered` stays a person's.
