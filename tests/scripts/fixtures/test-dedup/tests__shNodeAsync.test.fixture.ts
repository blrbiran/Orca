// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { twice } from "../src/shell";

// promisify(execFile) goes through util.promisify.custom, not the wrapper's call (review C1): still partially blind.
it("doubles through a promisified shell whose child is node", async () => {
  const { stdout } = await promisify(execFile)("sh", ["-c", `"${process.execPath}" -e "process.stdout.write('6')"`]);
  expect(twice(3)).toBe(Number(stdout));
});
