// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { add, describeSign, next } from "../src/calc";

it("adds, keeps the value of either sign, and steps by one", () => {
  expect(add(2, 3)).toBe(5);
  expect(describeSign(2)?.value).toBe(2);
  expect(describeSign(-1)?.value).toBe(-1);
  expect(next(1)).toBe(2);
});
