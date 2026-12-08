// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
// The #660 shape: top-level constants assembled into a top-level prompt.
export const HEADER = "Fixture prompt, version 5.";
export const RULE_A = "- Rule A: every task changes files and runs its checks.";
export const RULE_B = "- Rule B: checks read the delivered files, never the git history.";
const PARTS = [HEADER, RULE_A, RULE_B];
export const PROMPT = PARTS.join("\n");

export function header(): string {
  return PROMPT.split("\n")[0];
}
