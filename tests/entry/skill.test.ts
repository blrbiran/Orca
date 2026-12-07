import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ZodTypeAny } from "zod";
import { VERB_ACCESS } from "../../src/panel/humanOnly.js";
import { controlCommandRoutes } from "../../src/panel/commandRoutes.js";
import {
  confirmPayloadSchema, continueTaskPayloadSchema, usagePauseDecidePayloadSchema, emptyPayloadSchema, handoffStopPayloadSchema, importPlanPayloadSchema, proposalEditPayloadSchema,
  proposalSetAgentPayloadSchema, recoveryRetryPayloadSchema, retryTaskPayloadSchema, settleUnknownUsagePayloadSchema, reestimatePayloadSchema, requirementAnswerPayloadSchema, requirementConsensusPayloadSchema,
  requirementDraftAcceptPayloadSchema, requirementDraftEditPayloadSchema, requirementDraftFeedbackPayloadSchema, requirementClarifyMorePayloadSchema, requirementClassifyPayloadSchema, requirementOpenPayloadSchema, requirementRevisePayloadSchema, requirementResplitPayloadSchema, requirementSetAgentPayloadSchema, requirementAmendCriterionPayloadSchema, resumeFromHandoffPayloadSchema,
  addLiveNotePayloadSchema, setAgentPreferencesPayloadSchema, setLimitPayloadSchema, setTaskLabelsPayloadSchema, setTaskLoopPayloadSchema, setWorkspaceModePayloadSchema,
  setSpendCapPayloadSchema, clearSpendCapPayloadSchema, setUsageCalendarPayloadSchema, setIntegrationSchemePayloadSchema, setGroupIntegrationPayloadSchema, setCriteriaReviewPayloadSchema,
  setCheckSettingsPayloadSchema, setScheduledCheckPayloadSchema, setCheckLocksPayloadSchema, checkKindPayloadSchema, setFlowSettingsPayloadSchema, setFlowLocksPayloadSchema, flowStartPayloadSchema, flowMessagePayloadSchema, flowPlanPayloadSchema, flowRerunPayloadSchema, flowAnswerPayloadSchema, flowEffectPayloadSchema, flowPoolPayloadSchema, flowPlanStepPayloadSchema,
  resolveFolderChangePayloadSchema, multiDirLandingPayloadSchema,
  verifySavedResultPayloadSchema, closeRunPayloadSchema, acceptAttemptPayloadSchema, abandonRunPayloadSchema, answerPreexistingFailurePayloadSchema, reopenTaskPayloadSchema, acceptNoChangePayloadSchema, reviewNotePayloadSchema, reviewFixPayloadSchema, waiveAcceptancePayloadSchema, acceptTestChangesPayloadSchema, approvePendingDecisionPayloadSchema, rejectPendingDecisionPayloadSchema, ratifyFlaggedDecisionPayloadSchema, allowRequestPayloadSchema, revokeAllowancePayloadSchema, setOrchestrationSettingsPayloadSchema, groupDependencyPayloadSchema, correctionDebugOpenPayloadSchema,
  correctionRecordPayloadSchema, correctionClosePayloadSchema, correctionWithdrawPayloadSchema,
  planLibrarySavePayloadSchema, planLibraryImportPayloadSchema, planLibraryArchivePayloadSchema,
  scheduleSetPayloadSchema, scheduleEnablePayloadSchema, scheduleRemovePayloadSchema, scheduleResumePayloadSchema, scheduleFromGroupPayloadSchema,
} from "../../src/control/webProtocol.js";

