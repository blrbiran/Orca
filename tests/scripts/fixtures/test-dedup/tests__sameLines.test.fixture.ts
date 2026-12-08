// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { describeSign } from "../src/calc";

// Same lines as base/dup's positive branch, different observable: the label.
it("labels a positive number", () => {
  expect(describeSign(5).label).toBe("positive number");
});
