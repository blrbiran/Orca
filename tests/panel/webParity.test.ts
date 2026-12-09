import { describe, expect, it } from "vitest";
import type { PanelCoverage as ServerPanelCoverage } from "../../src/panel/coverage.js";
import type { DecisionListRow as ServerDecisionListRow } from "../../src/panel/listProjection.js";
import { LIST_FIELDS } from "../../src/panel/listProjection.js";
import type { MetricsReport as ServerMetricsReport } from "../../src/metrics/types.js";
import { METRICS_FIELDS } from "../../src/metrics/types.js";
import type { CorrectionKind as ServerCorrectionKind } from "../../src/corrections/schema.js";
import type {
  CorrectionKind as WebCorrectionKind,
  DecisionListRow as WebDecisionListRow,
  MetricsReport as WebMetricsReport,
  PanelCoverage as WebPanelCoverage,
} from "../../web/src/types.js";
import { WEB_CORRECTION_KINDS, WEB_DECISION_KINDS, WEB_LIST_FIELDS, WEB_REPORT_FIELDS } from "../../web/src/types.js";
import type { DecisionKind as WebDecisionKind } from "../../web/src/types.js";
import { DECISION_KINDS, type DecisionKind as ServerDecisionKind } from "../../src/ledger/types.js";
import { CORRECTION_KINDS } from "../../src/corrections/schema.js";
import { CUSTOM_LABEL_PREFIX, SYSTEM_LABELS } from "../../src/control/labels.js";
import { CUSTOM_LABEL_PREFIX as WEB_CUSTOM_LABEL_PREFIX, WEB_ACTIVITY_KINDS, WEB_SYSTEM_LABELS, WEB_WORK_ITEM_CATEGORIES } from "../../web/src/controlTypes.js";
import { ACTIVITY_KINDS } from "../../src/control/activity.js";
import { activityKindSchema } from "../../src/control/webProtocol.js";
import { WORK_ITEM_CATEGORIES } from "../../src/control/workItemCategory.js";
import type { FlowSettingsRead as ServerFlowSettingsRead } from "../../src/flow/settings.js";
import { FLOW_EFFECT_CLASSES, FLOW_LOCKABLE_PATHS } from "../../src/flow/settingsSchema.js";
import type { FlowListV1 as ServerFlowListV1 } from "../../src/flow/views.js";
import type { FlowTemplatesRead as ServerFlowTemplatesRead, FolderImagesRead as ServerFolderImagesRead } from "../../src/flow/startForm.js";
import type { FlowFolderImagesV1 as WebFlowFolderImagesV1, FlowTemplatesV1 as WebFlowTemplatesV1 } from "../../web/src/controlTypes.js";
import type { FlowListV1 as WebFlowListV1, FlowSettingsReadV1 as WebFlowSettingsReadV1 } from "../../web/src/controlTypes.js";
import { WEB_FLOW_EFFECT_CLASSES, WEB_FLOW_LOCKABLE_PATHS } from "../../web/src/controlTypes.js";
import type { SetTaskLoopPayload as ServerSetTaskLoopPayload } from "../../src/control/webProtocol.js";
import type { SetTaskLoopPayloadV1 as WebSetTaskLoopPayloadV1 } from "../../web/src/controlTypes.js";

/**
 * task 8 ruling K2. `web/` cannot import `src/` (a browser bundle cannot ship
 * the server's module graph), so it keeps its own copies of the three shapes
 * the panel's UI touches. Parity is enforced from the ROOT side, twice: this
 * file's `it`s below are the RUNTIME half (field-set equality); the bare
 * functions after them are the COMPILE-TIME half -- `npm run typecheck` type
 * -checks this file, so a diverging field on either side fails the build, not
 * a test run. Neither function is ever called: the criterion is that they
 * compile at all.
 *
 * METRICS_FIELDS' own comment says its order is deliberately NOT declaration
 * order, so both sides are sorted before compare -- an order-sensitive
 * equality would be pinning an accident, not the field set.
 */
