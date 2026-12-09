// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { twice } from "../src/shell";

// A shell with metacharacters whose tree starts no node: cannot run src, so not blind (spec §13).
it("doubles what a node-free shell prints", () => {
  const r = spawnSync("sh", ["-c", "printf 2; true | cat"], { encoding: "utf8" });
  expect(twice(1)).toBe(Number(r.stdout));
});
