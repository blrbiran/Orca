import { describe, expect, it } from "vitest";
import { buildSplitPrompt, SETUP_SCOPE_RULE, SPLIT_INSTRUCTION_V10, SPLIT_INSTRUCTION_V11, SPLIT_PROMPT_HEAD_V10, SPLIT_PROMPT_HEAD_V11 } from "../../src/control/requirementSplit.js";

// Testers #805 and #807, spec 2026-12-24 checks decide S9.
describe("split instruction version 11: where setup may write", () => {
  const prompt = (instructionVersion?: 10) => buildSplitPrompt({ document: "D.", overview: { canonicalJson: "{}", hash: "c".repeat(64) }, earlierDrafts: [], ...(instructionVersion === undefined ? {} : { instructionVersion }) });
  it("is what a new call sends; version 10 keeps its bytes", () => {
    expect(prompt().startsWith(`${SPLIT_INSTRUCTION_V11}\n`)).toBe(true);
    expect(SPLIT_INSTRUCTION_V11.split(SETUP_SCOPE_RULE)).toHaveLength(2);
    expect(prompt(10)).not.toContain(SETUP_SCOPE_RULE);
    expect(SPLIT_INSTRUCTION_V11.replace(SPLIT_PROMPT_HEAD_V11, SPLIT_PROMPT_HEAD_V10).replace(` ${SETUP_SCOPE_RULE}`, "")).toBe(SPLIT_INSTRUCTION_V10);
  });
});
