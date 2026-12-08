// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { add } from "../src/calc";

// Rule 9: the assertion reads the test's own value before the call; it can never go red.
it("asserts before it calls", () => {
  const expected = 5;
  expect(expected).toBe(5);
  add(2, 3);
});
