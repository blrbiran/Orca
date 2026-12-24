/**
 * #644 R8-5 (spec 2026-12-09-spine-remainder-design.md, R8-5): the value lists the server and the browser bundle
 * both read. Each list lived in its server module, with a hand copy in web/src kept equal by a runtime parity test;
 * now there is one copy. The server module re-exports its list (callers unchanged) and keeps its type-level
 * `satisfies` check; web/src re-exports it under its old WEB_ name. Plain values only: no imports.
 */

// src/control/activity.ts
export const ACTIVITY_KINDS = [
  "usage-settled", "command", "run-claimed", "run-started", "phase", "run-blocked", "run-resumed", "run-settled", "task-retried", "saved-result-top-up", "integration", "stop", "stop-cleared", "archived", "unarchived", "correction-closed", "debug-open-failed", "ladder-skipped", "group-done", "quota-probe",
  // Delivery tail spec 2026-11-17 (#333/#336): a backoff said, a person's integrate-now, the acceptance on the delivered commit.
  "integration-backoff", "integration-requested", "delivered-acceptance",
  "attempt-accepted", "attempt-accept-refused", "task-commands-corrected",
  "post-merge-check", "group-acceptance",
  "no-change-completed", "no-change-revoked", "no-change-judged", "requirement-review",
  "landing-watch",
  "allowance",
  "handoff-invalid", "live-note-delivered", "live-note-undelivered",
  "worker-lost",
  "group-cap-reached", "usage-paused", "usage-pause-decided", "usage-over-expectation",
  "run-abandon-requested",
  "off-plan-write",
  "preexisting-failure",
  "closed", "unclosed",
] as const;

// src/control/labels.ts
export const SYSTEM_LABELS = ["feature", "bug", "refactor", "test", "doc", "design", "investigate", "perf", "security", "chore"] as const;

// src/control/labels.ts
export const CUSTOM_LABEL_PREFIX = "custom:";

// src/control/workItemCategory.ts
export const WORK_ITEM_CATEGORIES = ["idle", "running", "waiting", "blocked", "done"] as const;

// src/flow/settingsSchema.ts
export const FLOW_EFFECT_CLASSES = ["local", "cost", "external", "irreversible"] as const;

// src/flow/settingsSchema.ts
export const FLOW_LOCKABLE_PATHS = ["effects.local", "effects.cost", "effects.external", "effects.irreversible", "allowedSkillSources", "budgets.tokensPerRun"] as const;

// src/ledger/types.ts
export const DECISION_KINDS = [
  "dependency",
  "interface",
  "scheduling",
  "abandon",
  "criteria",
  "boundary",
  // Reconciling a merge conflict is an agent choosing between two agents'
  // code, not a scheduling choice. Folding it into "scheduling" would leave
  // the panel unable to tell an ordering decision from a code-content one,
  // and the second is an order of magnitude riskier.
  "reconcile",
  // Reported-decisions spec 2026-10-20 §6 (human ruling, same day): naming and local implementation trade-offs may be
  // reported too, graded minor; this is their home. Low tier (src/metrics/highTier.ts), so no metric moves.
  "implementation",
] as const;

// src/corrections/schema.ts
export const CORRECTION_KINDS = ["wrong", "not_my_taste", "stale"] as const;

// src/metrics/types.ts -- deliberately NOT in MetricsReport's declaration order (see the comment there).
export const METRICS_FIELDS = [
  "as_of",
  "as_of_mode",
  "correction_rate",
  "repair_rate",
  "backlog",
  "repos",
  "breakdown_by_correction_kind_including_stale",
  "review_coverage",
  "excluded_as_future",
  "withdrawn_corrections",
  "corrections_on_unrecorded_decisions",
  "corrections_on_coarse_targets",
  "unresolved_decisions",
  "unkeyable_repos",
  "malformed_lines",
] as const;

// src/panel/listProjection.ts
export const LIST_FIELDS = [
  "projectKey",
  "id",
  "at",
  "kind",
  "scope",
  "verdict",
  // Reported-decisions spec 2026-10-20 §6: the panel shows major decisions by default and minor ones on request.
  "importance",
] as const;

// src/panel/chains.ts
export const CHAIN_VIEW_FIELDS = ["chainId", "goal", "by", "via", "startedAt", "state", "holderGone", "sessionsDone", "costUsd", "stop"] as const;
