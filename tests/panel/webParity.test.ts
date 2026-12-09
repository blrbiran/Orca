import { describe, expect, it } from "vitest";
import type { PanelCoverage as ServerPanelCoverage } from "../../src/panel/coverage.js";
import type { DecisionListRow as ServerDecisionListRow } from "../../src/panel/listProjection.js";
import type { MetricsReport as ServerMetricsReport } from "../../src/metrics/types.js";
import type { CorrectionKind as ServerCorrectionKind } from "../../src/corrections/schema.js";
import type {
  CorrectionKind as WebCorrectionKind,
  DecisionListRow as WebDecisionListRow,
  MetricsReport as WebMetricsReport,
  PanelCoverage as WebPanelCoverage,
} from "../../web/src/types.js";
import { ACTIVITY_KINDS } from "../../src/control/activity.js";
import { activityKindSchema } from "../../src/control/webProtocol.js";
import type { FlowListV1 as ServerFlowListV1 } from "../../src/flow/views.js";
import type { FlowTemplatesRead as ServerFlowTemplatesRead, FolderImagesRead as ServerFolderImagesRead } from "../../src/flow/startForm.js";
import type { FlowFolderImagesV1 as WebFlowFolderImagesV1, FlowTemplatesV1 as WebFlowTemplatesV1 } from "../../web/src/controlTypes.js";
import type { FlowListV1 as WebFlowListV1 } from "../../web/src/controlTypes.js";
import type { SetTaskLoopPayload as ServerSetTaskLoopPayload } from "../../src/control/webProtocol.js";
import type { SetTaskLoopPayloadV1 as WebSetTaskLoopPayloadV1 } from "../../web/src/controlTypes.js";

/**
 * task 8 ruling K2. `web/` cannot import `src/` (a browser bundle cannot ship
 * the server's module graph), so it keeps its own copies of the three shapes
 * the panel's UI touches. Parity is enforced from the ROOT side: the bare
 * functions below are the COMPILE-TIME half -- `npm run typecheck` type
 * -checks this file, so a diverging field on either side fails the build, not
 * a test run. Neither function is ever called: the criterion is that they
 * compile at all. (The RUNTIME half, field-set equality of the value lists,
 * left in #644 R8-5: those lists are now one copy in src/shared.)
 */
// #644 R8-5: the value lists (WEB_REPORT_FIELDS, WEB_LIST_FIELDS, WEB_CORRECTION_KINDS, WEB_DECISION_KINDS,
// WEB_SYSTEM_LABELS + CUSTOM_LABEL_PREFIX, WEB_WORK_ITEM_CATEGORIES, WEB_ACTIVITY_KINDS, WEB_FLOW_EFFECT_CLASSES,
// WEB_FLOW_LOCKABLE_PATHS) are src/shared/valueLists.ts's, re-exported by the server module and by web/src under the old
// names; the runtime equalities that held the hand copies to the server's lists compared one array with itself and
// left. Ledger 644-r8-5-value-lists. What stays is the server-internal half: the list and the wire enum.
describe("the activity kinds the Web reads are the wire enum's", () => {
  // Tester follow-up E §2: the Web's activity reader refuses a whole response on a kind it does not know, so a kind the
  // wire enum carries and the list lacks (saved-result-top-up was) turns every run that carries it into
  // activity-response-invalid.
  it("ACTIVITY_KINDS is the same SET as activityKindSchema", () => {
    expect([...ACTIVITY_KINDS].sort()).toEqual([...activityKindSchema.options].sort());
  });
});

// --- compile-time mutual-assignability checks (never called at runtime) ---
// #644 round eight R8-1: the bridges for the 42 types web/src/controlTypes.ts now re-exports from the server left here --
// both sides became one symbol, so they could no longer fail. tests/panel/controlTypesFrozen.typecheck.ts holds those
// types to the frozen pre-move copy, and the Web typecheck reads the server's own declaration. Ledger 644-r8-1-identity-bridges.
// #644 R8-4: likewise the nine widened views (summary, control summary, overview, group, requirement, group decisions)
// and the command payloads R8-3 moved; their `??` normalisations went with them, since the web/tests fixtures now carry
// the server's absent-meaning defaults (web/tests/fixtures/board.ts). Ledger 644-r8-4-identity-bridges.
// #644 R8-5 (h): that frozen copy and its oracle are deleted -- every moved type is the server's one symbol and the
// Web typecheck reads it at its readers. Ledger 644-r8-5-frozen-oracle.

