# Orca: panel troubleshooting

Read the symptom you see; each row says what to check and what to do next. Related: [Cost](../README.md#cost), [Disk use and cleanup](../README.md#disk-use-and-what-orca-gc-does-not-reclaim), [ccloop configuration](../README.md#2-ccloop).

## Troubleshooting the panel

| Symptom | Check and next action |
|---|---|
| No task control plane | Check whether the panel was started with `--no-control`. A missing execution port is different: reads work, but work cannot start. Check `ORCA_AGENTS_TABLE` and ccloop configuration in the panel process. An expired login requires logging in; it does not mean the control plane is missing. |
| `agent-version-drift` | Review a newly detected agents draft after upgrading the CLI, preserve custom configuration and restart the panel; see the agents-table instructions above. |
| Codex or OMP cannot clarify or estimate | Codex runs single calls only in soft estimate mode: under `--estimate-mode strict` it is refused (`single-call-unavailable`); start the panel with `--estimate-mode soft` or pick another agent. OMP is refused for a model without an output cap in its catalog, or an OpenRouter one; pick another model. A task worker may still use Codex or OMP. |
| Start is missing or `stop-mode-conflict` | Read the stop banner. Resume a pause with **Resume dispatch**. After a completed handoff, use the resume dialog; select no continuations when you only want to clear the completed stop before retrying a failed task. Pending/unresolved handoffs need recovery first; a partial handoff can be archived. Do not edit `stop_intents` or group JSON in SQLite. |
| A task ended failed | Inspect its failure reason, recent activity and evidence. **Retry task** creates a new task attempt when allowed; **Retry recovery** is for recoverable blocked runs, not terminal task failures. Unknown usage or insufficient budget can still prevent a retry. |
| Activity says `null` or reports no history for an invalid body | A valid empty run answers `{ "schema": "orca-run-activity-v1", "runId": "…", "entries": [] }`. A missing run or damaged row is an error. Re-read the run and inspect the named refusal; do not treat `null` as an empty feed. |
| A command response was lost | Check its retained result with the original command id. If the group no longer exists, the outcome cannot be confirmed; use **Check again** for one lookup or **Dismiss** the attention item. A refresh does not resend the command. |
| Unknown usage blocks admission | An owner can inspect and explicitly conservatively settle the remaining work and handoff grants in the Web UI. This charges remaining allowances as used; it is not a measured provider report and does not itself retry or clear a stop. |
| Disk is filling up | Run `orca status --disk` and `orca gc --json`. `orca gc` only reclaims runs whose group is archived or closed, so archive the groups you are done with first; every skipped entry states its reason. `artifacts/` is reclaimed only with `orca gc --include-artifacts` (its dry run says what holds the rest, by reason and bytes) -- see [Disk use](../README.md#disk-use-and-what-orca-gc-does-not-reclaim). |
| `recovery-blocked` | Read the named blocker and inspect evidence. If a database was manually edited, preserve a backup and diagnose the damaged record separately; refreshing cookies does not repair store data. |
| `evidence missing` on a run, or `artifact-data-missing` | Files under `artifacts/` were deleted while their records stayed (by hand, a script, a restored backup or a disk error). The bytes cannot be restored by Orca. Views still render and name the missing ids; `orca doctor` counts every record whose file is gone (`artifact-integrity`). Retry, close-run, settle-usage and accept-attempt refuse on missing evidence, by name. A closed run that lost its evidence is put away by archiving its group (`orca group archive <group>`); an open failed run is retried as a task. Never delete under `artifacts/` by hand: other records still name those files. |
| Started, but no task runs | Check the group stop banner, global recovery/admission blockers, budget/caps, dependencies, agent preview and execution-port configuration. Open the task activity and evidence before retrying. |
| Schedules do not fire | The panel has no execution port (see [ccloop](../README.md#2-ccloop)), or the schedule paused itself after three failed starts. The schedule row names the last fire and why it was late, skipped or failed. |
| A landing or folder placement stopped | Read the reason. A multi group offers **Retry the rest** and **Mark resolved**; a folder offers **Take folder**, **Recheck** and **Withhold**. A stopped write never overwrote anything in the folder. |

A requirement waiting for answers/review or a failed idle requirement can be archived from its detail. A drafting call
or unresolved stop must finish/recover first. Archiving keeps its records; the archived detail is read-only and offers
**Unarchive**. Recent task activity displays the latest returned window in chronological order; it is not the full run
history. Runs use K/M/B token units with exact counts in the tooltip, and keep raw identifiers in expandable details.
