import { describe, expect, it } from "vitest";
import { allRefShas, captureStreams, makeSandbox, porcelain, runCli, seedRejectablePlan } from "../sandbox.js";

describe("S12 (spec §2.3 / §4.2: policy other than local-merge)", () => {
  it("S12: rejected as unsupported-policy at exit 1 rather than silently downgraded, before anything touches the target repo", async () => {
    const s = await makeSandbox();
    try {
      const planPath = await seedRejectablePlan(s, { policy: "rebase" });

      const refsBefore = await allRefShas(s.targetRepo);
      const porcelainBefore = await porcelain(s.targetRepo);

      // #644 S5: this criterion now drives `orca plan preview` rather than the retired round command, because the engine
      // has retired (roundPreview.loadRound is the same gate; planFile.loadPlan owns the rejection itself). The
      // --adapter-config guard the old comment described belonged to that engine and no longer exists.
      const { result: rc, stderr } = await captureStreams(() => runCli(["plan", "preview", planPath]));

      expect(rc).toBe(1);
      // The specific code, not just the exit code: six different checks all
      // exit 1, and a test that only pins the exit code cannot tell its own
      // check from any of the other five.
      expect(stderr).toContain("rejected: unsupported-policy:");

      expect(await allRefShas(s.targetRepo)).toEqual(refsBefore);
      expect(await porcelain(s.targetRepo)).toBe(porcelainBefore);
    } finally {
      await s.cleanup();
    }
  });
});
