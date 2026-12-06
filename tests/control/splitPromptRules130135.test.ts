import { describe, expect, it } from "vitest";
import { buildSplitPrompt, CHECK_SOURCE_RULE, NO_LOCKFILE_RULE, NO_VERIFY_ONLY_RULE } from "../../src/control/requirementSplit.js";

// Issues #130 and #135 (session 3cfc2e73): the split told setup to use the lockfile's clean installer (`npm ci`), which
// fails in a repository with no lockfile; and with no tools it wrote `node -e "require(...)"` checks in an ESM repository
// and asserted contents of files it was never shown. The single-repository instruction now states both rules, in words
// written out here, so dropping either from the prompt the model reads turns this red.
const instruction = (() => {
  // Ruling: 2026-11-17 #328, this criterion pins the historical V5 rule as new calls move to V6.
  const prompt = buildSplitPrompt({ document: "D.", overview: { canonicalJson: "{}", hash: "b".repeat(64) }, earlierDrafts: [], instructionVersion: 5 });
  return prompt.slice(0, prompt.indexOf("\n\n<<<ORCA-DATA requirement-document "));
})();

describe("the split instruction's setup and check rules (#130, #135)", () => {
  it("#130: no lockfile means no setup when nothing needs installing, else npm install --no-package-lock", () => {
    expect(NO_LOCKFILE_RULE).toBe("When \"manifests\" shows no lockfile, omit \"setup\" if nothing needs installing, else use npm install --no-package-lock (never npm ci, which needs a lockfile).");
    expect(instruction).toContain(NO_LOCKFILE_RULE);
  });

  it("#135: the repository's own test scripts, no ad-hoc node -e module loading (manifests' type says ESM), nothing about unseen files", () => {
    expect(CHECK_SOURCE_RULE).toBe("- Prefer the repository's own test scripts (as \"manifests\" lists them) as checks. Do not write ad-hoc `node -e` checks that load modules: a package's \"type\" in \"manifests\" says whether it is an ES module (\"module\") or CommonJS. Do not assert facts about the contents of files you were not shown.");
    expect(instruction).toContain(CHECK_SOURCE_RULE);
  });

  it("keeps these rules in instruction version 5", () => {
    expect(instruction.split("\n", 1)[0]).toBe("Orca requirement split, instruction version 5.");
  });
});

// Issue #136 (session 3cfc2e73): a split wrote a verify-only task checked by `git diff --name-only HEAD | grep -x
// src/math.js`; the work it verified had already landed, so the agent added a meaningless comment to make a diff. The
// single-repository instruction now forbids verify-only tasks, "file was changed" checks and commit/base-sha checks, in
// words written out here, so dropping the rule from the prompt the model reads turns this red.
// Ruling: 2026-11-17 #328, assert the old V5 instruction remains available byte-for-byte.
describe("the split instruction's no-verify-only rule (#136)", () => {
  it("no verify-only tasks, no check that some file changed, no commit id or base sha checks; checks are runnable commands", () => {
    expect(NO_VERIFY_ONLY_RULE).toBe("- Do not write verify-only tasks: every task changes files, and verifying earlier work belongs in that work's own checks. A check must not require that some file was changed (such as `git diff --name-only HEAD`) and must not check commit ids or base shas; checks are runnable commands that read the delivered files or run the repository's tests.");
    expect(instruction).toContain(NO_VERIFY_ONLY_RULE);
  });
});
