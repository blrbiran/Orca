import { describe, expect, it } from "vitest";
import { ccloopBinProblem } from "./sandbox.js";

// #589: S3's beforeAll spawned a sibling ccloop build. Without one the file reported five skipped tests *and* a failed
// file, which the gate could not tell from a product failure. The premise is now a query the scenario can skip on.
describe("the scheduler ccloop premise (#589)", () => {
  it("is met on this tree and names the source when it is not", () => {
    expect(ccloopBinProblem()).toBeNull();
    const problem = ccloopBinProblem({ ORCA_CCLOOP_BIN: "/nonexistent/ccloop.js" });
    expect(problem).toContain("ORCA_CCLOOP_BIN");
    expect(problem).toContain("/nonexistent/ccloop.js");
  });
});