// #644 R8-5: the flow settings bridges (flowSettingsServerToWeb / WebToServer) and the decision-kind bridges left: both
// sides are one symbol since R8-3 (flow settings) and R8-5 (DECISION_KINDS in src/shared). Ledger 644-r8-5-value-lists.
// Flow engine spec §14.1 (plan Task 16): the run list, both ways.
function flowListServerToWeb(x: ServerFlowListV1): WebFlowListV1 { return x; }
function flowListWebToServer(x: WebFlowListV1): ServerFlowListV1 { return x; }
// Gaps spec §8.4 (plan Task 10-B): the start dialog's template and folder-image reads, both ways.
function flowTemplatesServerToWeb(x: ServerFlowTemplatesRead): WebFlowTemplatesV1 { return x; }
function flowTemplatesWebToServer(x: WebFlowTemplatesV1): ServerFlowTemplatesRead { return x; }
function folderImagesServerToWeb(x: ServerFolderImagesRead): WebFlowFolderImagesV1 { return x; }
function folderImagesWebToServer(x: WebFlowFolderImagesV1): ServerFolderImagesRead { return x; }
export const __flowParityChecks__ = [flowListServerToWeb, flowListWebToServer,
  flowTemplatesServerToWeb, flowTemplatesWebToServer, folderImagesServerToWeb, folderImagesWebToServer];

function reportServerToWeb(x: ServerMetricsReport): WebMetricsReport {
  return x;
}
// Rewritten under human ruling H18 (2026-10-01) for panel i18n: the metrics note codes are optional on the Web side so
// literal fixtures need no edit (spec §3.4); an absent code is normalised here, so the rest is still checked both ways.
function reportWebToServer(x: WebMetricsReport): ServerMetricsReport {
  return {
    ...x,
    corrections_on_unrecorded_decisions: x.corrections_on_unrecorded_decisions ?? 0,
    // W-COR (flow engine spec §13.4): optional on the Web side as the line above, normalised the same way.
    corrections_on_coarse_targets: x.corrections_on_coarse_targets ?? 0,
    correction_rate: { ...x.correction_rate, caveatCodes: x.correction_rate.caveatCodes ?? [] },
    repair_rate: {
      ...x.repair_rate,
      caveatCodes: x.repair_rate.caveatCodes ?? [],
      stale_only: { ...x.repair_rate.stale_only, knownBiasCode: x.repair_rate.stale_only.knownBiasCode ?? "stale-bias" },
    },
    review_coverage: { ...x.review_coverage, reasonCode: x.review_coverage.reasonCode ?? "no-review-coverage" },
  };
}
function coverageServerToWeb(x: ServerPanelCoverage): WebPanelCoverage {
  return x;
}
// Rewritten under human ruling H18 (2026-10-01) for panel i18n.
function coverageWebToServer(x: WebPanelCoverage): ServerPanelCoverage {
  return { ...x, caveatCode: x.caveatCode ?? "reviewed-is-deliberate" };
}
function listRowServerToWeb(x: ServerDecisionListRow): WebDecisionListRow {
  return x;
}
// Reported-decisions spec 2026-10-20 §6 (session grant 3831d12f): `importance` is optional on the Web side so literal
// fixtures need no edit; an absent grade reads as major, so it is normalised here and the rest is still checked both ways.
function listRowWebToServer(x: WebDecisionListRow): ServerDecisionListRow {
  return { ...x, importance: x.importance ?? "major" };
}
function correctionKindServerToWeb(x: ServerCorrectionKind): WebCorrectionKind {
  return x;
}
function correctionKindWebToServer(x: WebCorrectionKind): ServerCorrectionKind {
  return x;
}
// Loop plans spec §5.2: the set-task-loop command's payload.
function setTaskLoopServerToWeb(x: ServerSetTaskLoopPayload): WebSetTaskLoopPayloadV1 { return x; }
function setTaskLoopWebToServer(x: WebSetTaskLoopPayloadV1): ServerSetTaskLoopPayload { return x; }
// Referenced so nothing above is dead code the compiler is free to ignore;
// never invoked for its behavior, only so the assignments above are real
// return statements the type checker has to verify.
export const __webParityAssignabilityChecks__ = [
  reportServerToWeb,
  reportWebToServer,
  coverageServerToWeb,
  coverageWebToServer,
  listRowServerToWeb,
  listRowWebToServer,
  correctionKindServerToWeb,
  correctionKindWebToServer,
  setTaskLoopServerToWeb,
  setTaskLoopWebToServer,
] as const;
