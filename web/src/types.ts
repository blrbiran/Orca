/**
 * Web's own copies of the shapes the panel's UI touches.
 *
 * task 8 ruling K2: `web/` cannot import `src/` (a browser bundle cannot ship
 * the server's module graph), so these are hand-kept copies, not re-exports.
 * Parity with the real thing is enforced from the ROOT side, in
 * `tests/panel/webParity.test.ts` -- compile-time mutual-assignability
 * against `src/metrics/types.ts` / `src/panel/coverage.ts` /
 * `src/panel/listProjection.ts`. Every field here has to stay byte-for-byte
 * the same name as its server twin, or that file's `npm run typecheck`
 * assertion goes red.
 *
 * This file must stay free of JSX and DOM-only globals, so the ROOT tsconfig
 * (which has no `jsx` compiler option and no browser lib restriction it needs
 * to reach for) can import it too.
 */

/**
 * src/ledger/types.ts's DECISION_KINDS, one copy in src/shared (#644 R8-5); order not load-bearing here (KIND_RANK
 * orders them). The value lists below are re-exported the same way, under their WEB_ names. `DecisionKind` is derived.
 */
import { DECISION_KINDS as WEB_DECISION_KINDS } from "../../src/shared/valueLists.js";
export { WEB_DECISION_KINDS };

export type DecisionKind = (typeof WEB_DECISION_KINDS)[number];

export type DecisionScope = "file" | "task" | "repo" | "cross-repo";

/** Mirrors src/ledger/types.ts's DecisionImportance (reported-decisions spec 2026-10-20 §6). */
export type DecisionImportance = "major" | "minor";

export type CorrectionKind = "wrong" | "not_my_taste" | "stale";

/**
 * Mirrors src/corrections/schema.ts's CORRECTION_KINDS -- same SET, order not
 * load-bearing here. The correction form's `kind` select offers exactly these.
 */
import { CORRECTION_KINDS as WEB_CORRECTION_KINDS } from "../../src/shared/valueLists.js";
export { WEB_CORRECTION_KINDS };
WEB_CORRECTION_KINDS satisfies readonly CorrectionKind[];

export interface MalformedLine {
  file: string;
  line: number;
  bytes: number;
  reason: string;
  torn: boolean;
}

export interface DecisionObservation {
  projectKey: string;
  id: string;
  at: string;
  kind: DecisionKind;
  scope: DecisionScope;
  verdict: "ok" | "downgraded";
  /**
   * Reported-decisions spec 2026-10-20 §6: the server always sends it (absent on the line reads as major there); optional
   * here so literal fixtures need no edit, and an absent value reads as major (web/src/MinorToggle.tsx).
   */
  importance?: DecisionImportance;
}

export interface UnresolvedDecision {
  correctionId: string;
  projectKey: string;
  decisionId: string;
}

export interface RepoSummary {
  projectKey: string;
  decisions: number;
}

/** Mirrors src/metrics/types.ts's MetricsNoteCode (panel i18n spec §3.4). */
export type MetricsNoteCode = "no-review-coverage" | "unresolved-decisions" | "stale-bias";

export interface CorrectionRateSlice {
  kind: DecisionKind;
  tier: "high" | "low";
  numerator_corrections_excluding_stale: number;
  denominator_decisions: number;
  rate_excluding_stale: number | null;
}

export interface CorrectionRateBucket {
  bucket: string;
  numerator_corrections_excluding_stale: number;
  denominator_decisions: number;
  rate_excluding_stale: number | null;
  counted_through: string;
}

export interface CorrectionRate {
  numerator_corrections_excluding_stale: number;
  denominator_decisions: number;
  rate_excluding_stale: number | null;
  corrections_total_including_stale: number;
  by_decision_kind: CorrectionRateSlice[];
  buckets: CorrectionRateBucket[];
  caveats: string[];
  // Panel i18n spec §3.4: optional here so literal fixtures need no edit; the server always sends it.
  caveatCodes?: MetricsNoteCode[];
}

export interface RepairRateBucket {
  bucket: string;
  numerator_overturned: number;
  denominator_corrections_including_stale: number;
  rate: number | null;
  counted_through: string;
}

export interface RepairRate {
  numerator_overturned: number;
  denominator_corrections_including_stale: number;
  rate: number | null;
  stale_only: {
    numerator_overturned: number;
    denominator_corrections: number;
    rate: number | null;
    known_bias: string;
    // Panel i18n spec §3.4: optional here so literal fixtures need no edit; the server always sends it.
    knownBiasCode?: MetricsNoteCode;
  };
  buckets: RepairRateBucket[];
  caveats: string[];
  // Panel i18n spec §3.4: optional here so literal fixtures need no edit; the server always sends it.
  caveatCodes?: MetricsNoteCode[];
}

