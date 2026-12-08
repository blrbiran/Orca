// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { PROMPT, RULE_B } from "../src/prompt";

it("keeps rule B in the prompt", () => {
  expect(PROMPT).toContain(RULE_B);
});
