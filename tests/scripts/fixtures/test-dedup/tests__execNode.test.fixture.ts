// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { exec } from "node:child_process";
import { expect, it } from "vitest";
import { twice } from "../src/shell";

// exec's callback form, with no options object: the wrapper must insert one (review I4): partially blind.
it("doubles through exec(cb) of node", async () => {
  const stdout = await new Promise<string>((done, fail) => exec(`"${process.execPath}" -e "process.stdout.write('8')"`, (e, out) => (e ? fail(e) : done(out))));
  expect(twice(4)).toBe(Number(stdout));
});
