import { describe, expect, it } from "vitest";
import { INTERVENTION_REFUSALS } from "../../src/commands/generate.js";
import { controlErrorCatalog } from "../../src/panel/controlErrors.js";
import { enCcloopErrors, enErrors } from "../../web/src/locales/en.js";
import { zhCcloopErrors, zhErrors } from "../../web/src/locales/zh.js";

/**
 * Panel i18n spec §3.2, §6.4; spec 2026-10-08 §2.2(a): every refusal code with a machine-readable source has an entry in
 * BOTH languages -- every code of the control error catalog, every code the web itself makes (http-<n> is the one entry
 * http-status), the inline server codes without a catalog (listed here by hand, plan Task 10), and the reasons a group
 * view shows on a blocked run. A code with no entry falls back to the message as sent (web/tests/refusalText.test.tsx), so
 * a missing entry is visible, but it is a gap this criterion names. Internal codes that never reach the browser (they are
 * sent as control-internal-error) have no entry.
 * Rewritten for spec 2026-10-08 §2.3 (human-approved): English added, view-shown reasons added, `detail` allowed.
 */
const WEB_MADE = ["http-status", "http-unreachable", "panel-unreachable", "command-result-invalid"];
const BY_HAND = [
  // src/panel/api.ts, src/panel/reviewsLock.ts, src/panel/compactReviews.ts
  "decision-not-found", "panel-bad-request", "panel-internal-error", "reviews-store-busy", "reviews-store-is-symlink",
  // src/corrections/* (POST /api/corrections)
  "correction-row-invalid", "correction-already-recorded", "duplicate-correction-id", "correction-not-found", "corrections-store-busy",
  // src/panel/api.ts, src/corrections/withdrawals.ts (decisions review withdraw spec §4.4, §5.5: the two withdraw routes)
  "review-not-active", "review-has-open-correction", "correction-not-yours", "correction-already-withdrawn", "correction-closed",
  "correction-withdrawals-unreadable",
  // src/metrics/* (the E2 gate, 409 on every read)
  "unresolved-project-keys", "key-matches-multiple-paths", "repo-path-missing", "archive-name-ambiguous", "future-rows-without-as-of", "as-of-not-a-timestamp",
  // src/panel/chains.ts and the ChainRejection codes its "rejected:" log line relays
  "repo-not-found", "chain-args-invalid", "chain-start-failed", "chain-start-timeout", "chain-not-found", "chain-not-running",
  "chain-config-invalid", "chain-config-missing", "chain-id-exists", "chain-id-invalid", "chain-lock-stale", "chain-logs-not-ignored",
  "chain-record-invalid", "chain-running", "claude-not-found", "detached-head", "gate-check-failed", "gate-hook-cannot-start", "level-config-invalid",
  "model-window-unknown", "nested-chain", "no-chain-lock", "no-running-chain", "not-a-repository", "not-repository-top-level",
  "record-commit-refused", "repo-lock-held", "tsx-missing", "worktree-dirty",
  // src/panel/projects.ts, src/panel/projectRegistry.ts (project registry spec §6)
  "projects-from-command-line", "project-path-missing", "project-path-not-repository-root", "project-path-taken", "project-path-refused",
  "project-name-invalid", "project-name-taken", "project-unknown", "projects-file-invalid", "projects-file-changed",
  // src/panel/authRoutes.ts, src/panel/accounts/store.ts (accounts spec §3.2-§3.3, §8)
  "login-failed", "login-throttled", "csrf-required", "password-too-short", "user-name-invalid", "user-name-taken", "owner-required",
  "user-role-invalid", "notice-not-found", "user-not-found",
  // CLI v2 spec §15.3 (plan Task 11, add-only): revoking a session that is not the user's own (authRoutes.ts)
  "session-not-found",
  // src/control/spendCaps.ts gateClaim (accounts spec §6.3.1): projected on a group view, never a command outcome
  "spend-cap-reached",
];
/**
 * Spec 2026-10-08 §2.2(a): a blocked run's reason (drive.blockedReason), matched by its prefix up to the first ':'
 * (web/src/refusalExplain.ts explainRunReason). The literal reasons of src/control/executionDriver.ts's blockRun calls and
 * of the single-call purposes' prepare/usageUnknownReason, at b04e2cb; a reason that is free text (describeError) has no
 * entry and is shown as sent. Part D adds ccloop's stop reasons here.
 */
