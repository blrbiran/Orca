// Paid acceptance run (session f2558b8e, 2026-12-03): a person opened a requirement with activeMs 14400000, attempts 16
// and sessions 16; `requirement accept` replaced them with 84411641, 26 and 26 (N1 spec §9.1: the accepted plan's
// allocations plus the clarifying spend) and printed nothing about it. The replacement is the spec's; a person's own
// numbers changing silently is not. The accept output now names each changed axis from -> to, why, what was kept, and
// the command that sets the person's values again.
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const requirement = { "GET groups/g-alpha/requirement": { status: 200, body: {
  schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, requirement: { roundNo: 1, draftNo: 1 } },
  rounds: [{ roundNo: 1, state: "answered" }], drafts: [{ draftNo: 1, draftHash: "b".repeat(64), output: { tasks: [], notes: "" } }],
} } };
const accepted = (extra: Record<string, unknown>) => ({ "POST groups/g-alpha/requirement/accept": { status: 200, body: { commandId: "c", commandRevision: 6, result: {
  kind: "requirement-draft-accepted", draftNo: 1, estimateId: null, estimateState: "none", documentSha256: "a".repeat(64), exportWakeId: "wake", ...extra,
} } } });
const before = { tokens: 6000000, activeMs: 14400000, attempts: 16, sessions: 16 };
const after = { tokens: 6000000, activeMs: 84411641, attempts: 26, sessions: 26 };

describe("requirement accept says how it changed the person's limit", () => {
  it("names each changed axis from -> to, why, the axes kept, and the command that sets the person's values again", async () => {
    const w = await world({}, { ...requirement, ...accepted({ limitChange: { before, after } }) });
    const out = await cli(["requirement", "accept", "g-alpha"], w.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    const lines = out.stdout.split("\n");
    // mutation: drop the limit lines from the accept output -> red
    const said = lines.find((line) => line.startsWith("limit: "));
    expect(said).toBeDefined();
    expect(said).toContain("activeMs 14400000 -> 84411641, attempts 16 -> 26, sessions 16 -> 26");
    expect(said).toMatch(/accepted plan.*clarifying/);
    // mutation: list every axis as changed -> tokens shows "6000000 -> 6000000", red
    expect(said).not.toContain("tokens 6000000 ->");
    expect(said).toContain("kept: tokens 6000000");
    expect(lines).toContain("to set your own values again: orca group set-limit g-alpha --limit '{\"activeMs\":14400000,\"attempts\":16,\"sessions\":16}' --as-person   (refused, naming the smallest limit that fits, if the plan needs more)");
  });

  it("an unlimited token axis reads as unlimited, not null", async () => {
    const w = await world({}, { ...requirement, ...accepted({ limitChange: { before: { ...before, tokens: null }, after: { ...after, tokens: 9 } } }) });
    const out = await cli(["requirement", "accept", "g-alpha"], w.dir);
    expect(out.stdout).toContain("tokens unlimited -> 9");
  });

  it("says nothing about the limit when accept changed none of it, or the result predates the field", async () => {
    for (const extra of [{ limitChange: { before, after: before } }, {}]) {
      const w = await world({}, { ...requirement, ...accepted(extra) });
      const out = await cli(["requirement", "accept", "g-alpha"], w.dir);
      expect(out.code, out.stderr).toBe(0);
      // mutation: print the line whenever limitChange is present -> the first case prints "limit: ..." with nothing changed, red
      expect(out.stdout.split("\n").some((line) => line.startsWith("limit: "))).toBe(false);
      expect(out.stdout).toContain("next: orca group confirm g-alpha");
    }
  });
});

// #548/#501: a requirement with no stated Delivery order freezes `(no stated order: the split may order the work freely)`
// into its document; the receipt says so in one plain line, with where to read the order the split chose and where an
// order is stated so that a split is checked against it.
describe("requirement accept says when no Delivery order was stated", () => {
  const LINE = "delivery order: the requirement states none, so the split ordered the tasks as it chose (orca group show g-alpha lists what waits on what); when an order matters, write it in the requirement's Delivery order while clarifying, and the split is checked against it";
  it("prints the line when the result carries noStatedDeliveryOrder, and not otherwise", async () => {
    const w = await world({}, { ...requirement, ...accepted({ noStatedDeliveryOrder: true }) });
    const out = await cli(["requirement", "accept", "g-alpha"], w.dir);
    expect(out.code, out.stdout + out.stderr).toBe(0);
    // mutation: drop the line from the accept output -> red
    expect(out.stdout.split("\n")).toContain(LINE);
    expect(out.stdout).toContain("next: orca group confirm g-alpha");
    const stated = await world({}, { ...requirement, ...accepted({}) });
    // mutation: print the line for every accept -> red
    expect((await cli(["requirement", "accept", "g-alpha"], stated.dir)).stdout).not.toContain("delivery order:");
  });

  it("--json carries the field as the panel answered it (only-add)", async () => {
    const w = await world({}, { ...requirement, ...accepted({ noStatedDeliveryOrder: true }) });
    const out = await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    expect(out.json().body.result).toMatchObject({ kind: "requirement-draft-accepted", noStatedDeliveryOrder: true });
  });
});
