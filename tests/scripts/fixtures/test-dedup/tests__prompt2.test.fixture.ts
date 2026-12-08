// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { header, PROMPT, RULE_A } from "../src/prompt";

it("keeps the header and rule A", () => {
  expect(header()).toBe("Fixture prompt, version 5.");
  expect(PROMPT).toContain(RULE_A);
});
