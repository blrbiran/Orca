// S1 Task 1b (#644): the operation descriptor table as a checked-in module.
//
// This file is generated from the live hand lists by `scripts/materialize-operations.mts`, then hand-owned: it is normal
// source, reviewed in a diff, and editing it by hand is allowed (a special case is proved by the descriptor, not by a
// mirrored list). Re-running the generator on the same tree reproduces the same bytes.
//
// Why a module and not the generator's stdout at build time: the table is the single source the later S1 batches move
// routes, tiers and CLI rows onto. A build-time generation would make the *old* lists the source forever, which is the
// anti-goal the master design rejects ("a generated surface checked against the old lists by a hand list").
//
// The shape is deliberately flat JSON-serialisable values: routes, tiers (a string or a predicate's source text), the
// dispatch statement the old switch ran, and the CLI spellings. The handler is NOT here — it is still the switch's
// `service.*` call, moved in Task 2a, so that this file carries no behaviour at all.
export interface OperationSocketTierField { field: string; tier: string; predicate: boolean }
export interface OperationCliPositional { name: string; summary: string; required: boolean; variadic?: true; isProject?: true }
export interface OperationCliFlag { name: string; type: string; summary: string; required?: true; repeatable?: true; humanOnly?: true }
export interface OperationCliSpelling {
  domain: string; action: string; access: string | null; raw?: true; hidden?: true;
  answersUnmounted?: true;
  /** Per-command exit codes beyond 0/1/2 (CLI v2 spec §7, §14 R8). */
  exitCodes?: Record<string, string>;
  positionals: OperationCliPositional[];
  flags: OperationCliFlag[];
  summary: string; examples: string[];
  requiresIfRevision?: true;
}
export interface OperationRow {
  verb: string;
  routes: Array<{ path: string; target: string }>;
  access: string | null;
  /** A tier string, or the exact source text of the predicate that computes it (see `socketTierPredicate`). */
  socketTier: string | null;
  socketTierPredicate: boolean;
  socketTierFields: OperationSocketTierField[];
  humanOnlyFields: readonly string[] | null;
  /** The statement the old dispatch switch ran for this verb; Task 2a replaces it with a handler reference. */
  dispatch: string | null;
  cli: OperationCliSpelling[];
}
export interface OperationSurface { schema: "orca-operations-v1"; rows: OperationRow[]; gaps: string[] }

