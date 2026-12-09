// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { thrice } from "../src/shared";

// Two calls share one options object: the probe must copy, never mutate it or process.env (review I2).
it("triples after two shells that share their options", () => {
  const before = process.env.NODE_OPTIONS;
  const options = { encoding: "utf8" as const };
  const snapshot = JSON.stringify(options);
  const a = spawnSync("sh", ["-c", "printf 1"], options);
  const b = spawnSync("sh", ["-c", "printf 1"], options);
  expect(JSON.stringify(options)).toBe(snapshot);
  expect(process.env.NODE_OPTIONS).toBe(before);
  expect(thrice(Number(a.stdout) + Number(b.stdout) - 1)).toBe(3);
});
