// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { add } from "../src/calc";

// Starts a node child: coverage cannot see what runs there, so the file is partially blind (review C3).
it("adds in a child too", () => {
  expect(spawnSync(process.execPath, ["-e", "process.exit(0)"]).status).toBe(0);
  expect(add(1, 1)).toBe(2);
});