const VIEW_REASONS = [
  // src/control/executionDriver.ts blockRun(...)
  "agent-unfrozen", "repository-path", "continuation-registration", "skills-unsupported-agent", "skills-inject-failed",
  "config-hash-mismatch", "stop-proof-generation", "inspect-unknown", "accept-refused", "candidate-without-terminal", "terminal",
  "out-of-bounds", "single-call-record-invalid", "single-call-prompt-mismatch", "settle-incomplete",
  // Tester follow-up J (#308): stepBPrime's block after LAUNCH_RELAUNCH_LIMIT re-issued accepts no worker claimed.
  "launch-never-claimed",
  // Group dead ends spec 2026-12-23 D6, D8: the overview row of a group problem (controlViews.ts groupProblemsOf), and a
  // reconciliation `ccloop run --agents` refused (driverLanding.ts step R).
  "group-prerequisite-archived", "reconcile-refused",
  // Dir-requirements spec §6.5, §9.3: a dir group with no work branch in its vault.
  "dir-base-missing",
  // Debug task plan Task 8: the reproduce-first check (debug-repro:<reason>).
  "debug-repro",
  // ccloop error codes spec (2026-10-15) §4.4, §4.7: a peer exit's stored run reason.
  "control-peer-exit",
  // src/control/requirementCalls.ts, src/control/singleCallPurposes.ts (prepare's `blocked`, `usageUnknownReason`)
  "requirement-call-target-moved", "estimate-request-missing", "requirement-usage-unknown", "estimate-usage-unknown",
  // Issue fixes spec §4.2(1): ccloop's stop reasons (the run view's stopReason, after web/src/runFacts.ts reasonCode).
  "codex-result-invalid", "codex-events-invalid", "codex-no-completion", "codex-usage-invalid", "codex-usage-unavailable", "codex-event-error",
  "codex-timeout", "codex-skills-cleanup-failed", "codex-skills-path-conflict", "codex-skills-pending", "codex-skills-setup-failed",
  "codex-skills-source-invalid", "codex-exit-error",
  // Feedback #62: Codex answered HTTP 429 and ccloop's backoff ran out (ccloop 3069dbf codexAdapter.ts).
  "codex-rate-limited",
  // Multi-directory projects spec §7.4, §9.6: a multi run's blocks (src/control/executionDriver.ts, driverLanding.ts).
  "multi-dir-recovery-unsupported", "multi-dir-continuation-unsupported", "multi-dir-landing-conflict",
  "multi-dir-writes-missing", "multi-dir-writes",
  // Task setup spec 2026-11-04 §4.6: a recovery run of a task with setup is blocked at dispatch (src/control/executionDriver.ts).
  "setup-unsupported-here",
  // Tester follow-up F §4: a settled run whose attempt changed nothing (src/control/executionDriver.ts EMPTY_RESULT_REASON).
  "empty-result",
  // Tester follow-up G spec §10.1: a provable no change that waits for a person (noChangeJudge.ts, reopenTask.ts).
  "no-change-twice", "no-change-judge-failed", "no-change-judge-unfunded", "no-change-judge-usage-unknown", "no-change-judge-base-missing", "no-change-not-met",
  // Spec 2026-12-23 group dead ends D3: the other group calls a settlement answers (src/control/singleCall.ts USAGE_UNKNOWN_REASONS).
  "requirement-review-usage-unknown", "quota-probe-usage-unknown",
  // Worker-lost recovery spec 2026-11-12 §5.2-§5.5 (#273): a blocked run's reason, and the run recovery blockers Problems shows.
  "worker-undetermined", "worker-lost-repeated", "worker-lost-usage-unknown",
];
/**
 * Gaps spec §13 (plan Task 9): a flow message's rejection reason, and a feedback intake's failure, is a code (with a
 * `:<detail>` suffix) the run page shows by its prefix (explainRunReason). Not control errors: the message is stored
 * `rejected` with the reason (src/flow/messages.ts, src/flow/feedback/intake.ts, src/flow/rewind.ts, kinds/clarify.ts).
 */
