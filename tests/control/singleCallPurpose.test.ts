import { describe, expect, it } from "vitest";
import { advance } from "../../src/control/executionDriver.js";
import { SINGLE_CALL_PURPOSES, singleCallClaimRowOf, singleCallPurposeOf } from "../../src/control/singleCall.js";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { VALID_SPLIT } from "./fixtures/requirementOutputs.js";

// N1 spec §5.1 and §12.1 (human ruling H6, B′): a single call has a purpose, and a purpose no handler is registered for is
// refused by name, never driven as something else. Spec 2026-12-21-retire-estimate-history-forecast-design.md D1
// (「这一轮批准改写所有必要的判据」): the estimate purpose is retired -- a stored phase "estimate" run is refused by name as
// retired, never driven -- and the driver criterion now drives a requirement's split call instead of an estimate.
describe("the single call, generalised (N1 spec §5.1, §12.1)", () => {
  it("refuses a stored estimate run as retired, and reads a work or handoff run as no single call", () => {
    expect(SINGLE_CALL_PURPOSES).not.toContain("estimate");
    // mutation: singleCallPurposeOf answers "estimate" for phase "estimate" again -> no throw, red
    expect(() => singleCallPurposeOf({ phase: "estimate" })).toThrow("single-call-purpose-retired:estimate");
    expect(singleCallPurposeOf({ phase: "work" })).toBeNull();
    expect(singleCallPurposeOf({ phase: "handoff" })).toBeNull();
    expect(singleCallClaimRowOf("g", "r-1", "run-1")).toEqual({ id: "single-call:g:r-1:run-1", kind: "single-call-claim" });
  });

  it("refuses a single-call run whose purpose has no handler, by name (DR3)", () => {
    for (const purpose of ["translate", "estimate", undefined, 7]) {
      expect(() => singleCallPurposeOf({ phase: "single-call", purpose })).toThrow(`single-call-purpose-unknown:${String(purpose)}`);
    }
  });

  it("refuses such a run in the driver instead of driving it, and leaves the run where it was", async () => {
    const x = await requirementHarness({ answers: [{ purpose: "split", output: VALID_SPLIT }], startAt: "split" });
    try {
      await x.deliver();
      const [run] = x.runs();
      if (run === undefined) throw new Error("the split call was not claimed");
      const row = JSON.parse(String(x.store.db.prepare("SELECT body FROM runs WHERE id=?").get(run.runId)!.body));
      expect(row).toMatchObject({ phase: "single-call", state: "starting", providerAttemptOrdinal: 0 });
      row.purpose = "translate";
      x.store.db.prepare("UPDATE runs SET body=? WHERE id=?").run(JSON.stringify(row), run.runId);
      await expect(advance(x.deps, run.runId, { reconciling: new Map(), stopped: false })).rejects.toThrow("single-call-purpose-unknown:translate");
      expect(x.runs()[0]).toMatchObject({ state: "starting", providerAttemptOrdinal: 0 });
      expect(x.fake.calls.accept).toHaveLength(0);
    } finally { await x.dispose(); }
  });
});
