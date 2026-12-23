/**
 * Issue #119 (tester round, triage A): the `outbox` table is two things. For a QUEUE kind, `delivered` is the pending
 * bit: a consumer reads `delivered=0` rows and sets 1 once done. For a RECORD kind the row is a durable record read by
 * id, and `delivered` means nothing -- older code writes such rows with 0, newer code with 1, and no reader looks at
 * it. Diagnosing by SQL: `delivered=0` means "pending" only for the QUEUE kinds. Health counts and record pruning use
 * the shared predicates below; pruning also keeps unknown kinds conservative by checking the rows they name. A leaf
 * module (no imports), so any module may read it; tests/control/outboxKinds.test.ts keeps both lists complete.
 */
/**
 * Kinds whose `delivered=0` rows a consumer drains (projection.ts, cleanup.ts, recovery.ts, stopIntent.ts, service.ts, schedulerBridge.ts).
 *
 * Tester #170, spec 2026-12-09 (#644 round eight) §1.2: `handoff-request` rows come in two shapes. A stop's or a context
 * threshold's request (stopIntent.ts, contextControl.ts; body `$.requestId`) is set delivered by saveHandoffRequest when
 * the request settles -- the bit mirrors "settled", not "sent to ccloop" (sending is driverHandoff.ts, which reads the
 * request's state; nothing drains these rows). A run's own request (service.ts, id `handoff-request:<runId>`) is set
 * delivered when that run ends `settled` (another end leaves it at 0; controlViews.ts undeliveredHandoffRows reads such a
 * row with an ended run as finished).
 */
const QUEUE_KINDS = ["projection", "task-handoff", "group-handoff", "cleanup", "handoff-request", "landing"] as const;
/** Kinds that are records read by id; `delivered` carries no meaning for them. */
const RECORD_KINDS = [
  "acceptance", "archive", "estimate-claim", "estimate-contract", "handoff-attempt", "handoff-recovery", "integration-usage",
  "reconcile-usage", "recovery-error", "report", "start", "stop", "task-results", "work-claim",
  // Tester #509: written through `closeSingleCall` / `singleCallClaimRowOf`, so the literal scan cannot see them. All
  // four are read back by id only (the contract, the claim row, the settlement receipt and the estimate receipt), and
  // production writes them with `delivered=1`; they are records.
  "single-call-claim", "single-call-contract", "single-call-result", "estimate-result",
] as const;

export const OUTBOX_QUEUE_KINDS: readonly string[] = QUEUE_KINDS;
export const OUTBOX_RECORD_KINDS: readonly string[] = RECORD_KINDS;

const placeholders = (kinds: readonly string[]): string => `(${kinds.map(() => "?").join(",")})`;

/**
 * Shared SQL predicates for the two outbox classification readers: health counts pending queue rows and record pruning
 * keeps non-record rows. Bind `OUTBOX_QUEUE_KINDS` or `OUTBOX_RECORD_KINDS` to the matching placeholders; unknown kinds
 * stay conservative blockers in record pruning without ever counting as pending work.
 */
export const OUTBOX_PENDING_QUEUE_PREDICATE = `kind IN ${placeholders(OUTBOX_QUEUE_KINDS)} AND delivered=0`;
export const OUTBOX_PENDING_NON_RECORD_PREDICATE = `kind NOT IN ${placeholders(OUTBOX_RECORD_KINDS)} AND delivered=0`;

/**
 * Every kind a writer may put in `outbox.kind`. Tester #509: typing the shared writers with this union makes a new
 * kind a type error at its call site, which the literal-scan test cannot do for parameterized inserts.
 */
export type OutboxKind = (typeof QUEUE_KINDS)[number] | (typeof RECORD_KINDS)[number];