const FLOW_MESSAGE_REASONS = [
  "flow-step-not-skippable", "flow-step-not-marked", "flow-feedback-no-target", "flow-feedback-already-applied", "flow-round-not-revisable", "flow-step-waiting",
  // Final review M9: a rewind refused while a newer execution of the step is parked (src/flow/rewind.ts STEP_PARKED).
  "flow-step-parked",
  // Task 9 fix round (controller's ruling): a mark that would release a held effect without the person.
  "flow-effect-needs-person",
  // Live transcript spec §10.5.1-§10.5.2 (plan T8): the pause, resume and note refusals a message stores as its reason.
  ...INTERVENTION_REFUSALS,
];
const TABLES = { zh: zhErrors, en: enErrors } as const;
const has = (table: Record<string, string>, code: string): boolean => Object.prototype.hasOwnProperty.call(table, code);
const required = (): string[] => [...controlErrorCatalog().map((entry) => entry.code), ...WEB_MADE, ...BY_HAND, ...VIEW_REASONS, ...FLOW_MESSAGE_REASONS];

describe("refusal coverage in both languages (panel i18n spec §6.4; spec 2026-10-08 §2.2(a))", () => {
  it.each(Object.keys(TABLES) as Array<keyof typeof TABLES>)("has a %s entry for every catalog code, web-made code, hand-listed code and view-shown reason", (lang) => {
    // 149 catalog codes at b04e2cb (./node_modules/.bin/tsx -e 'import("./src/panel/controlErrors.ts").then(m=>console.log(m.controlErrorCatalog().length))').
    expect(controlErrorCatalog().length).toBeGreaterThanOrEqual(149);
    expect(required().filter((code) => !has(TABLES[lang], code))).toEqual([]);
  });

  it("keeps the two tables over the same codes", () => {
    expect(Object.keys(enErrors).sort()).toEqual(Object.keys(zhErrors).sort());
  });

  it("interpolates nothing but the refusal's message, status and detail, and has no empty entry", () => {
    for (const [lang, table] of Object.entries(TABLES)) {
      for (const [code, text] of Object.entries(table)) {
        expect(text.trim(), `${lang} ${code}`).not.toBe("");
        expect([...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).filter((name) => !["message", "status", "detail"].includes(name!)), `${lang} ${code}`).toEqual([]);
      }
    }
  });

  // The code is on screen beside the explanation (spec §2.2(a)); the English text never repeats it, so it interpolates
  // the detail (the message after `<code>:`), not the whole message. http-status's message carries no code.
  it("never repeats the code in English", () => {
    for (const [code, text] of Object.entries(enErrors)) {
      expect(text.includes(code), code).toBe(false);
      if (code !== "http-status") expect(text.includes("{{message}}"), code).toBe(false);
    }
  });

  // ccloop error codes spec (2026-10-15) §4.7: the ccloop codes an operator can act on, held to both languages as VIEW_REASONS is.
  const CCLOOP_CODES = ["omp-model-catalog-unavailable", "omp-model-catalog-invalid", "omp-single-call-cap-exceeded", "omp-single-call-unavailable",
    "agent-config-invalid", "single-call-unsupported", "single-call-output-invalid", "control-config-hash-mismatch"];
  it("has an en and a zh ccloop entry for every CCLOOP_CODES code, the same codes in both, each interpolating only {{detail}}", () => {
    for (const table of [enCcloopErrors, zhCcloopErrors]) expect(CCLOOP_CODES.filter((code) => !has(table, code))).toEqual([]);
    expect(Object.keys(enCcloopErrors).sort()).toEqual(Object.keys(zhCcloopErrors).sort());
    for (const [lang, table] of [["en", enCcloopErrors], ["zh", zhCcloopErrors]] as const) {
      for (const [code, text] of Object.entries(table)) {
        expect(text.trim(), `${lang} ${code}`).not.toBe("");
        expect([...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).filter((name) => name !== "detail"), `${lang} ${code}`).toEqual([]);
      }
    }
  });
  // Spec 2026-10-15 §5 (plan issues 9, 10): the every-agent chain's codes an operator can meet, held to both languages.
  it("has en and zh entries for the every-agent chain codes", () => { for (const table of [enCcloopErrors, zhCcloopErrors]) expect(["agent-catalog-unavailable", "codex-single-call-not-single", "codex-single-call-unavailable"].filter((code) => !has(table, code))).toEqual([]); });
});
