// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { afterEach, beforeEach, expect, it } from "vitest";
import { hookA } from "../src/hookA";
import { hookB } from "../src/hookB";

// Pins the probe's hook order (spec §3.1): the case's own beforeEach and afterEach belong to the case.
beforeEach(() => { hookA(); });
afterEach(() => { hookB(); });
it("runs between its hooks", () => {
  expect(1).toBe(1);
});
