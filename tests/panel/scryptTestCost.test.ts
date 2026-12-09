import { randomBytes, scryptSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { useTestScryptCost, verifyPassword } from "../../src/panel/accounts/password.js";

// #644 R9-3: the cheap scrypt cost exists only to speed up criteria that log in. A production process (no VITEST in its
// environment) must not be able to lower the cost that protects stored passwords, and a hash made at a lower cost must
// never verify where the production cost is in force.
const saved = process.env.VITEST;
afterEach(() => { process.env.VITEST = saved; });

describe("scrypt test cost seam", () => {
  it("refuses outside a vitest process", () => {
    delete process.env.VITEST;
    expect(() => useTestScryptCost()).toThrow("useTestScryptCost is for test processes only");
  });

  it("a hash made at a lower cost never verifies in a process at the production cost", async () => {
    // This file never calls the seam, so verifyPassword runs at N=2^17, as in production.
    const salt = randomBytes(32);
    const key = scryptSync("right password!", salt, 64, { N: 1024, r: 8, p: 1 });
    const weak = ["scrypt", "1024", "8", "1", salt.toString("base64"), key.toString("base64")].join("$");
    expect(await verifyPassword("right password!", weak)).toBe(false);
  });
});