export const OPERATIONS: OperationSurface = {
  "schema": "orca-operations-v1",
  "rows": [
    {
      "verb": "abandon-run",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/abandon-run",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.abandonRun(command);",
      "cli": [
        {
          "domain": "run",
          "action": "abandon",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "run",
              "type": "string",
              "summary": "the running run to abandon (orca group show <group> lists the runs)",
              "required": true
            },
            {
              "name": "note",
              "type": "string",
              "summary": "why this attempt cannot succeed; recorded on the run",
              "required": true
            }
          ],
          "summary": "end a running attempt now: Orca stops it and settles it failed, its task blocked until a person retries it (a person's act)",
          "examples": []
        }
      ]
    },
    {
      "verb": "accept-attempt",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/accept-attempt",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.acceptAttempt(command);",
      "cli": [
        {
          "domain": "task",
          "action": "accept-attempt",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "run",
              "type": "string",
              "summary": "the terminal run whose last attempt to accept (orca run show <run> names it)",
              "required": true
            },
            {
              "name": "note",
              "type": "string",
              "summary": "why you accept it; recorded with the acceptance and in the run's decision ledger",
              "required": true
            },
            {
              "name": "accept-red",
              "type": "string",
              "summary": "a required check of the task to accept red for this landing only (a known flaky check); exactly as the task's checks list it, repeatable. Every other check must still pass",
              "repeatable": true
            }
          ],
          "summary": "land a failed, settled run's last attempt after Orca re-runs the task's checks on it (an owner's act)",
          "examples": []
        }
      ]
    },
    {
      "verb": "accept-no-change",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/accept-no-change",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.acceptNoChange(command);",
      "cli": [
        {
          "domain": "task",
          "action": "accept-no-change",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "why no change is the right result; recorded with the acceptance (at most 2048 bytes)",
              "required": true
            }
          ],
          "summary": "accept a task that stopped with no change on its current run as done, with why",
          "examples": []
        }
      ]
    },
    {
      "verb": "accept-test-changes",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/acceptance/test-changes",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.acceptTestChanges(command);",
      "cli": [
        {
          "domain": "group",
          "action": "accept-test-changes",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "why the existing test changes are accepted; recorded with the checked tip and paths",
              "required": true
            },
            {
              "name": "tip",
              "type": "string",
              "summary": "the exact accepted tip shown by group show (the approval is bound to it)",
              "required": true
            },
            {
              "name": "digest",
              "type": "string",
              "summary": "the checked path digest shown by group show",
              "required": true
            }
          ],
          "summary": "approve changes to existing tests for this exact acceptance tip (a person's act)",
          "examples": [
            "orca group accept-test-changes g1 --note 'the expanded test is intentional' --tip <tip> --digest <digest> --as-person"
          ]
        }
      ]
    },
    {
      "verb": "add-group-dependency",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/dependencies/add",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.addGroupDependency(command);",
      "cli": [
        {
          "domain": "group",
          "action": "depend",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "on",
              "type": "string",
              "summary": "the group that must land first",
              "required": true
            },
            {
              "name": "replace",
              "type": "string",
              "summary": "replace an existing prerequisite atomically"
            }
          ],
          "summary": "make the group wait until --on <group> has landed",
          "examples": []
        }
      ]
    },
    {
      "verb": "add-live-note",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/tasks/:taskId/live-notes",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.addLiveNote(command);",
      "cli": [
        {
          "domain": "task",
          "action": "note",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "text",
              "type": "string",
              "summary": "the note, at most 2048 UTF-8 bytes",
              "required": true
            }
          ],
          "summary": "add a note to a task's agent, delivered at its next step (plan, execute, verify, next attempt or continuation)",
          "examples": []
        }
      ]
    },
    {
      "verb": "allow-request",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/allowances/allow",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.allowRequest(command);",
      "cli": [
        {
          "domain": "decision",
          "action": "allow",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "id",
              "summary": "a pending decision id (pending-...) or a flagged decision id",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "one",
              "type": "boolean",
              "summary": "only this request; record no allowance for the group"
            }
          ],
          "summary": "let a decision request through: every request of its kind in this group (default), or only this one with --one",
          "examples": []
        },
        {
          "domain": "decision",
          "action": "allow-paths",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "run",
              "type": "string",
              "summary": "the blocked run whose missed paths to allow",
              "required": true
            },
            {
              "name": "one",
              "type": "boolean",
              "summary": "only this task's retry; record no allowance for the group"
            }
          ],
          "summary": "let a task's allowlist-blocked paths through and retry it: for every task of this group (default), or only this task with --one",
          "examples": []
        }
      ]
    },
    {
      "verb": "answer-preexisting-failure",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/preexisting-failure",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.answerPreexistingFailure(command);",
      "cli": [
        {
          "domain": "group",
          "action": "preexisting-failure",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "command",
              "type": "string",
              "summary": "the check as the group's problem row names it (orca group show <group>: preexistingFailures)",
              "required": true
            },
            {
              "name": "answer",
              "type": "string",
              "summary": "allow-fix (the change that repaired it is allowed), relative (judge the check against the base) or edit-requirement (you want the requirement changed); recorded and told to the group's requirement review",
              "required": true
            }
          ],
          "summary": "answer a check that already failed before the work: allow-fix, relative or edit-requirement (a person's act)",
          "examples": [
            "orca group preexisting-failure g1 --command 'npm test' --answer relative --as-person"
          ]
        }
      ]
    },
    {
      "verb": "apply-agent-update",
      "routes": [
        {
          "path": "/api/control/operator/apply-agent-update",
          "target": "per-verb"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.applyAgentUpdate(command, { client, principal: principalLabel(principal) });",
      "cli": [
        {
          "domain": "agent",
          "action": "apply-update",
          "access": "token",
          "positionals": [],
          "flags": [
            {
              "name": "accept",
              "type": "string",
              "summary": "a change id from the update preview (repeatable)",
              "required": true,
              "repeatable": true
            }
          ],
          "summary": "apply the detected installation changes named by --accept",
          "examples": []
        }
      ]
    },
    {
      "verb": "approve-pending-decision",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/decisions/approve",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.approvePendingDecision(command);",
      "cli": [
        {
          "domain": "decision",
          "action": "approve",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "id",
              "summary": "the pending item's id",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "undo-how",
              "type": "string",
              "summary": "the executable undo",
              "required": true
            }
          ],
          "summary": "approve a decision a landing refused, with an executable undo.how",
          "examples": []
        }
      ]
    },
    {
      "verb": "archive-group",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/archive",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.archiveGroup(command);",
      "cli": [
        {
          "domain": "group",
          "action": "archive",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": false
            }
          ],
          "flags": [
            {
              "name": "derived-of",
              "type": "string",
              "summary": "archive the non-terminal criteria-review groups derived from this terminal (done, archived or closed) parent; the parent itself is untouched"
            }
          ],
          "summary": "archive a group (set it aside, abandoned or not wanted): records stay, it refuses every command but unarchive and close; a closed group archived becomes archived. --derived-of <parent> cleans up its criteria-review groups instead",
          "examples": []
        }
      ]
    },
    {
      "verb": "clear-spend-cap",
      "routes": [
        {
          "path": "/api/control/operator/clear-spend-cap",
          "target": "spend"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.clearSpendCap(command);",
      "cli": [
        {
          "domain": "usage",
          "action": "clear-cap",
          "access": "token",
          "positionals": [],
          "flags": [
            {
              "name": "scope",
              "type": "string",
              "summary": "all|repo:<repoId>",
              "required": true
            },
            {
              "name": "period",
              "type": "string",
              "summary": "total|week|month",
              "required": true
            }
          ],
          "summary": "clear a spend cap",
          "examples": []
        }
      ]
    },
    {
      "verb": "close-group",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/close",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.closeGroup(command);",
      "cli": [
        {
          "domain": "group",
          "action": "close",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "close a done group (finished, hide it): records stay, it refuses every command but unclose and archive; an archived done group closed becomes closed. Not close-run",
          "examples": []
        }
      ]
    },
    {
      "verb": "close-run",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/close-run",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.closeRun(command);",
      "cli": [
        {
          "domain": "group",
          "action": "close-run",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "run",
              "type": "string",
              "summary": "the run to close (orca run show <run> names it)",
              "required": true
            }
          ],
          "summary": "close a proved terminal failed run's accounting (it stays failed; retry or archive next)",
          "examples": []
        }
      ]
    },
    {
      "verb": "confirm",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/confirm",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "integrationHash",
          "tier": "open",
          "predicate": false
        }
      ],
      "humanOnlyFields": [
        "integrationHash"
      ],
      "dispatch": "await service.confirm(command);",
      "cli": [
        {
          "domain": "group",
          "action": "confirm",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "hold",
              "type": "boolean",
              "summary": "confirm only; start it later with orca group start"
            },
            {
              "name": "budget-mode",
              "type": "string",
              "summary": "strict|soft when the proposal has none"
            },
            {
              "name": "worker-profile",
              "type": "string",
              "summary": "bind the worker profile"
            },
            {
              "name": "handoff-profile",
              "type": "string",
              "summary": "bind the handoff profile"
            },
            {
              "name": "goal-review-profile",
              "type": "string",
              "summary": "bind the goal-review profile"
            },
            {
              "name": "handoff-at-context-tokens",
              "type": "integer",
              "summary": "optional: hand off at this many context tokens (acts under a worker profile that observes context in realtime)"
            },
            {
              "name": "accept-shortfall",
              "type": "boolean",
              "summary": "confirm although the group's token limit is below its goal-review and handoff allocations (refused limit-below-allocations otherwise)"
            },
            {
              "name": "without-full-suite",
              "type": "boolean",
              "summary": "go on although the requirement names a full suite no task runs and this project sets no full-suite command (refused requirement-full-suite-unset otherwise)"
            }
          ],
          "summary": "confirm the task plan as shown now; it starts when a slot is free unless --hold",
          "examples": []
        }
      ]
    },
    {
      "verb": "continue-task",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/tasks/:taskId/continue",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.continueTask(command);",
      "cli": [
        {
          "domain": "task",
          "action": "continue",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "a note the continued run's agent reads at its next plan/execute (at most 4096 bytes)"
            },
            {
              "name": "note-scope",
              "type": "string",
              "summary": "next-attempt (default) or remaining-attempts"
            }
          ],
          "summary": "continue a task's current run from its newest complete checkpoint; --note tells its agent something",
          "examples": []
        }
      ]
    },
    {
      "verb": "correction-close",
      "routes": [
        {
          "path": "/api/control/corrections/:correctionId/close",
          "target": "corrections"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.closeCorrection(command);",
      "cli": [
        {
          "domain": "correction",
          "action": "close",
          "access": "open",
          "positionals": [
            {
              "name": "correction",
              "summary": "a correction id (c_ + 16 hex)",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "undo-how",
              "type": "string",
              "summary": "the executable undo",
              "required": true
            },
            {
              "name": "chose-instead",
              "type": "string",
              "summary": "what was chosen instead"
            },
            {
              "name": "undo-cost",
              "type": "string",
              "summary": "the undo's cost"
            },
            {
              "name": "undo-blast-radius",
              "type": "string",
              "summary": "the undo's blast radius"
            }
          ],
          "summary": "close a correction by hand with its undo.how",
          "examples": []
        }
      ]
    },
    {
      "verb": "correction-debug-open",
      "routes": [
        {
          "path": "/api/control/corrections/:correctionId/debug-group",
          "target": "debug-open"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "undoHow",
          "tier": "open",
          "predicate": false
        }
      ],
      "humanOnlyFields": [
        "undoHow"
      ],
      "dispatch": "await service.openCorrectionDebugGroup(command);",
      "cli": [
        {
          "domain": "correction",
          "action": "debug",
          "access": "open",
          "positionals": [
            {
              "name": "correction",
              "summary": "a correction id (c_ + 16 hex)",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "reopen",
              "type": "boolean",
              "summary": "open the next debug group once the newest is stopped or archived"
            },
            {
              "name": "check",
              "type": "string",
              "summary": "a check the debug task is held to (repeatable)",
              "repeatable": true
            },
            {
              "name": "undo-how",
              "type": "string",
              "summary": "the owner's undo.how for the closing row"
            }
          ],
          "summary": "open the correction's debug group (spends nothing); --reopen for the next one",
          "examples": []
        }
      ]
    },
    {
      "verb": "correction-record",
      "routes": [
        {
          "path": "/api/control/corrections",
          "target": "corrections"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.recordCorrection(command);",
      "cli": [
        {
          "domain": "correction",
          "action": "record",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "decision",
              "type": "string",
              "summary": "<run-id>/<n>"
            },
            {
              "name": "run",
              "type": "string",
              "summary": "a finished run's id (instead of --decision)"
            },
            {
              "name": "kind",
              "type": "string",
              "summary": "wrong|not_my_taste|stale",
              "required": true
            },
            {
              "name": "because",
              "type": "string",
              "summary": "why",
              "required": true
            },
            {
              "name": "chose-instead",
              "type": "string",
              "summary": "what was chosen instead"
            },
            {
              "name": "again",
              "type": "boolean",
              "summary": "record it although the decision has a correction already"
            }
          ],
          "summary": "record a correction of a decision, a run (--run) or, with neither, the project",
          "examples": []
        }
      ]
    },
    {
      "verb": "correction-withdraw",
      "routes": [
        {
          "path": "/api/control/corrections/:correctionId/withdraw",
          "target": "corrections"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.withdrawCorrection(command);",
      "cli": [
        {
          "domain": "correction",
          "action": "withdraw",
          "access": "open",
          "positionals": [
            {
              "name": "correction",
              "summary": "a correction id (c_ + 16 hex)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "withdraw a correction",
          "examples": []
        }
      ]
    },
    {
      "verb": "estimate",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/estimates",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.createEstimate(command);",
      "cli": [
        {
          "domain": "group",
          "action": "estimate",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "estimator-profile",
              "type": "string",
              "summary": "default: the panel's estimator"
            },
            {
              "name": "mode",
              "type": "string",
              "summary": "strict|soft; default: the panel's"
            }
          ],
          "summary": "ask the estimator for budgets at the current proposal version",
          "examples": []
        }
      ]
    },
    {
      "verb": "flow-answer",
      "routes": [
        {
          "path": "/api/control/flows/answer",
          "target": "flows"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "answer",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            },
            {
              "name": "step",
              "summary": "the waiting step (not with --feedback)",
              "required": false
            }
          ],
          "flags": [
            {
              "name": "feedback",
              "type": "integer",
              "summary": "the message number of feedback whose clarify round waits (with --file or --consensus)"
            },
            {
              "name": "set",
              "type": "string",
              "summary": "an ask's form field as key=value (repeatable)",
              "repeatable": true
            },
            {
              "name": "file",
              "type": "string",
              "summary": "an ask's form values as a JSON object; with --feedback, {\"answers\":[{\"id\":…,\"kind\":\"recommended\"|\"text\",\"text\"?:…}]}"
            },
            {
              "name": "text",
              "type": "string",
              "summary": "the answer to the question the step asked (flow.needs)"
            },
            {
              "name": "answer",
              "type": "string",
              "summary": "clarify: <question id> (take the recommended answer) or <id>=<text>; a question not named takes its recommendation and a glossary entry or ADR not named is accepted",
              "repeatable": true
            },
            {
              "name": "glossary",
              "type": "string",
              "summary": "clarify: <entry id>=accept|reject",
              "repeatable": true
            },
            {
              "name": "adr",
              "type": "string",
              "summary": "clarify: <adr id>=accept|reject",
              "repeatable": true
            },
            {
              "name": "consensus",
              "type": "boolean",
              "summary": "clarify: agree with the brief as it stands"
            }
          ],
          "summary": "answer a step that waits for the person (an ask's form, a step's question, a clarify round, or consensus) or a feedback's clarify round; needs a person token",
          "examples": [
            "orca flow answer fr-1234 pick-title --set title='Tea, slowly' --as-person",
            "orca flow answer fr-1234 article --text plain --as-person",
            "orca flow answer fr-1234 --feedback 7 --consensus --as-person"
          ]
        }
      ]
    },
    {
      "verb": "flow-effect",
      "routes": [
        {
          "path": "/api/control/flows/effect",
          "target": "flows"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "effect confirm",
          "access": "token",
          "positionals": [
            {
              "name": "record",
              "summary": "the effect record id (eff-…)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "confirm an effect card: its step runs now (needs a person token)",
          "examples": [
            "orca flow effect confirm eff-1234 --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "effect enact",
          "access": "token",
          "positionals": [
            {
              "name": "record",
              "summary": "the effect record id (eff-…)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "enact a staged effect record: its step runs now (needs a person token)",
          "examples": [
            "orca flow effect enact eff-1234 --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "effect discard",
          "access": "token",
          "positionals": [
            {
              "name": "record",
              "summary": "the effect record id (eff-…)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "discard a staged effect record: the step never runs (needs a person token)",
          "examples": [
            "orca flow effect discard eff-1234 --as-person"
          ]
        }
      ]
    },
    {
      "verb": "flow-message",
      "routes": [
        {
          "path": "/api/control/flows/messages",
          "target": "flows"
        }
      ],
      "access": "any",
      "socketTier": "flow-message",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "feedback",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step it is about (default: the whole run)"
            },
            {
              "name": "execution",
              "type": "string",
              "summary": "<step>#<n>: one execution"
            },
            {
              "name": "quote",
              "type": "string",
              "summary": "a passage as it reads in the article (repeatable; each is one anchor)",
              "repeatable": true
            },
            {
              "name": "heading",
              "type": "string",
              "summary": "the heading the passage is under (one anchor with --paragraph)"
            },
            {
              "name": "paragraph",
              "type": "integer",
              "summary": "the paragraph number (under --heading, else in the article)"
            },
            {
              "name": "attach",
              "type": "string",
              "summary": "a png, jpg or webp screenshot (repeatable, at most 4); uploaded first",
              "repeatable": true
            },
            {
              "name": "replaces",
              "type": "integer",
              "summary": "the message number of earlier feedback this replaces (before its plan ran)"
            },
            {
              "name": "hit",
              "type": "integer",
              "summary": "with --replaces: pick hit k of that feedback's locations"
            },
            {
              "name": "as-is",
              "type": "boolean",
              "summary": "use my words as they are: no clarify round"
            },
            {
              "name": "text",
              "type": "string",
              "summary": "the feedback",
              "required": true
            }
          ],
          "summary": "feedback on the run, a step or one execution: code locates the passage, the model picks the steps that take it, a plan says what re-runs",
          "examples": [
            "orca flow feedback fr-1234 --step voice --text 'warmer, please'",
            "orca flow feedback fr-1234 --quote 'Tea slows you down' --text 'too slow here'",
            "orca flow feedback fr-1234 --replaces 7 --hit 2 --text 'this one'"
          ]
        },
        {
          "domain": "flow",
          "action": "edit",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step whose output this is",
              "required": true
            },
            {
              "name": "file",
              "type": "string",
              "summary": "a JSON document {\"record\":{…}} or {\"files\":{\"<path>\":\"<text>\"}}"
            },
            {
              "name": "set",
              "type": "string",
              "summary": "a record field as key=value (repeatable)",
              "repeatable": true
            }
          ],
          "summary": "the person's own output for a step (record fields, or workspace files); the step is not re-run",
          "examples": [
            "orca flow edit fr-1234 --step pick-title --set title='Tea, slowly'"
          ]
        },
        {
          "domain": "flow",
          "action": "rewind",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "to",
              "type": "string",
              "summary": "<step> or <step>#<n>",
              "required": true
            },
            {
              "name": "exclude",
              "type": "string",
              "summary": "a later message number not to re-apply",
              "repeatable": true
            }
          ],
          "summary": "move a step's active output back (to execution n, or to not run); later messages are re-applied unless excluded",
          "examples": [
            "orca flow rewind fr-1234 --to draft#1"
          ]
        },
        {
          "domain": "flow",
          "action": "revise",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the clarify step",
              "required": true
            },
            {
              "name": "round",
              "type": "integer",
              "summary": "the round number",
              "required": true
            },
            {
              "name": "file",
              "type": "string",
              "summary": "a JSON document {\"answers\":[…],\"glossaryDecisions\":[…],\"adrDecisions\":[…],\"reason\"?:…,\"exclude\"?:[…]}",
              "required": true
            }
          ],
          "summary": "revise an answered round of a flow clarify step; later rounds are asked again from it",
          "examples": [
            "orca flow revise fr-1234 --step brief --round 1 --file revise.json"
          ]
        },
        {
          "domain": "flow",
          "action": "skip",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step (a work, draft, check or review step)",
              "required": true
            }
          ],
          "summary": "skip a step in this run until filled: later steps go on without its output; taken at the next step boundary, so read the run (orca flow journal) to see if it applied",
          "examples": [
            "orca flow skip fr-1234 --step cover"
          ]
        },
        {
          "domain": "flow",
          "action": "defer",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step (a work, draft, check or review step)",
              "required": true
            },
            {
              "name": "effects",
              "type": "string",
              "summary": "<effect step>=proceed|wait for an external effect after it (default wait; proceed needs a person token)",
              "repeatable": true
            }
          ],
          "summary": "defer a step (fill it later): later steps go on without its output; external effects after it wait unless --effects <step>=proceed (proceed needs a person token); taken at the next step boundary, so read the run (orca flow journal) to see if it applied",
          "examples": [
            "orca flow defer fr-1234 --step cover",
            "orca flow defer fr-1234 --step cover --effects to-draft-box=proceed --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "fill",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step (a work, draft, check or review step)",
              "required": true
            }
          ],
          "summary": "fill a skipped or deferred step: a plan re-runs it and what depends on it; taken at the next step boundary, so read the run (orca flow journal) to see if it applied",
          "examples": [
            "orca flow fill fr-1234 --step cover"
          ]
        },
        {
          "domain": "flow",
          "action": "params",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "set",
              "type": "string",
              "summary": "a param as key=value (repeatable)",
              "required": true,
              "repeatable": true
            }
          ],
          "summary": "change the run's params mid-run (values folder-relative); changed steps become plan candidates",
          "examples": [
            "orca flow params fr-1234 --set coverImage=covers/tea.png"
          ]
        },
        {
          "domain": "flow",
          "action": "pause",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "pause the run at its next step boundary (a running step is never interrupted)",
          "examples": [
            "orca flow pause fr-1234 --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "resume",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "resume a paused run",
          "examples": [
            "orca flow resume fr-1234 --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "stop",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "stop the run for good at its next step boundary",
          "examples": [
            "orca flow stop fr-1234"
          ]
        },
        {
          "domain": "flow",
          "action": "retry",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the failed step",
              "required": true
            }
          ],
          "summary": "run a failed step again (an effect step's retry makes a new effect record)",
          "examples": [
            "orca flow retry fr-1234 --step to-draft-box"
          ]
        },
        {
          "domain": "flow",
          "action": "repin",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "version",
              "type": "integer",
              "summary": "the template version",
              "required": true
            }
          ],
          "summary": "move the run to another version of its template (changed steps become plan candidates)",
          "examples": [
            "orca flow repin fr-1234 --version 2"
          ]
        }
      ]
    },
    {
      "verb": "flow-plan",
      "routes": [
        {
          "path": "/api/control/flows/plan",
          "target": "flows"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "plan",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "compute and propose a re-run plan from what changed (spends one single call)",
          "examples": [
            "orca flow plan fr-1234"
          ]
        }
      ]
    },
    {
      "verb": "flow-plan-step",
      "routes": [
        {
          "path": "/api/control/flows/plan-step",
          "target": "flows"
        }
      ],
      "access": "human-only",
      "socketTier": "flow-plan-step",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "include",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step",
              "required": true
            },
            {
              "name": "plan",
              "type": "integer",
              "summary": "the plan number (default: the running one)"
            }
          ],
          "summary": "run a step the running plan asks about (it spends); needs a person token",
          "examples": [
            "orca flow include fr-1234 --step cover --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "accept",
          "access": "open",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "step",
              "type": "string",
              "summary": "the step",
              "required": true
            },
            {
              "name": "plan",
              "type": "integer",
              "summary": "the plan number (default: the running one)"
            }
          ],
          "summary": "accept a step of the running plan as unchanged: its output stands for its new inputs (what the timeout does)",
          "examples": [
            "orca flow accept fr-1234 --step cover"
          ]
        }
      ]
    },
    {
      "verb": "flow-pool",
      "routes": [
        {
          "path": "/api/control/flows/pool",
          "target": "flows"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "pool raise",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "tokens",
              "type": "integer",
              "summary": "how many tokens to add",
              "required": true
            }
          ],
          "summary": "raise a run's token pool; steps parked on an exhausted pool start again (needs a person token)",
          "examples": [
            "orca flow pool raise fr-1234 --tokens 500000 --as-person"
          ]
        }
      ]
    },
    {
      "verb": "flow-rerun",
      "routes": [
        {
          "path": "/api/control/flows/rerun",
          "target": "flows"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "rerun",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "skip",
              "type": "string",
              "summary": "steps not to run, comma separated (replaces the proposal's skips)"
            },
            {
              "name": "add",
              "type": "string",
              "summary": "non-candidate steps to run too, comma separated"
            },
            {
              "name": "plan",
              "type": "integer",
              "summary": "the plan number (default: the open one)"
            }
          ],
          "summary": "run the open plan: its candidates minus the skips (default: the model's proposed skips) plus additions; needs a person token",
          "examples": [
            "orca flow rerun fr-1234 --skip cover,pick-title --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "discard-plan",
          "access": "token",
          "positionals": [
            {
              "name": "run",
              "summary": "a flow run id (fr-…) or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "plan",
              "type": "integer",
              "summary": "the plan number (default: the open one)"
            }
          ],
          "summary": "withdraw the open plan instead of running it: nothing re-runs, the feedback that made it is excluded; needs a person token",
          "examples": [
            "orca flow discard-plan fr-1234 --as-person"
          ]
        }
      ]
    },
    {
      "verb": "flow-start",
      "routes": [
        {
          "path": "/api/control/flows",
          "target": "flows"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "pool",
          "tier": "token",
          "predicate": false
        }
      ],
      "humanOnlyFields": [
        "pool"
      ],
      "dispatch": "await service.flowCommand(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "start",
          "access": "open",
          "positionals": [
            {
              "name": "template",
              "summary": "a built-in template id (wechat-article), optionally builtin/<id>@<version>",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "dir",
              "type": "string",
              "summary": "the folder the flow works on (it is imported into the vault; results are copied back)",
              "required": true
            },
            {
              "name": "project",
              "type": "string",
              "summary": "a registered project this run belongs to (its settings layer)"
            },
            {
              "name": "param",
              "type": "string",
              "summary": "a template parameter as key=value (repeatable)",
              "repeatable": true
            },
            {
              "name": "clarify",
              "type": "string",
              "summary": "skip: record the idea as the brief without clarifying"
            },
            {
              "name": "pool",
              "type": "integer",
              "summary": "the run's token pool (default: settings, then the template)",
              "humanOnly": true
            },
            {
              "name": "unattended",
              "type": "boolean",
              "summary": "nobody answers asks: defaults are taken and recorded as decisions"
            }
          ],
          "summary": "start a flow from a built-in template on a folder (--pool needs a person token)",
          "examples": [
            "orca flow start wechat-article --dir ~/posts/tea --param idea='Tea for engineers'"
          ]
        }
      ]
    },
    {
      "verb": "handoff-stop",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/handoff-stop",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.handoffStop(command);",
      "cli": [
        {
          "domain": "group",
          "action": "stop-handoff",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "deadline",
              "type": "string",
              "summary": "UTC YYYY-MM-DDTHH:mm:ss.sssZ"
            }
          ],
          "summary": "stop: running tasks hand off and stop",
          "examples": []
        }
      ]
    },
    {
      "verb": "import-plan",
      "routes": [
        {
          "path": "/api/control/groups/import-plan",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "tokenLimit",
          "tier": "token",
          "predicate": false
        },
        {
          "field": "integration",
          "tier": "token",
          "predicate": false
        }
      ],
      "humanOnlyFields": [
        "tokenLimit",
        "integration"
      ],
      "dispatch": "await service.importPlan(command);",
      "cli": [
        {
          "domain": "group",
          "action": "import",
          "access": "open",
          "positionals": [
            {
              "name": "plan",
              "summary": "a plan id (or unique prefix) from orca project show / config; not with --library",
              "required": false
            }
          ],
          "flags": [
            {
              "name": "group",
              "type": "string",
              "summary": "the new group's id"
            },
            {
              "name": "estimator-profile",
              "type": "string",
              "summary": "estimate with this profile"
            },
            {
              "name": "estimate-mode",
              "type": "string",
              "summary": "strict|soft"
            },
            {
              "name": "library",
              "type": "string",
              "summary": "a plan library entry (orca plan list) instead of a registered plan"
            },
            {
              "name": "version",
              "type": "string",
              "summary": "with --library: the displayed version number or a sha256 prefix (numeric SHA prefixes need sha256:); default: the entry's newest"
            }
          ],
          "summary": "import a registered plan, or a plan library version (--library), as a new draft group",
          "examples": [
            "orca group import plan-a",
            "orca group import --library pl-0123456789abcdef"
          ]
        }
      ]
    },
    {
      "verb": "integrate-now",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/integration/now",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.integrateNow(command);",
      "cli": [
        {
          "domain": "group",
          "action": "integrate",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "integrate the group's finished work at the next round (an idle integration; skips only the retry wait)",
          "examples": []
        }
      ]
    },
    {
      "verb": "multi-dir-landing",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/multi-dir-landing",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.multiDirLanding(command);",
      "cli": [
        {
          "domain": "group",
          "action": "multi-land",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "retry-rest",
              "type": "boolean",
              "summary": "pre-check and land the directories not yet landed"
            },
            {
              "name": "mark-resolved",
              "type": "boolean",
              "summary": "record that the person landed them: they are not due again"
            }
          ],
          "summary": "answer a stopped multi-directory landing: --retry-rest or --mark-resolved",
          "examples": []
        }
      ]
    },
    {
      "verb": "pause-dispatch",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/pause-dispatch",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.pauseDispatch(command);",
      "cli": [
        {
          "domain": "group",
          "action": "pause",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "stop dispatching new runs (running ones finish)",
          "examples": []
        }
      ]
    },
    {
      "verb": "plan-library-archive",
      "routes": [
        {
          "path": "/api/control/plan-library/archive",
          "target": "plan-library"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.planLibraryCommand(command);",
      "cli": [
        {
          "domain": "plan",
          "action": "archive",
          "access": "open",
          "positionals": [
            {
              "name": "entry",
              "summary": "a plan library entry id (pl-…; orca plan list names them)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "hide a library entry from lists (refused while a schedule uses it)",
          "examples": [
            "orca plan archive pl-0123456789abcdef"
          ]
        }
      ]
    },
    {
      "verb": "plan-library-import",
      "routes": [
        {
          "path": "/api/control/plan-library/import",
          "target": "plan-library"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.planLibraryCommand(command);",
      "cli": [
        {
          "domain": "plan",
          "action": "import",
          "access": "token",
          "positionals": [
            {
              "name": "path",
              "summary": "the plan file; read here, never sent as a path",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "name",
              "type": "string",
              "summary": "the entry's name; default: the file's name"
            },
            {
              "name": "entry",
              "type": "string",
              "summary": "append a version to this entry instead of making a new one"
            }
          ],
          "summary": "import a plan file (orca-plan-v1, or a scheduler plan file whose contracts are inlined) into this project's library; needs a person token",
          "examples": [
            "orca plan import plans/weekly.json --as-person",
            "orca plan import exported.orca-plan.json --entry pl-0123456789abcdef --as-person"
          ]
        }
      ]
    },
    {
      "verb": "plan-library-save",
      "routes": [
        {
          "path": "/api/control/plan-library/save",
          "target": "plan-library"
        }
      ],
      "access": "human-only",
      "socketTier": "plan-library-save",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.planLibraryCommand(command);",
      "cli": [
        {
          "domain": "plan",
          "action": "save",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "group",
              "type": "string",
              "summary": "the group whose plan is saved"
            },
            {
              "name": "requirement",
              "type": "string",
              "summary": "the requirement group whose split draft is saved (with --draft)"
            },
            {
              "name": "draft",
              "type": "integer",
              "summary": "the draft number (orca requirement show)"
            },
            {
              "name": "name",
              "type": "string",
              "summary": "the entry's name; default: the group id"
            },
            {
              "name": "entry",
              "type": "string",
              "summary": "append a version to this entry instead of making a new one",
              "humanOnly": true
            }
          ],
          "summary": "save a group's plan, or a requirement's split draft, to the plan library (--entry appends a version: person token)",
          "examples": [
            "orca plan save --group g-1a2b",
            "orca plan save --requirement g-req --draft 2 --name 'export split'",
            "orca plan save --group g-1a2b --entry pl-0123456789abcdef --as-person"
          ]
        }
      ]
    },
    {
      "verb": "proposal-edit",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/proposal/edit",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "proposedGroupLimit",
          "tier": "proposal-edit.proposedGroupLimit",
          "predicate": true
        }
      ],
      "humanOnlyFields": [
        "proposedGroupLimit"
      ],
      "dispatch": "service.editProposal(command);",
      "cli": [
        {
          "domain": "group",
          "action": "cap",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "tokens",
              "type": "string",
              "summary": "finite token ceiling below the current one",
              "required": true
            }
          ],
          "summary": "lower a draft group's token ceiling; raising or removing it requires a person",
          "examples": [
            "orca group cap g1 --tokens 300000"
          ]
        },
        {
          "domain": "proposal",
          "action": "set-budget",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "task",
              "type": "string",
              "summary": "a task's allocation"
            },
            {
              "name": "allocation",
              "type": "string",
              "summary": "work|handoff"
            },
            {
              "name": "goal-review",
              "type": "boolean",
              "summary": "the goal review's allocation"
            },
            {
              "name": "dimension",
              "type": "string",
              "summary": "tokens|activeMs|attempts|sessions",
              "required": true
            },
            {
              "name": "value",
              "type": "string",
              "summary": "a non-negative integer, or none (a task's work tokens only: no ceiling)",
              "required": true
            },
            {
              "name": "proposed-group-limit",
              "type": "string",
              "summary": "also propose the group limit (JSON)",
              "humanOnly": true
            },
            {
              "name": "hard",
              "type": "boolean",
              "summary": "a task's work tokens become a hard cap, not an expectation (groups created after the budget change)"
            }
          ],
          "summary": "set one budget value: --task <t> --allocation work|handoff, or --goal-review; --dimension; --value <n>|none",
          "examples": [
            "orca proposal set-budget g1 --task t1 --allocation work --dimension tokens --value 800000",
            "orca proposal set-budget g1 --task t1 --allocation work --dimension tokens --value 400000 --hard"
          ]
        },
        {
          "domain": "proposal",
          "action": "replace",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "file",
              "type": "string",
              "summary": "the JSON document",
              "required": true
            }
          ],
          "summary": "send a whole operation list {operations, proposedGroupLimit?} from a file; refused without --if-revision",
          "examples": [
            "orca proposal show g1 --json > p.json   # edit the operations",
            "orca proposal replace g1 --file ops.json --if-revision 12"
          ],
          "requiresIfRevision": true
        }
      ]
    },
    {
      "verb": "proposal-set-agent",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/proposal/agent",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.proposalSetAgent(command);",
      "cli": [
        {
          "domain": "proposal",
          "action": "set-agent",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "slot",
              "type": "string",
              "summary": "worker|estimator|reconcile"
            },
            {
              "name": "task",
              "type": "string",
              "summary": "a task's own layer"
            },
            {
              "name": "agent",
              "type": "string",
              "summary": "an installation id"
            },
            {
              "name": "model",
              "type": "string",
              "summary": "a model"
            },
            {
              "name": "clear",
              "type": "boolean",
              "summary": "clear the panel's layer"
            }
          ],
          "summary": "set one agent selection layer (--slot worker|estimator|reconcile, or --task <t>); --clear removes it",
          "examples": []
        }
      ]
    },
    {
      "verb": "ratify-flagged-decision",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/decisions/ratify",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.ratifyFlaggedDecision(command);",
      "cli": [
        {
          "domain": "decision",
          "action": "ratify",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "id",
              "summary": "the decision id",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "why (kept beside the ratification; at most 2048 characters)"
            }
          ],
          "summary": "accept a landed decision Orca flagged (dismiss a review finding, with --note saying why)",
          "examples": []
        }
      ]
    },
    {
      "verb": "recheck-acceptance",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/acceptance/recheck",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.recheckAcceptance(command);",
      "cli": [
        {
          "domain": "group",
          "action": "recheck",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "run failed acceptance again on the same tip or delivered commit",
          "examples": []
        }
      ]
    },
    {
      "verb": "recovery-retry",
      "routes": [
        {
          "path": "/api/control/recovery/retry",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "acknowledge",
          "tier": "open",
          "predicate": false
        }
      ],
      "humanOnlyFields": [
        "acknowledge"
      ],
      "dispatch": "await service.recoveryRetry(command);",
      "cli": [
        {
          "domain": "recovery",
          "action": "retry",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "run",
              "type": "string",
              "summary": "a blocked run"
            },
            {
              "name": "group",
              "type": "string",
              "summary": "a blocked group"
            },
            {
              "name": "acknowledge",
              "type": "string",
              "summary": "charge-remaining-grant|charge-observed-floor: settle a single call's unknown usage (a requirement, estimate or flow call) by charging its remaining grant, then retry (--run only; an agent may send it without a person token, tester follow-up E §8; a requirement or estimate call's charge above 250,000 tokens needs one (C-1); refused to a run Orca dispatched); charge-observed-floor charges instead the floor ccloop observed, marked approximate (a requirement or estimate call with a finite remainder and a known floor; never a flow call)"
            }
          ],
          "summary": "resume a run (--run) or a group (--group) blocked for a reason other than a terminal failure",
          "examples": []
        }
      ]
    },
    {
      "verb": "reject-pending-decision",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/decisions/reject",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.rejectPendingDecision(command);",
      "cli": [
        {
          "domain": "decision",
          "action": "reject",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "id",
              "summary": "the pending item's id",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "because",
              "type": "string",
              "summary": "a line of your own"
            }
          ],
          "summary": "reject a decision a landing refused (records a correction)",
          "examples": []
        }
      ]
    },
    {
      "verb": "remove-group-dependency",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/dependencies/remove",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.removeGroupDependency(command);",
      "cli": [
        {
          "domain": "group",
          "action": "undepend",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "on",
              "type": "string",
              "summary": "the group that must land first",
              "required": true
            }
          ],
          "summary": "remove that wait",
          "examples": []
        }
      ]
    },
    {
      "verb": "reopen-task",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/reopen-task",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.reopenTask(command);",
      "cli": [
        {
          "domain": "task",
          "action": "reopen",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "what the agent should know; delivered as the new run's operator note (at most 2048 bytes)",
              "required": true
            }
          ],
          "summary": "revoke a task's no-change completion and run it again in this group with a note for its agent",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-amend-criterion",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/criteria/amend",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementAmendCriterion(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "amend-criterion",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "ac",
              "type": "string",
              "summary": "the criterion's id (AC1, ...)",
              "required": true
            },
            {
              "name": "text",
              "type": "string",
              "summary": "the corrected criterion (at most 2048 bytes)",
              "required": true
            },
            {
              "name": "note",
              "type": "string",
              "summary": "why the accepted text was wrong (at most 2048 bytes)",
              "required": true
            }
          ],
          "summary": "correct one accepted acceptance criterion's text after a review that did not pass (a person's act; the accepted text is kept)",
          "examples": [
            "orca requirement amend-criterion g1 --ac AC1 --text 'rb-json stays in layer 4 and writes src/retry-budget/report-json.js' --note 'my clarification answer said so' --as-person"
          ]
        }
      ]
    },
    {
      "verb": "requirement-answer",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/answer",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.answerRequirement(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "answer",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "answer",
              "type": "string",
              "summary": "<questionId> or <questionId>=<text>",
              "repeatable": true
            },
            {
              "name": "glossary",
              "type": "string",
              "summary": "<id>=accept|reject",
              "repeatable": true
            },
            {
              "name": "adr",
              "type": "string",
              "summary": "<id>=accept|reject",
              "repeatable": true
            },
            {
              "name": "finish",
              "type": "boolean",
              "summary": "close clarification with these answers: no next round is drafted, and the split is drafted from this round (no requirement consensus follows; the answer names the next command, under --json as `next`)"
            }
          ],
          "summary": "answer the current round: --answer <qid> takes the recommendation, --answer <qid>=<text> answers in words; a question not named takes its recommendation and a glossary entry or ADR not named is accepted, as the Web's defaults",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-clarify-more",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/clarify-more",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementClarifyMore(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "continue",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "grant exactly one more clarification round after the cap",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-classify",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/classify",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementClassify(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "classify",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "scope",
              "type": "string",
              "summary": "small|medium|large",
              "required": true
            },
            {
              "name": "clarity",
              "type": "string",
              "summary": "the clarity class",
              "required": true
            }
          ],
          "summary": "set the requirement's class (it sets the clarification caps)",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-consensus",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/consensus",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementConsensus(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "consensus",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "unanswered",
              "type": "boolean",
              "summary": "agree with a round still awaiting answers: its questions stay open and its glossary entries and ADRs are dropped"
            }
          ],
          "summary": "close clarification at the current round; a round still awaiting answers is refused unless --unanswered",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-draft-accept",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/accept",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.acceptRequirementDraft(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "accept",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "despite-conflicts",
              "type": "boolean",
              "summary": "accept a draft whose split reports it does not meet the requirement as written"
            },
            {
              "name": "without-full-suite",
              "type": "boolean",
              "summary": "go on although the requirement names a full suite no task runs and this project sets no full-suite command (refused requirement-full-suite-unset otherwise)"
            },
            {
              "name": "despite-idea-changes",
              "type": "boolean",
              "summary": "accept changes to function signatures quoted in the idea"
            }
          ],
          "summary": "accept the current draft: the group becomes a draft task group; a draft reporting requirement conflicts is refused unless --despite-conflicts",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-draft-edit",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/edit",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.editRequirementDraft(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "apply-parallel",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "pair",
              "type": "string",
              "summary": "<before>:<after> of a candidate requirement show lists (repeatable); naming none drops nothing",
              "repeatable": true
            },
            {
              "name": "all",
              "type": "boolean",
              "summary": "drop every listed candidate's edge (the old one-shot behaviour)"
            }
          ],
          "summary": "drop the dependsOn edges of the parallel-candidate pairs a person names (--pair, repeatable) or of all of them (--all); the result is the next draft",
          "examples": [
            "orca requirement show g1   # lists the candidates, each as before ∥ after",
            "orca requirement apply-parallel g1 --pair T3:T4a",
            "orca requirement apply-parallel g1 --all"
          ]
        },
        {
          "domain": "requirement",
          "action": "add-implied-path",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "task",
              "type": "string",
              "summary": "the task whose success condition names the path",
              "required": true
            },
            {
              "name": "path",
              "type": "string",
              "summary": "the path, as requirement show lists it",
              "required": true
            }
          ],
          "summary": "add a path the current draft lists as implied to that task's target paths; the result is the next draft",
          "examples": [
            "orca requirement add-implied-path g1 --task cli --path README.md"
          ]
        },
        {
          "domain": "requirement",
          "action": "narrow-path",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "task",
              "type": "string",
              "summary": "the task whose target path is narrowed",
              "required": true
            },
            {
              "name": "path",
              "type": "string",
              "summary": "the target path as the draft lists it (for example src/**)",
              "required": true
            },
            {
              "name": "to",
              "type": "string",
              "summary": "a path inside it the task writes (repeatable)",
              "required": true,
              "repeatable": true
            }
          ],
          "summary": "replace one of a task's target paths in the current draft with paths inside it; the result is the next draft",
          "examples": [
            "orca requirement show g1   # lists 'run one after the other only because their target paths overlap'",
            "orca requirement narrow-path g1 --task velocity --path 'src/**' --to src/report/velocity.js"
          ]
        },
        {
          "domain": "requirement",
          "action": "drop-path",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "task",
              "type": "string",
              "summary": "the task whose target path is removed",
              "required": true
            },
            {
              "name": "path",
              "type": "string",
              "summary": "the target path as the draft lists it",
              "required": true
            }
          ],
          "summary": "remove one of a task's target paths in the current draft (never its last); the result is the next draft",
          "examples": [
            "orca requirement show g1   # health-model lists src/health/report.js, which only health-report writes",
            "orca requirement drop-path g1 --task health-model --path src/health/report.js"
          ]
        }
      ]
    },
    {
      "verb": "requirement-draft-feedback",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/feedback",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementDraftFeedback(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "feedback",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "text",
              "type": "string",
              "summary": "what to change",
              "required": true
            }
          ],
          "summary": "ask for a new draft of the split",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-open",
      "routes": [
        {
          "path": "/api/control/requirements",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [
        {
          "field": "limit",
          "tier": "token",
          "predicate": false
        }
      ],
      "humanOnlyFields": [
        "limit"
      ],
      "dispatch": "await service.openRequirement(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "open",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "idea",
              "type": "string",
              "summary": "what to build",
              "required": true
            },
            {
              "name": "group",
              "type": "string",
              "summary": "the new group's id"
            },
            {
              "name": "language",
              "type": "string",
              "summary": "en|zh: the requirement's content language"
            },
            {
              "name": "limit",
              "type": "string",
              "summary": "a token count, or the requirement's budget as JSON {tokens,activeMs,attempts,sessions} (a partial one takes the default for the rest: {\"tokens\":null,\"activeMs\":14400000,\"attempts\":40,\"sessions\":40})",
              "humanOnly": true
            },
            {
              "name": "agent",
              "type": "string",
              "summary": "the installation that runs this requirement's agent calls (orca agent list); default: your agent preferences, else the one installed agent when exactly one is"
            }
          ],
          "summary": "open a requirement from an idea; the group id is generated unless --group names one",
          "examples": [
            "orca requirement open --idea \"add a dark mode\"",
            "orca requirement open --idea \"add a dark mode\" --agent claude-main"
          ]
        }
      ]
    },
    {
      "verb": "requirement-resplit",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/resplit",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementResplit(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "resplit",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "text",
              "type": "string",
              "summary": "what was wrong with the accepted split",
              "required": true
            },
            {
              "name": "group",
              "type": "string",
              "summary": "the new group's id (default: generated)"
            }
          ],
          "summary": "split an accepted requirement again as a new group (before confirm): the clarification is copied, the new split gets the feedback, this group is archived",
          "examples": [
            "orca requirement resplit g-1 --text \"the two modules do not import each other; run them in parallel\""
          ]
        }
      ]
    },
    {
      "verb": "requirement-revise",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/revise",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.requirementRevise(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "revise",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "round",
              "type": "string",
              "summary": "the round number to revise",
              "required": true
            },
            {
              "name": "file",
              "type": "string",
              "summary": "the answers JSON {answers, glossaryDecisions, adrDecisions, reason?, exclude?}",
              "required": true
            }
          ],
          "summary": "revise an answered clarification round (a new round; at most one clarify call)",
          "examples": []
        }
      ]
    },
    {
      "verb": "requirement-set-agent",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/requirement/set-agent",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.requirementSetAgent(command);",
      "cli": [
        {
          "domain": "requirement",
          "action": "set-agent",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "agent",
              "type": "string",
              "summary": "the installation (orca agent list); default: as your agent preferences choose"
            },
            {
              "name": "model",
              "type": "string",
              "summary": "the model, as the installation's catalog lists it (orca agent models <installation>)"
            }
          ],
          "summary": "re-select the requirement's agent; a round or draft blocked on the old one is drafted again",
          "examples": [
            "orca requirement set-agent g-1 --model tokenswitch/mode-x",
            "orca requirement set-agent g-1 --agent codex-main --model gpt-5"
          ]
        }
      ]
    },
    {
      "verb": "resolve-folder-change",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/folder-change",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.resolveFolderChange(command);",
      "cli": [
        {
          "domain": "group",
          "action": "folder-change",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "take-folder",
              "type": "boolean",
              "summary": "keep the folder's changes and continue"
            },
            {
              "name": "recheck",
              "type": "boolean",
              "summary": "look at the folder again"
            },
            {
              "name": "withhold",
              "type": "boolean",
              "summary": "leave these paths out of the folder and place the rest"
            },
            {
              "name": "dir",
              "type": "string",
              "summary": "the multi project's folder member (required on a multi group)"
            }
          ],
          "summary": "answer a folder change that stopped placement: --take-folder, --recheck or --withhold",
          "examples": []
        }
      ]
    },
    {
      "verb": "resolve-integration-conflict",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/integration/resolve",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.resolveIntegrationConflict(command);",
      "cli": [
        {
          "domain": "group",
          "action": "resolve-integration",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "approve an agent resolving the group's integration conflict",
          "examples": []
        }
      ]
    },
    {
      "verb": "resume-check",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/checks/resume",
          "target": "repository"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.resumeCheck(command);",
      "cli": [
        {
          "domain": "check",
          "action": "resume",
          "access": "open",
          "positionals": [
            {
              "name": "kind",
              "summary": "integration-check|model-review",
              "required": true
            }
          ],
          "flags": [],
          "summary": "re-arm a check kind paused after three errored runs in this project",
          "examples": [
            "orca check resume model-review"
          ]
        }
      ]
    },
    {
      "verb": "resume-dispatch",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/resume-dispatch",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.resumeDispatch(command);",
      "cli": [
        {
          "domain": "group",
          "action": "resume",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "dispatch again after a pause",
          "examples": []
        }
      ]
    },
    {
      "verb": "resume-from-handoff",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/resume-from-handoff",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.resumeFromHandoff(command);",
      "cli": [
        {
          "domain": "group",
          "action": "resume-handoff",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "continue",
              "type": "string",
              "summary": "a task to continue (repeatable)",
              "repeatable": true
            },
            {
              "name": "note",
              "type": "string",
              "summary": "a note the continued run's agent reads at its next plan/execute (at most 4096 bytes)"
            },
            {
              "name": "note-scope",
              "type": "string",
              "summary": "next-attempt (default) or remaining-attempts"
            }
          ],
          "summary": "resume after a completed handoff; --continue <task> continues that task from its checkpoint",
          "examples": []
        }
      ]
    },
    {
      "verb": "retry-integration",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/integration/retry",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.retryIntegration(command);",
      "cli": [
        {
          "domain": "group",
          "action": "retry-integration",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "a blocked or conflicted integration back to idle",
          "examples": []
        }
      ]
    },
    {
      "verb": "retry-task",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/retry-task",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.retryTaskOnAgent(command);",
      "cli": [
        {
          "domain": "task",
          "action": "retry",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "agent",
              "type": "string",
              "summary": "retry on this agent installation instead (quota failover spec §8; not for a task with skills); `auto` hands the choice back to orca-auto (unlocks a task a switch pinned); refused to a run Orca dispatched"
            },
            {
              "name": "model",
              "type": "string",
              "summary": "retry with this model (orca agent models <installation> lists them; checked against the catalog where one is read, codex): on --agent's installation, else the task's own; not with --agent auto; refused to a run Orca dispatched"
            },
            {
              "name": "allow-observed-paths",
              "type": "boolean",
              "summary": "allow only the exact paths the last blocked run reported missing; inspect `orca run show` first"
            },
            {
              "name": "after",
              "type": "string",
              "summary": "run the task after this sibling task (it stopped writing a file that sibling changes at the same time): waits for it to finish and stops denying its files; not with --allow-observed-paths"
            },
            {
              "name": "work",
              "type": "string",
              "summary": "add work to the task's budget for this retry and every later run, as JSON {tokens?,activeMs?,attempts?,sessions?} (an omitted dimension adds 0); a person may always, an agent up to the orchestration agent top-up cap; refused to a run Orca dispatched; only a task under the optional token policy"
            }
          ],
          "summary": "start again a task whose current run failed (the run read now is the one retried), optionally on another installation",
          "examples": []
        }
      ]
    },
    {
      "verb": "review-accept",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/review/accept",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.reviewAccept(command);",
      "cli": [
        {
          "domain": "group",
          "action": "review-accept",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "why the group is accepted as it is (at most 2048 bytes)",
              "required": true
            }
          ],
          "summary": "accept a group whose requirement review did not pass as it is, with why",
          "examples": []
        }
      ]
    },
    {
      "verb": "review-fix",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/review/fix",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.reviewFix(command);",
      "cli": [
        {
          "domain": "group",
          "action": "review-fix",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "goal",
              "type": "string",
              "summary": "what the fix task should do (at most 4096 bytes)",
              "required": true
            },
            {
              "name": "path",
              "type": "string",
              "summary": "a file the fix task may write (default: the files the review named)",
              "repeatable": true
            }
          ],
          "summary": "open a fix task in the group for what its requirement review found (does not use up an automatic round)",
          "examples": []
        }
      ]
    },
    {
      "verb": "review-rerun",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/review/rerun",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.reviewRerun(command);",
      "cli": [
        {
          "domain": "group",
          "action": "review-rerun",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "what the reviewer should look at (at most 2048 bytes)",
              "required": true
            }
          ],
          "summary": "run a group's requirement review again, telling the reviewer what to look at",
          "examples": [
            "orca group review-rerun g1 --note 'the red test is the known flaky one; look at it now that it is answered'"
          ]
        }
      ]
    },
    {
      "verb": "revoke-allowance",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/allowances/revoke",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.revokeAllowance(command);",
      "cli": [
        {
          "domain": "decision",
          "action": "revoke-allowance",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "id",
              "summary": "the allowance id (allow-<n>)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "stop an allowance of this group for later requests (what it let through stays)",
          "examples": []
        }
      ]
    },
    {
      "verb": "run-check-now",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/checks/run",
          "target": "repository"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.runCheckNow(command);",
      "cli": [
        {
          "domain": "check",
          "action": "run",
          "access": "open",
          "positionals": [
            {
              "name": "kind",
              "summary": "integration-check|model-review",
              "required": true
            }
          ],
          "flags": [],
          "summary": "run a check kind now in this project (ignores its trigger; still waits for a run in flight and skips an empty range)",
          "examples": [
            "orca check run model-review"
          ]
        }
      ]
    },
    {
      "verb": "schedule-enable",
      "routes": [
        {
          "path": "/api/control/schedules/:scheduleId/enable",
          "target": "schedule"
        }
      ],
      "access": "human-only",
      "socketTier": "schedule-enable",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.scheduleCommand(command);",
      "cli": [
        {
          "domain": "schedule",
          "action": "enable",
          "access": "token",
          "positionals": [
            {
              "name": "schedule",
              "summary": "a schedule id (orca schedule list)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "turn a schedule's fires on; needs a person token",
          "examples": [
            "orca schedule enable sch-weekly --as-person"
          ]
        },
        {
          "domain": "schedule",
          "action": "disable",
          "access": "open",
          "positionals": [
            {
              "name": "schedule",
              "summary": "a schedule id (orca schedule list)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "turn a schedule's fires off (its row and fires stay)",
          "examples": [
            "orca schedule disable sch-weekly"
          ]
        }
      ]
    },
    {
      "verb": "schedule-from-group",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/schedule",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.scheduleCommand(command);",
      "cli": [
        {
          "domain": "group",
          "action": "schedule",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "cron",
              "type": "string",
              "summary": "5-field cron (minute hour day month weekday), at most hourly",
              "required": true
            },
            {
              "name": "token-limit",
              "type": "integer",
              "summary": "the fired groups' token limit; default: unlimited"
            },
            {
              "name": "name",
              "type": "string",
              "summary": "the schedule's name; default: the template, entry or group"
            },
            {
              "name": "disabled",
              "type": "boolean",
              "summary": "create it switched off"
            },
            {
              "name": "id",
              "type": "string",
              "summary": "the schedule's id; default: sch-<slug of the name>"
            }
          ],
          "summary": "schedule this group from its archived plan: one library version pins the fires; needs a person token",
          "examples": [
            "orca group schedule g-1a2b --cron '0 9 * * 1' --name weekly --as-person"
          ]
        }
      ]
    },
    {
      "verb": "schedule-remove",
      "routes": [
        {
          "path": "/api/control/schedules/:scheduleId/remove",
          "target": "schedule"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.scheduleCommand(command);",
      "cli": [
        {
          "domain": "schedule",
          "action": "remove",
          "access": "open",
          "positionals": [
            {
              "name": "schedule",
              "summary": "a schedule id (orca schedule list)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "mark a schedule removed: it never fires again and frees its place in the limit",
          "examples": [
            "orca schedule remove sch-weekly"
          ]
        }
      ]
    },
    {
      "verb": "schedule-resume",
      "routes": [
        {
          "path": "/api/control/schedules/:scheduleId/resume",
          "target": "schedule"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.scheduleCommand(command);",
      "cli": [
        {
          "domain": "schedule",
          "action": "resume",
          "access": "open",
          "positionals": [
            {
              "name": "schedule",
              "summary": "a schedule id (orca schedule list)",
              "required": true
            }
          ],
          "flags": [],
          "summary": "resume a schedule paused after repeated failed starts",
          "examples": [
            "orca schedule resume sch-weekly"
          ]
        }
      ]
    },
    {
      "verb": "schedule-set",
      "routes": [
        {
          "path": "/api/control/schedules/:scheduleId",
          "target": "schedule"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.scheduleCommand(command);",
      "cli": [
        {
          "domain": "schedule",
          "action": "add flow",
          "access": "token",
          "positionals": [
            {
              "name": "template",
              "summary": "a builtin template (wechat-article or wechat-article@3)",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "cron",
              "type": "string",
              "summary": "5-field cron (minute hour day month weekday), at most hourly",
              "required": true
            },
            {
              "name": "param",
              "type": "string",
              "summary": "a template param, k=v (repeatable)",
              "repeatable": true
            },
            {
              "name": "clarify",
              "type": "string",
              "summary": "skip: do not ask the template's clarifications"
            },
            {
              "name": "unattended",
              "type": "boolean",
              "summary": "start without a person watching"
            },
            {
              "name": "pool",
              "type": "integer",
              "summary": "how much flow-run capacity one fire may take"
            },
            {
              "name": "name",
              "type": "string",
              "summary": "the schedule's name; default: the template, entry or group"
            },
            {
              "name": "disabled",
              "type": "boolean",
              "summary": "create it switched off"
            },
            {
              "name": "id",
              "type": "string",
              "summary": "the schedule's id; default: sch-<slug of the name>"
            }
          ],
          "summary": "a builtin flow template on a cron (at most hourly), at the version the build ships; needs a person token",
          "examples": [
            "orca schedule add flow wechat-article --cron '0 9 * * 1' --param idea='a topic' --name weekly --as-person"
          ]
        },
        {
          "domain": "schedule",
          "action": "add group",
          "access": "token",
          "positionals": [
            {
              "name": "entry",
              "summary": "a plan library entry (pl-…; orca plan list names them)",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "version",
              "type": "string",
              "summary": "the version's sha256 (orca plan show lists them)",
              "required": true
            },
            {
              "name": "cron",
              "type": "string",
              "summary": "5-field cron (minute hour day month weekday), at most hourly",
              "required": true
            },
            {
              "name": "token-limit",
              "type": "integer",
              "summary": "the fired groups' token limit; default: unlimited"
            },
            {
              "name": "name",
              "type": "string",
              "summary": "the schedule's name; default: the template, entry or group"
            },
            {
              "name": "disabled",
              "type": "boolean",
              "summary": "create it switched off"
            },
            {
              "name": "id",
              "type": "string",
              "summary": "the schedule's id; default: sch-<slug of the name>"
            }
          ],
          "summary": "a plan library entry at one explicit version on a cron; --version is required (orca plan show lists an entry's versions); needs a person token",
          "examples": [
            "orca schedule add group pl-0123456789abcdef --version 3f2a… --cron '0 9 * * 1' --name weekly --as-person"
          ]
        },
        {
          "domain": "schedule",
          "action": "edit",
          "access": "token",
          "positionals": [
            {
              "name": "schedule",
              "summary": "a schedule id (orca schedule list)",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "cron",
              "type": "string",
              "summary": "5-field cron (minute hour day month weekday), at most hourly"
            },
            {
              "name": "param",
              "type": "string",
              "summary": "a template param, k=v (repeatable)",
              "repeatable": true
            },
            {
              "name": "name",
              "type": "string",
              "summary": "the schedule's name; default: the template, entry or group"
            },
            {
              "name": "repin",
              "type": "string",
              "summary": "a group schedule's new version sha256 (orca plan show lists them)"
            },
            {
              "name": "pool",
              "type": "integer",
              "summary": "how much flow-run capacity one fire may take"
            },
            {
              "name": "token-limit",
              "type": "integer",
              "summary": "the fired groups' token limit; default: unlimited"
            },
            {
              "name": "unlimited",
              "type": "boolean",
              "summary": "the group's token limit back to unlimited"
            }
          ],
          "summary": "change a schedule's cron or name, a flow's params and pool, or a group's pinned version and token limit; needs a person token",
          "examples": [
            "orca schedule edit sch-weekly --cron '0 10 * * 1' --as-person",
            "orca schedule edit sch-weekly --repin 3f2a… --as-person"
          ]
        }
      ]
    },
    {
      "verb": "set-agent-preferences",
      "routes": [
        {
          "path": "/api/control/operator/agent-preferences",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.setAgentPreferences(command);",
      "cli": [
        {
          "domain": "agent",
          "action": "set-preferences",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "file",
              "type": "string",
              "summary": "the preferences JSON: the .preferences of `orca agent preferences --json`, {defaultAgent?, perAgent: {<installation>: {model?, contextWindow?}}, estimator?, reconcile?, review?}"
            },
            {
              "name": "review",
              "type": "string",
              "summary": "the model review's agent, <installation>[:<model>] (on top of --file, else of the current preferences)"
            }
          ],
          "summary": "set the operator's agent preferences from a JSON file, or only the model review's agent (--review)",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-check-locks",
      "routes": [
        {
          "path": "/api/control/operator/checks/locks",
          "target": "orchestration"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setCheckLocks(command);",
      "cli": [
        {
          "domain": "check",
          "action": "lock",
          "access": "token",
          "positionals": [],
          "flags": [
            {
              "name": "lock",
              "type": "string",
              "summary": "integrationCheck.command|modelReview.budgetTokens (repeatable)",
              "repeatable": true
            }
          ],
          "summary": "set the global lock list (needs a person token); no --lock clears every lock",
          "examples": [
            "orca check lock --lock modelReview.budgetTokens --as-person",
            "orca check lock --as-person"
          ]
        }
      ]
    },
    {
      "verb": "set-check-settings",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/checks/settings",
          "target": "repository"
        },
        {
          "path": "/api/control/operator/checks/settings",
          "target": "orchestration"
        }
      ],
      "access": "human-only",
      "socketTier": "set-check-settings",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setCheckSettings(command);",
      "cli": [
        {
          "domain": "check",
          "action": "set",
          "access": "open",
          "positionals": [
            {
              "name": "kind",
              "summary": "integration-check|model-review",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "global",
              "type": "boolean",
              "summary": "the global layer (every project without its own value) instead of this project's"
            },
            {
              "name": "on",
              "type": "boolean",
              "summary": "switch the kind's event trigger on"
            },
            {
              "name": "off",
              "type": "boolean",
              "summary": "switch the kind's event trigger off (its scheduled checks still run)"
            },
            {
              "name": "trigger",
              "type": "string",
              "summary": "the whole trigger as JSON {all:[{any:[{kind:…},…]},…]}"
            },
            {
              "name": "command",
              "type": "string",
              "summary": "integration-check: a command to run instead of the groups' own checks",
              "humanOnly": true
            },
            {
              "name": "no-command",
              "type": "boolean",
              "summary": "integration-check: run the groups' own checks"
            },
            {
              "name": "budget-tokens",
              "type": "integer",
              "summary": "model-review: the review's token budget",
              "humanOnly": true
            },
            {
              "name": "max-groups",
              "type": "integer",
              "summary": "model-review: at most this many groups per review"
            }
          ],
          "summary": "set a check kind's fields in this project (or --global); --command and --budget-tokens need a person token",
          "examples": [
            "orca check set model-review --off",
            "orca check set integration-check --on --no-command",
            "orca check set model-review --budget-tokens 500000 --global --as-person"
          ]
        },
        {
          "domain": "check",
          "action": "adopt",
          "access": "token",
          "positionals": [],
          "flags": [],
          "summary": "set this project's full-suite (integration-check) command to the one Orca detected (check show: suggestedCommand); needs a person token",
          "examples": [
            "orca check adopt --as-person"
          ]
        },
        {
          "domain": "check",
          "action": "reset",
          "access": "open",
          "positionals": [
            {
              "name": "kind",
              "summary": "integration-check|model-review",
              "required": true
            },
            {
              "name": "field",
              "summary": "enabled|trigger|command (integration-check); enabled|trigger|budgetTokens|maxGroupsPerReview (model-review)",
              "required": true,
              "variadic": true
            }
          ],
          "flags": [
            {
              "name": "global",
              "type": "boolean",
              "summary": "the global layer (every project without its own value) instead of this project's"
            }
          ],
          "summary": "remove a kind's fields from this project (or --global) so the next layer applies",
          "examples": [
            "orca check reset model-review trigger budgetTokens"
          ]
        }
      ]
    },
    {
      "verb": "set-criteria-review",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/criteria-review",
          "target": "per-verb"
        }
      ],
      "access": "human-only",
      "socketTier": "open",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setCriteriaReview(command);",
      "cli": [
        {
          "domain": "project",
          "action": "set-criteria-review",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "on",
              "type": "boolean",
              "summary": "switch it on"
            },
            {
              "name": "off",
              "type": "boolean",
              "summary": "switch it off"
            }
          ],
          "summary": "whether Orca's reviewer judges a flagged test change before a person sees it",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-flow-locks",
      "routes": [
        {
          "path": "/api/control/operator/flows/locks",
          "target": "orchestration"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setFlowLocks(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "settings lock",
          "access": "token",
          "positionals": [
            {
              "name": "field",
              "summary": "effects.<class>|allowedSkillSources|budgets.tokensPerRun",
              "required": true
            }
          ],
          "flags": [],
          "summary": "lock one global flow setting (needs a person token): a locked field may only be tightened in a project",
          "examples": [
            "orca flow settings lock effects.irreversible --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "settings unlock",
          "access": "token",
          "positionals": [
            {
              "name": "field",
              "summary": "effects.<class>|allowedSkillSources|budgets.tokensPerRun",
              "required": true
            }
          ],
          "flags": [],
          "summary": "unlock one global flow setting (needs a person token): a locked field may only be tightened in a project",
          "examples": [
            "orca flow settings unlock effects.irreversible --as-person"
          ]
        }
      ]
    },
    {
      "verb": "set-flow-settings",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/flows/settings",
          "target": "repository"
        },
        {
          "path": "/api/control/operator/flows/settings",
          "target": "orchestration"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setFlowSettings(command);",
      "cli": [
        {
          "domain": "flow",
          "action": "settings set",
          "access": "token",
          "positionals": [
            {
              "name": "field",
              "summary": "effects.local|effects.cost|effects.external|effects.irreversible|rerunReview|rerunAskTimeoutSeconds|roles|allowedSkillSources|budgets.tokensPerRun|paramDefaults.<template>.<param>",
              "required": true
            },
            {
              "name": "value",
              "summary": "a level (apply-flag|confirm|stage-only|follow-template), auto|review, an integer, JSON, or a preset's value",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "global",
              "type": "boolean",
              "summary": "the global layer (every project without its own value) instead of this project's"
            }
          ],
          "summary": "set one flow setting in this project (or --global); needs a person token",
          "examples": [
            "orca flow settings set effects.external confirm --as-person",
            "orca flow settings set budgets.tokensPerRun 1000000 --global --as-person",
            "orca flow settings set rerunAskTimeoutSeconds 600 --global --as-person",
            "orca flow settings set paramDefaults.wechat-article.coverImage /covers/tea.png --global --as-person"
          ]
        },
        {
          "domain": "flow",
          "action": "settings clear",
          "access": "token",
          "positionals": [
            {
              "name": "field",
              "summary": "effects.local|effects.cost|effects.external|effects.irreversible|rerunReview|rerunAskTimeoutSeconds|roles|allowedSkillSources|budgets.tokensPerRun|paramDefaults.<template>.<param>|paramDefaults",
              "required": true,
              "variadic": true
            }
          ],
          "flags": [
            {
              "name": "global",
              "type": "boolean",
              "summary": "the global layer (every project without its own value) instead of this project's"
            }
          ],
          "summary": "remove flow settings from this project (or --global) so the next layer applies; needs a person token",
          "examples": [
            "orca flow settings clear effects.cost rerunReview --as-person",
            "orca flow settings clear paramDefaults.wechat-article.coverImage --global --as-person"
          ]
        }
      ]
    },
    {
      "verb": "set-group-integration",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/integration",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "set-group-integration",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.setGroupIntegration(command);",
      "cli": [
        {
          "domain": "group",
          "action": "set-integration",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "delivery",
              "type": "string",
              "summary": "keep|local|push-target|push-branch|github-pr|working-tree; local needs trigger, method, target; push-target needs trigger, method, target, remote; push-branch and github-pr need trigger, target, remote (working-tree: written into the registered checkout, uncommitted, once the group is accepted; the project setter always needs a person token, the group setter for anything but keep)",
              "required": true
            },
            {
              "name": "trigger",
              "type": "string",
              "summary": "task|group"
            },
            {
              "name": "method",
              "type": "string",
              "summary": "merge|squash"
            },
            {
              "name": "target",
              "type": "string",
              "summary": "an existing target branch; for push-branch it is the baseline checked, while Orca pushes orca/<group>"
            },
            {
              "name": "remote",
              "type": "string",
              "summary": "the remote"
            },
            {
              "name": "history-source",
              "type": "string",
              "summary": "local only: <taskId>=refs/heads/<branch>, in merge order (repeatable); delivers each task's named source branch as a direct second parent on the target (needs --trigger group --method merge)",
              "repeatable": true
            },
            {
              "name": "history-artifact",
              "type": "string",
              "summary": "with --history-source: a file the final target tree must hold (repeatable)",
              "repeatable": true
            }
          ],
          "summary": "where this group's finished work goes",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-integration-scheme",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/integration",
          "target": "per-verb"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.setIntegrationScheme(command);",
      "cli": [
        {
          "domain": "project",
          "action": "set-integration",
          "access": "token",
          "positionals": [],
          "flags": [
            {
              "name": "delivery",
              "type": "string",
              "summary": "keep|local|push-target|push-branch|github-pr|working-tree; local needs trigger, method, target; push-target needs trigger, method, target, remote; push-branch and github-pr need trigger, target, remote (working-tree: written into the registered checkout, uncommitted, once the group is accepted; the project setter always needs a person token, the group setter for anything but keep)",
              "required": true
            },
            {
              "name": "trigger",
              "type": "string",
              "summary": "task|group"
            },
            {
              "name": "method",
              "type": "string",
              "summary": "merge|squash"
            },
            {
              "name": "target",
              "type": "string",
              "summary": "an existing target branch; for push-branch it is the baseline checked, while Orca pushes orca/<group>"
            },
            {
              "name": "remote",
              "type": "string",
              "summary": "the remote"
            },
            {
              "name": "history-source",
              "type": "string",
              "summary": "local only: <taskId>=refs/heads/<branch>, in merge order (repeatable); delivers each task's named source branch as a direct second parent on the target (needs --trigger group --method merge)",
              "repeatable": true
            },
            {
              "name": "history-artifact",
              "type": "string",
              "summary": "with --history-source: a file the final target tree must hold (repeatable)",
              "repeatable": true
            }
          ],
          "summary": "where the project's finished work goes by default",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-limit",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/set-limit",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setLimit(command);",
      "cli": [
        {
          "domain": "group",
          "action": "set-limit",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "limit",
              "type": "string",
              "summary": "a token count, or a budget object {tokens,activeMs,attempts,sessions} (a partial one keeps the group's current values for the rest)",
              "required": true
            }
          ],
          "summary": "set the group's budget limit",
          "examples": [
            "orca group set-limit g1 --limit 24000000 --as-person",
            "orca group set-limit g1 --limit '{\"tokens\":24000000}' --as-person",
            "orca group set-limit g1 --limit '{\"tokens\":24000000,\"activeMs\":3600000,\"attempts\":6,\"sessions\":6}' --as-person"
          ]
        }
      ]
    },
    {
      "verb": "set-orchestration-settings",
      "routes": [
        {
          "path": "/api/control/operator/set-orchestration-settings",
          "target": "orchestration"
        }
      ],
      "access": "human-only",
      "socketTier": "set-orchestration-settings",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setOrchestrationSettings(command);",
      "cli": [
        {
          "domain": "orchestration",
          "action": "set",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "max-running-groups",
              "type": "integer",
              "summary": "1..64"
            },
            {
              "name": "criteria-review",
              "type": "string",
              "summary": "on|off: the reviewer's global default"
            },
            {
              "name": "quota-wait",
              "type": "string",
              "summary": "an installation whose quota failures are retried after 30 min (repeatable)",
              "repeatable": true
            },
            {
              "name": "failover-order",
              "type": "string",
              "summary": "the installations a quota failure switches a task to, in order (repeatable; unset = the agents table's order)",
              "repeatable": true
            },
            {
              "name": "failover-off",
              "type": "boolean",
              "summary": "never switch a task's installation after a quota failure (an empty failover order)"
            },
            {
              "name": "agent-top-up-cap",
              "type": "string",
              "summary": "the most agents may add to one group's tasks by `task retry --work`, summed per group, as JSON {tokens,activeMs,attempts,sessions}"
            },
            {
              "name": "agent-top-up-cap-off",
              "type": "boolean",
              "summary": "agents may not add work to a retry (the default)"
            },
            {
              "name": "criteria-review-tokens",
              "type": "integer",
              "summary": "the work tokens a criteria-review judge gets when the flagged task's contract has no token ceiling (default 200000; a person's setting)"
            },
            {
              "name": "record-prune",
              "type": "string",
              "summary": "on|off (default off): when on, once a day the panel drops the prompt text of single calls (review, clarify, split, estimate) that ended over 30 days ago, keeping its digest and size; `orca gc --include-records` shows what it would drop"
            },
            {
              "name": "membership-index",
              "type": "string",
              "summary": "on|off (default on): when on, the panel maintains a derived group-membership index in one bounded turn per pass and the open-group route reads it when it is verified and clean, falling back to the live scan otherwise; `orca control get health` reports its state"
            },
            {
              "name": "orphan-reclaim",
              "type": "string",
              "summary": "<days>|off (default 30): once a day the panel deletes archived groups whose project is no longer registered, after they have been orphaned and idle that many days (exporting their rows first); off stops it. `orca gc --orphans` shows what it would delete"
            },
            {
              "name": "orphan-hold",
              "type": "string",
              "summary": "a group id no orphan reclaim (automatic or orca gc --orphans) may delete (repeatable)",
              "repeatable": true
            },
            {
              "name": "orphan-unhold",
              "type": "string",
              "summary": "remove a group id from the orphan-reclaim hold list (repeatable)",
              "repeatable": true
            }
          ],
          "summary": "how many groups run at once; the reviewer default; quota-wait installations; the quota failover order; the agent top-up cap; the criteria-review judge's grant; a setting left out keeps its current value",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-scheduled-check",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/checks/scheduled",
          "target": "repository"
        },
        {
          "path": "/api/control/operator/checks/scheduled",
          "target": "orchestration"
        }
      ],
      "access": "human-only",
      "socketTier": "set-scheduled-check",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setScheduledCheck(command);",
      "cli": [
        {
          "domain": "check",
          "action": "schedule",
          "access": "open",
          "positionals": [
            {
              "name": "id",
              "summary": "the scheduled check's id (a-z, 0-9, -)",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "global",
              "type": "boolean",
              "summary": "the global layer (every project without its own value) instead of this project's"
            },
            {
              "name": "kind",
              "type": "string",
              "summary": "integration-check|model-review"
            },
            {
              "name": "cron",
              "type": "string",
              "summary": "5 fields, at most hourly, in the usage calendar's time zone"
            },
            {
              "name": "off",
              "type": "boolean",
              "summary": "keep it, disabled (a project entry with a global id disables it here)"
            },
            {
              "name": "remove",
              "type": "boolean",
              "summary": "remove it from the layer"
            }
          ],
          "summary": "add, replace or remove a scheduled check in this project (or --global); adding or enabling one needs a person token",
          "examples": [
            "orca check schedule weekly --kind model-review --cron '0 9 * * 1' --as-person",
            "orca check schedule weekly --remove"
          ]
        }
      ]
    },
    {
      "verb": "set-spend-cap",
      "routes": [
        {
          "path": "/api/control/operator/set-spend-cap",
          "target": "spend"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setSpendCap(command);",
      "cli": [
        {
          "domain": "usage",
          "action": "set-cap",
          "access": "token",
          "positionals": [],
          "flags": [
            {
              "name": "scope",
              "type": "string",
              "summary": "all|repo:<repoId>",
              "required": true
            },
            {
              "name": "period",
              "type": "string",
              "summary": "total|week|month",
              "required": true
            },
            {
              "name": "tokens",
              "type": "integer",
              "summary": "the cap",
              "required": true
            }
          ],
          "summary": "set a spend cap",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-task-labels",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/tasks/:taskId/labels",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setTaskLabels(command);",
      "cli": [
        {
          "domain": "task",
          "action": "set-labels",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "label",
              "type": "string",
              "summary": "a label",
              "repeatable": true
            },
            {
              "name": "clear",
              "type": "boolean",
              "summary": "drop the operator's labels"
            }
          ],
          "summary": "set a task's labels (--label repeatable), or --clear back to the plan's",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-task-loop",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/tasks/:taskId/loop",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.setTaskLoop(command);",
      "cli": [
        {
          "domain": "task",
          "action": "set-loop",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "file",
              "type": "string",
              "summary": "the loop JSON",
              "required": true
            }
          ],
          "summary": "set a task's loop plan from a JSON file {plan,inputs,work,workProvenance?,skills?}",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-usage-calendar",
      "routes": [
        {
          "path": "/api/control/operator/set-usage-calendar",
          "target": "spend"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.setUsageCalendar(command);",
      "cli": [
        {
          "domain": "usage",
          "action": "set-calendar",
          "access": "token",
          "positionals": [],
          "flags": [
            {
              "name": "time-zone",
              "type": "string",
              "summary": "an IANA zone",
              "required": true
            },
            {
              "name": "week-start",
              "type": "integer",
              "summary": "1 Monday .. 7 Sunday",
              "required": true
            }
          ],
          "summary": "the usage calendar's time zone and first weekday",
          "examples": []
        }
      ]
    },
    {
      "verb": "set-workspace-mode",
      "routes": [
        {
          "path": "/api/control/repositories/:repoId/workspace-mode",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.setWorkspaceMode(command);",
      "cli": [
        {
          "domain": "project",
          "action": "set-workspace-mode",
          "access": "open",
          "positionals": [],
          "flags": [
            {
              "name": "mode",
              "type": "string",
              "summary": "worktree|clone",
              "required": true
            }
          ],
          "summary": "worktree or clone for the project's runs",
          "examples": []
        }
      ]
    },
    {
      "verb": "settle-unknown-usage",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/settle-unknown-usage",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "settle-unknown-usage",
      "socketTierPredicate": true,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.settleUnknownUsage(command);",
      "cli": [
        {
          "domain": "task",
          "action": "settle-usage",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "acknowledge",
              "type": "string",
              "summary": "charge-remaining-grant|charge-observed-floor|release-known-zero|release-unmetered: an agent may send charge-remaining-grant, or release-known-zero when ccloop proved the failed run spent nothing, or charge-observed-floor (charges only the floor ccloop observed, marked approximate; a finite remainder, or a live ceiling, with a known floor -- a worker-lost run that observed usage has 0 beyond it --, else refused observed-floor-unknown: then charge-remaining-grant), without a person token; release-unmetered needs a person token (orca auth login, then --as-person); a requirement or estimate call's charge above 250,000 tokens needs a person token; refused to a run Orca dispatched",
              "required": true
            }
          ],
          "summary": "settle a run's unknown usage (cannot be undone)",
          "examples": []
        }
      ]
    },
    {
      "verb": "start",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/start",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.start(command);",
      "cli": [
        {
          "domain": "group",
          "action": "start",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "start a confirmed group (one confirmed with --hold); at the running-group cap it is queued",
          "examples": []
        }
      ]
    },
    {
      "verb": "unarchive-group",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/unarchive",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.unarchiveGroup(command);",
      "cli": [
        {
          "domain": "group",
          "action": "unarchive",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "unarchive a group (one that would run on its own is paused: orca group resume lets it run)",
          "examples": []
        }
      ]
    },
    {
      "verb": "unclose-group",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/unclose",
          "target": "from-params"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.uncloseGroup(command);",
      "cli": [
        {
          "domain": "group",
          "action": "unclose",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [],
          "summary": "unclose a closed group: it is done and listed again",
          "examples": []
        }
      ]
    },
    {
      "verb": "usage-pause-decide",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/tasks/:taskId/usage-pause",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.usagePauseDecide(command);",
      "cli": [
        {
          "domain": "task",
          "action": "decide-usage",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "decision",
              "type": "string",
              "summary": "continue|stop",
              "required": true
            },
            {
              "name": "note",
              "type": "string",
              "summary": "a note the continued run's agent reads at its next plan/execute (at most 4096 bytes)"
            },
            {
              "name": "note-scope",
              "type": "string",
              "summary": "next-attempt (default) or remaining-attempts"
            }
          ],
          "summary": "decide on a task waiting at its pause line: --decision continue (to the next line; --note tells its agent something) or stop",
          "examples": [
            "orca task decide-usage g1 t1 --decision continue --note \"finish the parser, skip the docs\"",
            "orca task decide-usage g1 t1 --decision stop"
          ]
        }
      ]
    },
    {
      "verb": "verify-saved-result",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/tasks/:taskId/verify-saved-result",
          "target": "per-verb"
        }
      ],
      "access": "any",
      "socketTier": null,
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "await service.verifySavedResult(command);",
      "cli": [
        {
          "domain": "task",
          "action": "verify-saved-result",
          "access": "open",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            },
            {
              "name": "task",
              "summary": "a task id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "work",
              "type": "string",
              "summary": "add work for the verification run as JSON {tokens?,activeMs?,attempts?,sessions?}; a person may always, an agent within the top-up cap; refused to a run Orca dispatched"
            }
          ],
          "summary": "verify the current run's saved result instead of re-running (after run eligibility says eligible)",
          "examples": []
        }
      ]
    },
    {
      "verb": "waive-acceptance",
      "routes": [
        {
          "path": "/api/control/groups/:groupId/acceptance/waive",
          "target": "from-params"
        }
      ],
      "access": "human-only",
      "socketTier": "token",
      "socketTierPredicate": false,
      "socketTierFields": [],
      "humanOnlyFields": null,
      "dispatch": "service.waiveAcceptance(command);",
      "cli": [
        {
          "domain": "group",
          "action": "waive-acceptance",
          "access": "token",
          "positionals": [
            {
              "name": "group",
              "summary": "a group id or a unique prefix",
              "required": true
            }
          ],
          "flags": [
            {
              "name": "note",
              "type": "string",
              "summary": "why you accept the failed tip; recorded with the waiver and in the group's activity",
              "required": true
            }
          ],
          "summary": "accept a group whose acceptance failed on its tip anyway (a person's act)",
          "examples": [
            "orca group waive-acceptance g1 --note 'the red test is the known flaky one; tracked in #12' --as-person"
          ]
        }
      ]
    }
  ],
  "gaps": [
    "settle-approximate-usage: access entry with no route (escape-hatch only)",
    "shutdown: access entry with no route (escape-hatch only)",
    "system-debug-open: access entry with no route (escape-hatch only)"
  ]
};

/** The descriptor's verb names, as a literal union (the wire enum is derived from it). */
export type OperationVerbName = "abandon-run" | "accept-attempt" | "accept-no-change" | "accept-test-changes" | "add-group-dependency" | "add-live-note" | "allow-request" | "answer-preexisting-failure" | "apply-agent-update" | "approve-pending-decision" | "archive-group" | "clear-spend-cap" | "close-group" | "close-run" | "confirm" | "continue-task" | "correction-close" | "correction-debug-open" | "correction-record" | "correction-withdraw" | "estimate" | "flow-answer" | "flow-effect" | "flow-message" | "flow-plan" | "flow-plan-step" | "flow-pool" | "flow-rerun" | "flow-start" | "handoff-stop" | "import-plan" | "integrate-now" | "multi-dir-landing" | "pause-dispatch" | "plan-library-archive" | "plan-library-import" | "plan-library-save" | "proposal-edit" | "proposal-set-agent" | "ratify-flagged-decision" | "recheck-acceptance" | "recovery-retry" | "reject-pending-decision" | "remove-group-dependency" | "reopen-task" | "requirement-amend-criterion" | "requirement-answer" | "requirement-clarify-more" | "requirement-classify" | "requirement-consensus" | "requirement-draft-accept" | "requirement-draft-edit" | "requirement-draft-feedback" | "requirement-open" | "requirement-resplit" | "requirement-revise" | "requirement-set-agent" | "resolve-folder-change" | "resolve-integration-conflict" | "resume-check" | "resume-dispatch" | "resume-from-handoff" | "retry-integration" | "retry-task" | "review-accept" | "review-fix" | "review-rerun" | "revoke-allowance" | "run-check-now" | "schedule-enable" | "schedule-from-group" | "schedule-remove" | "schedule-resume" | "schedule-set" | "set-agent-preferences" | "set-check-locks" | "set-check-settings" | "set-criteria-review" | "set-flow-locks" | "set-flow-settings" | "set-group-integration" | "set-integration-scheme" | "set-limit" | "set-orchestration-settings" | "set-scheduled-check" | "set-spend-cap" | "set-task-labels" | "set-task-loop" | "set-usage-calendar" | "set-workspace-mode" | "settle-unknown-usage" | "start" | "unarchive-group" | "unclose-group" | "usage-pause-decide" | "verify-saved-result" | "waive-acceptance";