describe("web/src/types.ts stays in lockstep with the server shapes (task 8 ruling K2)", () => {
  it("WEB_REPORT_FIELDS is the same SET as METRICS_FIELDS", () => {
    expect([...WEB_REPORT_FIELDS].sort()).toEqual([...METRICS_FIELDS].sort());
  });

  it("WEB_LIST_FIELDS is the same SET as LIST_FIELDS", () => {
    expect([...WEB_LIST_FIELDS].sort()).toEqual([...LIST_FIELDS].sort());
  });

  // Final review I-3 / ruling R66: the correction form's `kind` select offers
  // exactly the kinds correctionSchema accepts -- a missing one is a kind the
  // person cannot record, an extra one is a select option the seam refuses.
  it("WEB_CORRECTION_KINDS is the same SET as CORRECTION_KINDS", () => {
    expect([...WEB_CORRECTION_KINDS].sort()).toEqual([...CORRECTION_KINDS].sort());
  });

  // Reported-decisions spec 2026-10-20 §6: the web's kind list was a hand-written union that a new server kind could
  // silently outgrow (the kind filter, KIND_RANK and the enum copy all key on it); the runtime half is this SET equality.
  it("WEB_DECISION_KINDS is the same SET as DECISION_KINDS", () => {
    expect([...WEB_DECISION_KINDS].sort()).toEqual([...DECISION_KINDS].sort());
  });

  // Labels and progress spec §2.1 (plan finding F1): the editor's system-label select offers exactly the vocabulary the
  // server's input doors accept -- a missing word cannot be chosen, an extra one would be refused as labels-invalid.
  it("WEB_SYSTEM_LABELS is the same list as SYSTEM_LABELS, and the custom prefix is the same", () => {
    expect([...WEB_SYSTEM_LABELS]).toEqual([...SYSTEM_LABELS]);
    expect(WEB_CUSTOM_LABEL_PREFIX).toBe(CUSTOM_LABEL_PREFIX);
  });

  // Issue-fixes spec §6.1: the web's category list is the server's table, in order (the graph legend draws it).
  it("WEB_WORK_ITEM_CATEGORIES is the same list as WORK_ITEM_CATEGORIES", () => {
    expect([...WEB_WORK_ITEM_CATEGORIES]).toEqual([...WORK_ITEM_CATEGORIES]);
  });

  // Tester follow-up E §2: the Web's activity reader refuses a whole response on a kind it does not know, so a server kind
  // missing here (saved-result-top-up was) turns every run that carries it into activity-response-invalid.
  it("WEB_ACTIVITY_KINDS is the same SET as the server's ACTIVITY_KINDS and its wire enum", () => {
    expect([...WEB_ACTIVITY_KINDS].sort()).toEqual([...ACTIVITY_KINDS].sort());
    expect([...WEB_ACTIVITY_KINDS].sort()).toEqual([...activityKindSchema.options].sort());
  });

  // Flow engine spec §11.2 (plan Task 16): the flow settings form offers exactly the server's classes and lockable paths.
  it("WEB_FLOW_EFFECT_CLASSES and WEB_FLOW_LOCKABLE_PATHS are the server's lists, in order", () => {
    expect([...WEB_FLOW_EFFECT_CLASSES]).toEqual([...FLOW_EFFECT_CLASSES]);
    expect([...WEB_FLOW_LOCKABLE_PATHS]).toEqual([...FLOW_LOCKABLE_PATHS]);
  });
});

// --- compile-time mutual-assignability checks (never called at runtime) ---
// #644 round eight R8-1: the bridges for the 42 types web/src/controlTypes.ts now re-exports from the server left here --
// both sides became one symbol, so they could no longer fail. tests/panel/controlTypesFrozen.typecheck.ts holds those
// types to the frozen pre-move copy, and the Web typecheck reads the server's own declaration. Ledger 644-r8-1-identity-bridges.
// #644 R8-4: likewise the nine widened views (summary, control summary, overview, group, requirement, group decisions)
// and the command payloads R8-3 moved; their `??` normalisations went with them, since the web/tests fixtures now carry
// the server's absent-meaning defaults (web/tests/fixtures/board.ts). Ledger 644-r8-4-identity-bridges.

// Flow engine spec §11.2, §14.1 (plan Task 16): the flow settings read and the run list, both ways.
function flowSettingsServerToWeb(x: ServerFlowSettingsRead): WebFlowSettingsReadV1 { return x; }
function flowSettingsWebToServer(x: WebFlowSettingsReadV1): ServerFlowSettingsRead { return x; }
function flowListServerToWeb(x: ServerFlowListV1): WebFlowListV1 { return x; }
function flowListWebToServer(x: WebFlowListV1): ServerFlowListV1 { return x; }
// Gaps spec §8.4 (plan Task 10-B): the start dialog's template and folder-image reads, both ways.
function flowTemplatesServerToWeb(x: ServerFlowTemplatesRead): WebFlowTemplatesV1 { return x; }
function flowTemplatesWebToServer(x: WebFlowTemplatesV1): ServerFlowTemplatesRead { return x; }
function folderImagesServerToWeb(x: ServerFolderImagesRead): WebFlowFolderImagesV1 { return x; }
function folderImagesWebToServer(x: WebFlowFolderImagesV1): ServerFolderImagesRead { return x; }
export const __flowParityChecks__ = [flowSettingsServerToWeb, flowSettingsWebToServer, flowListServerToWeb, flowListWebToServer,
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
function decisionKindServerToWeb(x: ServerDecisionKind): WebDecisionKind { return x; }
function decisionKindWebToServer(x: WebDecisionKind): ServerDecisionKind { return x; }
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
  decisionKindServerToWeb,
  decisionKindWebToServer,
  setTaskLoopServerToWeb,
  setTaskLoopWebToServer,
] as const;