// CLI v2 plan Task 13 (spec §10; Ruling: 这次批准改写所有必要的判据 (b37f7ce9); 允许改必要的test (8b1469ea)): SKILL.md is
// short and routes by intent; the `orca control` escape hatch, its route table and its rules moved verbatim to
// references/escape-hatch.md. The route table is read there; the taught phrases are read across the skill's own files.
const skillMd = readFileSync("skills/orca-control/SKILL.md", "utf8");
const escapeHatch = readFileSync("skills/orca-control/references/escape-hatch.md", "utf8");
const skill = [skillMd, escapeHatch, readFileSync("skills/orca-control/references/troubleshooting.md", "utf8")].join("\n");
// S1 batch 2a (#644, Ruling: this session's 「批准改写所有必要的判据」): the route table moved out of `controlApi.ts` into
// `commandRoutes.ts`, so reading `controlApi.ts`'s source text would find 0 routes and the criteria below would compare
// the documented table against an empty map. The authority is now the route factory itself -- the same function the panel
// registers -- which is stronger than the source-text scrape it replaces.
const panelRoutes = new Map(controlCommandRoutes("skill-test").map((route) =>
  [route.path.replace(/^\/api\/control\//, "").replace(/:([A-Za-z]+)/g, "<$1>"), route.verb] as const));

const rows = [...escapeHatch.matchAll(/^\| `POST ([^`]+)` \| ([a-z-]+) \| `([^`]*)` \|/gm)].map((m) => ({ route: m[1]!, verb: m[2]!, payload: m[3]! }));
const ownerOnlyUnlistedRoute = { route: "operator/apply-agent-update", verb: "apply-agent-update" } as const;
const documentedRoutes = new Map([...panelRoutes].filter(([route]) => route !== ownerOnlyUnlistedRoute.route));

// Spec §7.5: each route's raw payload schema (the one validator; the panel's refinements that need live state are not statically checkable).
const schemaByVerb: Record<string, ZodTypeAny> = {
  "import-plan": importPlanPayloadSchema, "proposal-edit": proposalEditPayloadSchema, estimate: reestimatePayloadSchema, confirm: confirmPayloadSchema,
  "set-limit": setLimitPayloadSchema, start: emptyPayloadSchema, "pause-dispatch": emptyPayloadSchema, "handoff-stop": handoffStopPayloadSchema,
  "resume-dispatch": emptyPayloadSchema, "resume-from-handoff": resumeFromHandoffPayloadSchema, "continue-task": continueTaskPayloadSchema,
  // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — the Live note route (spec Part 5) joins the table.
  "add-live-note": addLiveNotePayloadSchema,
  "usage-pause-decide": usagePauseDecidePayloadSchema,
  "recovery-retry": recoveryRetryPayloadSchema, "retry-task": retryTaskPayloadSchema, "settle-unknown-usage": settleUnknownUsagePayloadSchema, "set-workspace-mode": setWorkspaceModePayloadSchema, "set-agent-preferences": setAgentPreferencesPayloadSchema,
  "proposal-set-agent": proposalSetAgentPayloadSchema, "requirement-open": requirementOpenPayloadSchema, "requirement-answer": requirementAnswerPayloadSchema,
  "requirement-consensus": requirementConsensusPayloadSchema, "requirement-draft-feedback": requirementDraftFeedbackPayloadSchema,
  "requirement-draft-accept": requirementDraftAcceptPayloadSchema, "requirement-clarify-more": requirementClarifyMorePayloadSchema,
  // Ruling (2026-11-14, tester follow-up K): 「这次批准改写所有必要的判据。」 — the draft-edit route (#284, #265) joins the table.
  "requirement-draft-edit": requirementDraftEditPayloadSchema,
  "requirement-classify": requirementClassifyPayloadSchema, "requirement-revise": requirementRevisePayloadSchema, "requirement-set-agent": requirementSetAgentPayloadSchema,
  // Ruling (session 3ba26002, 2026-11-19, #379): 「这次批准改写所有必要的判据」 -- the resplit route (spec 2026-11-19 resplit-as-new-group) joins the table.
  "requirement-resplit": requirementResplitPayloadSchema,
  // #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.2): a person amends one accepted criterion (human-only, token).
  "requirement-amend-criterion": requirementAmendCriterionPayloadSchema, "set-task-labels": setTaskLabelsPayloadSchema, "set-task-loop": setTaskLoopPayloadSchema,
  "set-spend-cap": setSpendCapPayloadSchema, "clear-spend-cap": clearSpendCapPayloadSchema, "set-usage-calendar": setUsageCalendarPayloadSchema,
  "set-integration-scheme": setIntegrationSchemePayloadSchema, "set-group-integration": setGroupIntegrationPayloadSchema,
  "resolve-folder-change": resolveFolderChangePayloadSchema, "multi-dir-landing": multiDirLandingPayloadSchema,
  // Ruling: 这次批准改写所有必要的判据 (b37f7ce9): the integration-check setter is removed (checks spec 2026-10-22 §4.4).
  "set-check-settings": setCheckSettingsPayloadSchema, "set-scheduled-check": setScheduledCheckPayloadSchema, "set-check-locks": setCheckLocksPayloadSchema,
  "run-check-now": checkKindPayloadSchema, "resume-check": checkKindPayloadSchema,
  // Ruling: 这次批准改写所有必要的判据 (b37f7ce9): flow engine spec §11.2's settings verbs.
  "set-flow-settings": setFlowSettingsPayloadSchema, "set-flow-locks": setFlowLocksPayloadSchema,
  // Ruling: 这次批准改写所有必要的判据 (b37f7ce9): flow engine spec §14.2's run verbs (plan Task 15).
  "flow-start": flowStartPayloadSchema, "flow-message": flowMessagePayloadSchema, "flow-plan": flowPlanPayloadSchema, "flow-rerun": flowRerunPayloadSchema,
  "flow-answer": flowAnswerPayloadSchema, "flow-effect": flowEffectPayloadSchema, "flow-pool": flowPoolPayloadSchema,
  // Gaps spec §13 (plan Task 9): a step of the running re-run plan.
  "flow-plan-step": flowPlanStepPayloadSchema,
  "set-criteria-review": setCriteriaReviewPayloadSchema,
  "retry-integration": emptyPayloadSchema,
  "integrate-now": emptyPayloadSchema,
  "resolve-integration-conflict": emptyPayloadSchema,
  "archive-group": emptyPayloadSchema, "unarchive-group": emptyPayloadSchema,
  // Ruling (2026-11-19 #355/#357): 「这次批准改写所有必要的判据」 -- the two new terminal-mark verbs take an empty payload too.
  "close-group": emptyPayloadSchema, "unclose-group": emptyPayloadSchema,
  "verify-saved-result": verifySavedResultPayloadSchema, "close-run": closeRunPayloadSchema,
  // Reviewed acceptance (spec 2026-11-11 §7): an owner's accept-attempt (human-only, socket tier token).
  "accept-attempt": acceptAttemptPayloadSchema,
  // Stuck-runs spec 2026-11-17 S2: a person's abandon-run (human-only, socket tier token).
  "abandon-run": abandonRunPayloadSchema,
  // Tester follow-up G spec §1.4: reopen a no-change task with a note (any).
  "reopen-task": reopenTaskPayloadSchema, "accept-no-change": acceptNoChangePayloadSchema,
  // Tester follow-up E §5 (#241): a failed group acceptance's recheck (any) and waiver (human-only, socket tier token).
  "recheck-acceptance": emptyPayloadSchema, "waive-acceptance": waiveAcceptancePayloadSchema,
  "accept-test-changes": acceptTestChangesPayloadSchema,
  // Pre-existing failures spec L2 (#341): a person's answer to a check already red before the work (human-only, token).
  "answer-preexisting-failure": answerPreexistingFailurePayloadSchema,
  // Tester follow-up G spec §3.5: the requirement review's exits (any).
  "review-accept": reviewNotePayloadSchema, "review-rerun": reviewNotePayloadSchema, "review-fix": reviewFixPayloadSchema,
  "approve-pending-decision": approvePendingDecisionPayloadSchema,
  "reject-pending-decision": rejectPendingDecisionPayloadSchema,
  "ratify-flagged-decision": ratifyFlaggedDecisionPayloadSchema,
  // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — tester follow-up G §6.3 (#189): the two allowance routes.
  "allow-request": allowRequestPayloadSchema, "revoke-allowance": revokeAllowancePayloadSchema,
  "set-orchestration-settings": setOrchestrationSettingsPayloadSchema,
  "add-group-dependency": groupDependencyPayloadSchema, "remove-group-dependency": groupDependencyPayloadSchema,
  "correction-debug-open": correctionDebugOpenPayloadSchema,
  "correction-record": correctionRecordPayloadSchema, "correction-close": correctionClosePayloadSchema, "correction-withdraw": correctionWithdrawPayloadSchema,
  // Ruling: 这次批准改写所有必要的判据 (ffec7b28): scheduled flows and groups spec §11.1's library verbs.
  "plan-library-save": planLibrarySavePayloadSchema, "plan-library-import": planLibraryImportPayloadSchema, "plan-library-archive": planLibraryArchivePayloadSchema,
  // Scheduled flows and groups spec 2026-10-24 §6, §11.1: a schedule's own verbs and the one made from a group.
  "schedule-set": scheduleSetPayloadSchema, "schedule-enable": scheduleEnablePayloadSchema, "schedule-remove": scheduleRemovePayloadSchema,
  "schedule-resume": scheduleResumePayloadSchema, "schedule-from-group": scheduleFromGroupPayloadSchema,
};

describe("the orca-control skill (spec §7, C18)", () => {
  it("has frontmatter naming it, with the CLI's version (spec §8)", () => {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(skillMd)?.[1] ?? "";
    expect(front).toMatch(/^name: orca-control$/m);
    expect(front).toMatch(/^description: .{20,}$/m);
    const version = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;
    expect(front.match(/^version: (.+)$/m)?.[1]).toBe(version);
  });

  // Spec §10: SKILL.md at most ~120 lines -- what Orca is, the core rules, an intent routing table, the escape-hatch pointer.
  it("keeps SKILL.md within 120 lines, routes by intent to commands and references, and points at the escape hatch", () => {
    expect(skillMd.split("\n").length - (skillMd.endsWith("\n") ? 1 : 0)).toBeLessThanOrEqual(120);
    expect(skillMd).toMatch(/^\| I want to .* \| .* \|$/m);
    expect(skillMd).toContain("references/escape-hatch.md");
    expect(skillMd).toContain("--if-revision");
    expect(skillMd).not.toMatch(/^\| `POST /m);
  });

  it("routes a blocked operator to a maintained workflow reference (#157)", () => {
    const link = "references/workflow.md";
    expect(skillMd).toContain(link);
    expect(existsSync(`skills/orca-control/${link}`)).toBe(true);
    const guide = readFileSync(`skills/orca-control/${link}`, "utf8");
    expect(guide).toContain("orca requirement open");
    expect(guide).toContain("orca group import");
    expect(guide).toContain("orca group brief");
    expect(guide).toContain("agent-selection-rejected");
    expect(guide).toContain("empty-result");
  });

  it("lists exactly the documented panel mutation routes, including saved-result verification", () => {
    expect(panelRoutes.get(ownerOnlyUnlistedRoute.route)).toBe(ownerOnlyUnlistedRoute.verb);
    expect(VERB_ACCESS[ownerOnlyUnlistedRoute.verb]).toBe("human-only");
    expect(panelRoutes.get("groups/<groupId>/tasks/<taskId>/verify-saved-result")).toBe("verify-saved-result");
    expect(VERB_ACCESS["verify-saved-result"]).toBe("any");
    expect(rows.some((row) => row.route === ownerOnlyUnlistedRoute.route)).toBe(false);
    expect(rows.map((row) => row.route).sort()).toEqual([...documentedRoutes.keys()].sort());
  });

  it("names the verb of every route as the panel does", () => {
    expect(new Map(rows.map((row) => [row.route, row.verb]))).toEqual(documentedRoutes);
  });

  // Task 7 (deferred Task 2 minor): the requirement rows read as one run, not split by an integration row.
  it("keeps the requirement rows together", () => {
    const at = rows.flatMap((row, index) => (row.route.includes("requirement") ? [index] : []));
    // Clarify caps spec 2026-10-21 §3.1, §3.3: clarify-more and classify are requirement routes too (was 5).
    // Ruling: 这次批准改写所有必要的判据 (b37f7ce9): flow engine spec §10.3 adds requirement/revise (was 7).
    // Ruling: Issue #236 (tester follow-up B, T5): requirement/set-agent is a requirement route too (was 8). Human, 2026-11-10: "Allow all three (Recommended)".
    // Ruling (2026-11-14, tester follow-up K): 「这次批准改写所有必要的判据。」 — requirement/edit (the draft hints a person applies) is a requirement route too (was 9).
    // Ruling (session 3ba26002, 2026-11-19, #379): 「这次批准改写所有必要的判据」 -- requirement/resplit is a requirement route too (was 10).
    // #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.2, Revision 1 R1.10; the design's ruling relayed by the controller,
    // 2026-12-02, Orca session b1bc857e): requirement/criteria/amend is a requirement route too (was 11). Flagged for the human.
    expect(at.length).toBe(12);
    expect(at.at(-1)! - at[0]!).toBe(at.length - 1);
  });

  it("gives every route a payload example that its raw payload schema accepts", () => {
    expect(rows.length).toBe(documentedRoutes.size);
    for (const row of rows) {
      const schema = schemaByVerb[row.verb];
      expect(schema, `no schema mapped for ${row.verb}`).toBeDefined();
      const parsed = schema!.safeParse(JSON.parse(row.payload));
      expect(parsed.success, `${row.route}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues)}`).toBe(true);
    }
  });

  it("teaches the rules, the exit codes and the error codes", () => {
    for (const phrase of [
      "--expected-revision", "--command-id", "panel-not-running", "control-verb-human-only", "control-field-human-only", "revision-conflict",
      "control-socket-timeout", "orca-cli-response-v1", "never start a panel", "@repository:", "@operator:",
      // Final review I1-I3: the transport code, the policy sentence, and where each revision and id comes from.
      "control-socket-error", "is a boundary at the panel's interfaces", "Where the expected revision comes from", ".summary.commandRevision",
      "`.revision` of `get repositories/<repoId>/workspace`", "`.revision` of `get operator/agent-preferences`", "`.repositories[].repoId`",
      "`.plans[].planId`", "`.operatorId`", "**Look up the retained result first**",
      "A lookup miss does not prove the command never ran.", "uses the **same** command id, route, payload and expected revision",
      // Accounts spec §8: the usage read, the owner-only cap verbs, and the two cap codes an agent meets.
      "get usage", "owner-only", "control-limit-over-cap-headroom", "spend-cap-reached",
      // Final review Minor 1: both verbs the agent ceiling can refuse (spec §6.3.2), not only import-plan.
      "`import-plan` or `requirement-draft-accept` whose group limit would exceed the spend-cap headroom",
      // Integration spec §3.4: the owner-only confirm of a non-keep group, and where the setter's revision comes from.
      "Confirming a group whose integration is not `keep` is owner-only (the `integrationHash` field is human-only).",
      "`.revision` of `get repositories/<repoId>/integration`",
      // Task 7: the integration read is listed with the other reads.
      "`repositories/<id>/workspace`, `repositories/<id>/integration`",
      // Issue fixes spec §4.2(2)-(3): which retry a failed run takes.
      "run-terminal-failed", "task-not-retryable",
      // Issue-fixes spec §6.3: what archiving does to every other command, and the guards an agent meets.
      "refuses every command but `unarchive-group` with `group-archived`", "archive-run-active", "archive-call-in-flight",
      "still `handoff-pending` or `handoff-unresolved`; `handoff-complete` and `handoff-partial` allow archive; a pause never blocks",
      // Control run decisions final review m1: the agent's read of a group's decisions (goal.md §1.2).
      "`groups/<id>/decisions`", "orca control get groups/<groupId>/decisions",
    ]) expect(skill).toContain(phrase);
    for (const code of ["`0`", "`1`", "`2`", "`3`"]) expect(skill).toContain(code);
  });

  // Start guard spec (2026-10-15) §3.2: an agent is told the server refuses a second start, by name.
  it("names group-execution-pending as the refusal of a second start, and no longer says the server accepts one", () => {
    expect(skill).toContain("`group-execution-pending`");
    expect(skill).not.toContain("the server still accepts a second start");
  });
});
