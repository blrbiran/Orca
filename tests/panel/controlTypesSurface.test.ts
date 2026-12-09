import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * #644 round eight R8-5 (spine-remainder spec §3, R8-5 end-state criterion): web/src/controlTypes.ts re-exports the
 * server's wire types; what it still declares itself is the residue, and each such name is listed here with why it is
 * not the server's. A new hand-written declaration without an entry is red; and the list may only shrink -- its length
 * is held to WEB_ONLY_CEILING, which a removal lowers and nothing raises without a reason in the commit.
 */
const HEAVY = (home: string): string => `the server's home ${home} would pull too many src files into the Web program (spec §11)`;
const INLINE = "the route builds the answer inline: no named server type or schema to re-export";
const WEB_ONLY_TYPES: Readonly<Record<string, string>> = {
  CorrectionListItemV1: HEAVY("control/correctionState.ts (+206)"),
  CorrectionListV1: INLINE,
  TerminalCountV1: HEAVY("control/terminalCounts.ts (+43)"),
  OpenGroupsV1: INLINE,
  GroupHistoryV1: INLINE,
  ConfirmKnownRedV1: HEAVY("knownRedAtBase.ts (+83), a plain object with no schema"),
  ActivityKindV1: "derived from the shared ACTIVITY_KINDS (src/shared/valueLists.ts)",
  RequirementDraftEditPayloadV1: "narrower than the server schema: the Web never sends narrow-target-path or drop-target-path",
  CheckSourcedV1: "a generic the Web instantiates over its read; the server spells it inline",
  ReviewFindingV1: HEAVY("modelReview/findings.ts (+51); the route sends the stored body unparsed"),
  ReviewRecordV1: HEAVY("modelReview/findings.ts (+51); the route sends the stored body unparsed"),
  ModelListState: "the Web's own UI state, not a wire type",
  WorkItemCategoryV1: "derived from the shared WORK_ITEM_CATEGORIES (src/shared/valueLists.ts)",
  SetTaskLoopPayloadV1: "the schema's skills is a z.unknown().transform, so z.input is not z.infer",
  WEB_LOOP_PLANS: "computed on the server from loopPlans.ts's registry (zod); pinned by taskLoopApi.test.ts",
  SavedResultEligibilityV1: "the schema's .refine()s do not narrow recoveryOf, so the server's z.infer is wider",
  FlowListV1: HEAVY("flow/views.ts (+203)"),
  FlowRunScheduledV1: HEAVY("flow/views.ts (+203)"),
  FlowParamTypeV1: HEAVY("flow/startForm.ts (+182)"),
  FlowTemplateParamV1: HEAVY("flow/startForm.ts (+182)"),
  FlowTemplatesV1: HEAVY("flow/startForm.ts (+182)"),
  FlowFolderImagesV1: HEAVY("flow/startForm.ts (+182)"),
  FlowAskV1: HEAVY("flow/views.ts (+203)"),
  FlowExecutionViewV1: HEAVY("flow/views.ts (+203)"),
  FlowSpendChargeV1: HEAVY("flow/spend.ts (+197)"),
  FlowSpendV1: HEAVY("flow/spend.ts (+197)"),
  FlowMarkV1: HEAVY("flow/views.ts (+203)"),
  FlowPendingAnswerV1: HEAVY("flow/views.ts (+203)"),
  FlowPendingItemV1: HEAVY("flow/views.ts (+203)"),
  FlowAcceptedItemV1: HEAVY("flow/views.ts (+203)"),
  FlowAnchorV1: HEAVY("flow/views.ts (+203)"),
  FlowHitV1: HEAVY("flow/views.ts (+203)"),
  FlowIntakeV1: HEAVY("flow/views.ts (+203)"),
  FlowPlanV1: HEAVY("flow/views.ts (+203)"),
  FlowEffectV1: HEAVY("flow/views.ts (+203)"),
  FlowRunViewV1: HEAVY("flow/views.ts (+203), rerun.ts (+181)"),
  FlowMessageV1: HEAVY("flow/views.ts (+203)"),
  FlowJournalV1: HEAVY("flow/views.ts (+203)"),
  TranscriptCallV1: HEAVY("agentTranscript/listing.ts (+48)"),
  RunTranscriptsV1: INLINE,
  TranscriptWindowV1: INLINE,
  TranscriptPageV1: `${INLINE}; it also carries runId/attempt/phase/seq, which this copy lacks`,
  ScheduleStartV1: HEAVY("schedules/model.ts (+185)"),
  ScheduleFireOutcomeV1: HEAVY("schedules/model.ts (+185)"),
  ScheduleFireViewV1: `${HEAVY("schedules/model.ts (+185)")}; views built inline`,
  ScheduleViewV1: `${HEAVY("schedules/model.ts (+185)")}; views built inline`,
  SchedulesViewV1: INLINE,
  ScheduleDetailV1: INLINE,
  ScheduleFiresViewV1: INLINE,
};
/** Lower it with every removal; raise it only with a reason in the commit (spec R8-5, review finding 17). */
const WEB_ONLY_CEILING = 49;

/** Every name controlTypes.ts declares itself (type, interface, enum, class, function, variable) -- not its re-exports. */
function declaredNames(): string[] {
  const path = new URL("../../web/src/controlTypes.ts", import.meta.url);
  const source = ts.createSourceFile("controlTypes.ts", readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  for (const statement of source.statements) {
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isEnumDeclaration(statement)
      || ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) {
      if (statement.name !== undefined) names.push(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) names.push(declaration.name.getText(source));
    } else if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement) && !ts.isExpressionStatement(statement)) {
      names.push(`<unexpected ${ts.SyntaxKind[statement.kind]}>`);
    }
  }
  return names;
}

describe("web/src/controlTypes.ts declares only the listed residue", () => {
  it("every declaration it makes itself is in WEB_ONLY_TYPES, with a reason", () => {
    const unlisted = declaredNames().filter((name) => (WEB_ONLY_TYPES[name] ?? "").trim() === "");
    expect(unlisted).toEqual([]);
  });

  it("WEB_ONLY_TYPES names nothing the file no longer declares", () => {
    const declared = new Set(declaredNames());
    expect(Object.keys(WEB_ONLY_TYPES).filter((name) => !declared.has(name))).toEqual([]);
  });

  it("WEB_ONLY_TYPES stays within its checked-in ceiling", () => {
    expect(Object.keys(WEB_ONLY_TYPES).length).toBeLessThanOrEqual(WEB_ONLY_CEILING);
  });
});