export interface BacklogSlice {
  kind: CorrectionKind;
  open: number;
  oldest_age_ms: number | null;
}

export interface Backlog {
  open_corrections: number;
  oldest_age_ms: number | null;
  oldest_correction_id: string | null;
  by_correction_kind: BacklogSlice[];
}

export interface CorrectionKindCount {
  kind: CorrectionKind;
  corrections: number;
}

export interface ReviewCoverage {
  available: false;
  reason: string;
  // Panel i18n spec §3.4: optional here so literal fixtures need no edit; the server always sends it.
  reasonCode?: MetricsNoteCode;
}

export interface MetricsReport {
  as_of: string;
  as_of_mode: "explicit" | "wall_clock";
  repos: RepoSummary[];
  correction_rate: CorrectionRate;
  repair_rate: RepairRate;
  backlog: Backlog;
  breakdown_by_correction_kind_including_stale: CorrectionKindCount[];
  review_coverage: ReviewCoverage;
  excluded_as_future: number;
  withdrawn_corrections: number;
  /** Optional: reports served before debug-task design §12.3 lack it. */
  corrections_on_unrecorded_decisions?: number;
  /** Optional: reports served before flow engine spec §13.4 (W-COR) lack it. */
  corrections_on_coarse_targets?: number;
  unresolved_decisions: UnresolvedDecision[];
  unkeyable_repos: Array<{ path: string; reason: string }>;
  malformed_lines: MalformedLine[];
}

/** Mirrors src/metrics/types.ts's METRICS_FIELDS -- same SET, order not load-bearing here. */
import { METRICS_FIELDS as WEB_REPORT_FIELDS } from "../../src/shared/valueLists.js";
export { WEB_REPORT_FIELDS };
WEB_REPORT_FIELDS satisfies readonly (keyof MetricsReport)[];

/** Mirrors src/panel/coverage.ts's PanelCoverage. */
export interface PanelCoverage {
  reviewed_high_tier: number;
  high_tier_total: number;
  /** null, never 0, when the denominator is 0. */
  rate: number | null;
  caveat: string;
  // Panel i18n spec §3.4: optional here so literal fixtures need no edit; the server always sends it.
  caveatCode?: "reviewed-is-deliberate";
}

/** Mirrors src/panel/listProjection.ts's DecisionListRow (question: panel UI redesign spec §4, ruling U1). */
export type DecisionListRow = Pick<DecisionObservation, "projectKey" | "id" | "at" | "kind" | "scope" | "verdict" | "importance"> & { question: string | null };

/** GET /api/decisions rows (integration-and-panel-fixes spec §9.2(1)): the list row plus the two flags the status filter reads. */
export type DecisionStatusRow = DecisionListRow & { reviewed: boolean; highTier: boolean };

/** Mirrors src/panel/listProjection.ts's LIST_FIELDS -- same SET, order not load-bearing here. */
import { LIST_FIELDS as WEB_LIST_FIELDS } from "../../src/shared/valueLists.js";
export { WEB_LIST_FIELDS };
WEB_LIST_FIELDS satisfies readonly (keyof DecisionListRow)[];

/** D-launch spec §6.2. Mirrors src/panel/chains.ts's ChainView; parity: tests/panel/chainsApi.test.ts C10. */
export type ChainStopCategory = "done" | "blocked" | "limit" | "anomaly";
export interface ChainStopView {
  reason: string;
  category: ChainStopCategory;
  at: string;
  awaitingHuman: string[];
  detail: string | null;
}
export interface ChainView {
  chainId: string;
  goal: string;
  by: string;
  via: "cli" | "panel";
  startedAt: string;
  state: "running" | "stopped";
  holderGone: boolean;
  sessionsDone: number;
  costUsd: number | null;
  stop: ChainStopView | null;
}
export interface ChainRepoView {
  repoKey: string;
  defaultSessionTimeoutMin: number | null;
  chain: ChainView | null;
  problem: string | null;
}
import { CHAIN_VIEW_FIELDS as WEB_CHAIN_VIEW_FIELDS } from "../../src/shared/valueLists.js";
export { WEB_CHAIN_VIEW_FIELDS };
WEB_CHAIN_VIEW_FIELDS satisfies readonly (keyof ChainView)[];
