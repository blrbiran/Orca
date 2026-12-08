// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { add } from "../src/calc";

it("adds", () => {
  expect(add(2, 3)).toBe(5);
});

// Kills nothing: a file deletion would lose a case no mutant speaks for (review C1).
it("exports a function", () => {
  expect(typeof add).toBe("function");
});
