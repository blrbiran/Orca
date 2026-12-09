import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalBytes, sha256Canonical } from "../../src/control/canonicalJson.js";
import { buildBudgetEstimateRequest, estimateCapabilityDegradationReasons } from "../../src/control/estimator.js";
import { resolveProfile } from "../../src/control/profiles.js";
import { WebControlService } from "../../src/control/webService.js";
import { executionProfileSnapshotSchema, type ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import { fixtureResolutionFor } from "./fixtures/agents.js";
import { profileSnapshot, webFixture } from "./fixtures/web.js";

/**
 * #644 round eight (spec docs/superpowers/specs/2026-12-09-context-observation-and-handoff-delivery-design.md §4 findings
 * 2 and 7): the two guards around the activated context protocol that the driver criteria (contextDriver.test.ts) cannot
 * reach -- confirm refuses a threshold that could never act, and an estimate never consults contextObservation.
 */

const MEASURE = "ccloop-context-usage-v1";
function realtime(window: number | null): ExecutionProfileSnapshotV1 {
  const snapshot = profileSnapshot();
  snapshot.profile.capabilities.contextObservation = "realtime";
  snapshot.profile.capabilities.contextWindowTokens = window;
  snapshot.profile.contextTokenizer = { tokenizerId: "provider-reported", tokenizerVersion: MEASURE };
  snapshot.resolved.tokenizerArtifactHashes = [{ purpose: "context", contentHash: sha256Canonical(MEASURE) }];
  return snapshot;
}

describe("confirm refuses a context threshold the handler could never act on (finding 2)", () => {
  it("names context-window-undeclared under a profile that observes context but declares no window", async () => {
    // The task's selection names a window, so the #203 frozen-window bound alone would pass this threshold.
    const h = await webFixture(realtime(null), [{ taskId: "a", agent: { contextWindow: 272_000 } }]);
    try {
      const service = new WebControlService(h.deps);
      const confirm = async (threshold: number | null) =>
        service.confirm(h.command("confirm", { ...(await h.confirmPayload()), contextPolicy: { handoffAtContextTokens: threshold } }));
      expect(await confirm(100_000)).toMatchObject({ error: { code: "execution-policy-unrepresentable", message: "execution-policy-unrepresentable:context-window-undeclared" } });
      // No threshold: nothing to act on, so nothing to refuse.
      expect(await confirm(null)).toMatchObject({ result: { kind: "confirmed" } });
    } finally { await h.dispose(); }
  });

  it("confirms the same threshold under a declared window", async () => {
    const h = await webFixture(realtime(200_000));
    try {
      const service = new WebControlService(h.deps);
      expect(await service.confirm(h.command("confirm", { ...(await h.confirmPayload()), contextPolicy: { handoffAtContextTokens: 100_000 } })))
        .toMatchObject({ result: { kind: "confirmed" } });
    } finally { await h.dispose(); }
  });
});

describe("an estimate never consults contextObservation (finding 7, spec §5 item 3)", () => {
  it("a request frozen while ccloop answered realtime is not degraded when it answers unavailable (a reverted repin)", () => {
    const contract = { objective: { taskId: "a", goal: "ship" } };
    const plan = {
      schema: "orca-control-plan-v1", repoId: "repo", planId: "plan", goal: "ship", successConditions: ["passes"],
      tasks: [{ taskId: "a", dependencyTaskIds: [], targetVersion: 1, originalContractHash: sha256Canonical(contract), originalContractCanonicalJson: canonicalBytes(contract).toString("utf8") }],
    };
    const snapshot = realtime(200_000);
    const profile = resolveProfile(snapshot);
    const observe = (contextObservation: "realtime" | "unavailable") => {
      const observed = { ...snapshot.profile.capabilities, contextObservation };
      return { profile, observed, probeFailureCode: null, resolution: fixtureResolutionFor(observed, "v1") };
    };
    const built = buildBudgetEstimateRequest({ planHash: sha256Canonical(plan), planCanonicalJson: canonicalBytes(plan).toString("utf8"), profile, observation: observe("realtime"), mode: "soft" });
    expect(built.request?.estimatorCapabilities.contextObservation).toBe("realtime");
    expect(estimateCapabilityDegradationReasons(built.request!, observe("unavailable"), "soft")).toEqual([]);
  });
});

describe("the shipped worker profile (docs/examples/profiles/worker-context-realtime.json)", () => {
  it("parses, observes context with the provider-reported measure, declares a window, and pins the measure's hash", () => {
    const parsed = executionProfileSnapshotSchema.parse(JSON.parse(readFileSync("docs/examples/profiles/worker-context-realtime.json", "utf8")));
    expect(parsed.profile.capabilities.contextObservation).toBe("realtime");
    expect(parsed.profile.contextTokenizer).toEqual({ tokenizerId: "provider-reported", tokenizerVersion: MEASURE });
    expect(parsed.profile.capabilities.contextWindowTokens).toEqual(expect.any(Number));
    expect(parsed.resolved.tokenizerArtifactHashes).toEqual([{ purpose: "context", contentHash: sha256Canonical(MEASURE) }]);
  });
});
