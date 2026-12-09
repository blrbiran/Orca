// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { twice } from "../src/shell";

// A shell whose child is node, started with an explicit env that has its own NODE_OPTIONS (spec §13-§14): partially
// blind, and the caller's own --require must still load (review I4 (q)).
it("doubles through a node grandchild of a shell", () => {
  const marker = join(mkdtempSync(join(tmpdir(), "dedup-marker-")), "marker.cjs");
  writeFileSync(marker, 'process.stderr.write("marker-loaded\\n");\n');
  const r = spawnSync("sh", ["-c", `"${process.execPath}" -e "process.stdout.write(String(2 * 3))"`], { env: { PATH: process.env.PATH, NODE_OPTIONS: `--require ${marker}` }, encoding: "utf8" });
  expect(r.stderr).toContain("marker-loaded");
  expect(twice(3)).toBe(Number(r.stdout));
});
