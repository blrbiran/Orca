// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { next } from "../src/calc";

// A mutant of next() that stops stepping makes this loop forever: the candidate run hits the wall cap (review C4).
it("steps to three", () => {
  let i = 0;
  while (i < 3) i = next(i);
  expect(i).toBe(3);
});
