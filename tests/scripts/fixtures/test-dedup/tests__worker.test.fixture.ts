// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { twice } from "../src/shell";

// A Worker runs outside the probe's inspector session: always partially blind (review I4 (o)).
it("doubles beside a worker", async () => {
  const code = await new Promise<number>((done) => new Worker("process.exit(0)", { eval: true }).on("exit", done));
  expect(code).toBe(0);
  expect(twice(1)).toBe(2);
});
