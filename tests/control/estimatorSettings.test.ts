import { describe, expect, it } from "vitest";
import { estimatorCompatibility, estimatorSettings } from "../../src/control/estimatorCompatibility.js";
import { resolveProfile } from "../../src/control/profiles.js";
import { executionProfileSnapshotSchema, type ExecutionProfileSnapshotV1 } from "../../src/control/webProtocol.js";
import { profileSnapshot } from "./fixtures/web.js";
import { fixtureResolutionFor } from "./fixtures/agents.js";

// #381 (session 3ba26002, human rulings 2 and 3): maxOutputTokens, framingTokenOverhead and tokenizer come from the profile
// when it has them, else Orca's default (64000 and the utf8 upper bound 2/3 with proofRef "proof", as the README's sample
// profile and every acceptance script use; framing 12000, the human-ruled measured value). Spec
// 2026-12-21-retire-estimate-history-forecast-design.md D1 (「这一轮批准改写所有必要的判据」): the estimate request these
// criteria built is gone; the settings a requirement, flow or group call reads at launch (estimatorSettings) are what is
// left, and the profile's instructionVersion is read by nothing.
const settings = (snapshot: ExecutionProfileSnapshotV1) => estimatorSettings(resolveProfile(snapshot));

describe("estimator settings read at launch (#381)", () => {
  it("an unknown instruction named by the profile is not a compatibility reason", () => {
    const snapshot = profileSnapshot();
    snapshot.profile.estimatorPreflight!.instructionVersion = "99";
    const profile = resolveProfile(snapshot);
    const observation = { profile, observed: snapshot.profile.capabilities, probeFailureCode: null, resolution: fixtureResolutionFor(snapshot.profile.capabilities, "v1") };
    expect(estimatorCompatibility(observation, "soft").reasonCodes).not.toContain("instruction-unknown");
  });

  // Ruling (session 3ba26002, controller on the human's 「先按你的建议执行」; criteria rewrite approved: 「这次批准改写所有必要的判据」):
  // the framingTokenOverhead default is 12000, the human-ruled measured value of the live profile. (Was: 17.)
  it("a preflight block with no fields parses and launches with Orca's defaults", () => {
    const snapshot = profileSnapshot() as unknown as { profile: Record<string, unknown> };
    snapshot.profile.estimatorPreflight = {};
    const parsed = executionProfileSnapshotSchema.safeParse(snapshot);
    expect(parsed.success).toBe(true);
    expect(settings(parsed.data!)).toEqual({ maxOutputTokens: 64000, framingTokenOverhead: 12000,
      tokenizer: { kind: "utf8-upper-bound", numerator: 2, denominator: 3, proofRef: "proof" } });
  });

  it("an absent estimatorPreflight key means Orca's defaults; an explicit null still opts out (preflight-unavailable)", () => {
    // Controller ruling (session 3ba26002, on the human's 「先按你的建议执行」): null is the explicit opt-out, absence is defaults.
    const absent = profileSnapshot() as unknown as { profile: Record<string, unknown> };
    delete absent.profile.estimatorPreflight;
    const parsed = executionProfileSnapshotSchema.safeParse(absent);
    expect(parsed.success).toBe(true);
    // mutation: treat an absent block as null -> null, red
    expect(settings(parsed.data!)).toMatchObject({ maxOutputTokens: 64000, framingTokenOverhead: 12000 });
    const off = profileSnapshot();
    off.profile.estimatorPreflight = null;
    const profile = resolveProfile(off);
    const observation = { profile, observed: off.profile.capabilities, probeFailureCode: null, resolution: fixtureResolutionFor(off.profile.capabilities, "v1") };
    expect(estimatorCompatibility(observation, "soft").reasonCodes).toContain("preflight-unavailable");
    expect(settings(off)).toBeNull();
  });

  it("the profile's own maxOutputTokens, framingTokenOverhead and tokenizer win when present", () => {
    const snapshot = profileSnapshot();
    snapshot.profile.estimatorPreflight = { ...snapshot.profile.estimatorPreflight!, maxOutputTokens: 8000, framingTokenOverhead: 9000,
      tokenizer: { kind: "utf8-upper-bound", numerator: 1, denominator: 1, proofRef: "measured" } };
    expect(settings(snapshot)).toEqual({ maxOutputTokens: 8000, framingTokenOverhead: 9000,
      tokenizer: { kind: "utf8-upper-bound", numerator: 1, denominator: 1, proofRef: "measured" } });
  });

  it("an exact tokenizer still needs its estimator artifact; a preflight without a tokenizer needs none", () => {
    const exact = profileSnapshot();
    exact.profile.estimatorPreflight!.tokenizer = { kind: "exact", tokenizerId: "tok", tokenizerVersion: "1" };
    expect(executionProfileSnapshotSchema.safeParse(exact).success).toBe(false);
    const bare = profileSnapshot() as unknown as { profile: { estimatorPreflight: Record<string, unknown> } };
    delete bare.profile.estimatorPreflight.tokenizer;
    expect(executionProfileSnapshotSchema.safeParse(bare).success).toBe(true);
  });
});
