// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { expect, it } from "vitest";
import { add } from "../src/calc";

it.skip("never runs", () => {
  expect(add(1, 2)).toBe(3);
});
