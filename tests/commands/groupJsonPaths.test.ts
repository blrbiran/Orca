// #618: `group brief --json` is flat (`.body.acceptance`) and `group show --json` nests the same facts under
// `.body.summary` (`.body.summary.acceptance`). Neither shape changes; both are documented in the registry (and so in
// the generated docs/cli.md), and the relation that makes one path table true for both is pinned here.
import { describe, expect, it } from "vitest";
import { REGISTRY } from "../../src/commands/registry.js";
import { groupBriefV1Schema, groupSummarySchema } from "../../src/control/webProtocol.js";

const summaryOf = (action: string): string => REGISTRY.find((def) => def.domain === "group" && def.action === action)!.summary;

describe("group brief and group show JSON paths (#618)", () => {
  // The intended relation: the brief is the group view's `summary` flattened, plus brief-only keys (schema, warnings,
  // costOutliers, preexistingFailuresWaiting ...). So every summary key is a brief key, and it means the same thing there:
  // groupBriefV1Schema extends groupSummarySchema without redefining any of its keys.
  it("every group summary key is a brief key with the same schema", () => {
    const brief = groupBriefV1Schema.shape as Record<string, unknown>;
    const summary = groupSummarySchema.shape as Record<string, unknown>;
    // mutation: build the brief schema without the summary's keys -> missing keys, red
    expect(Object.keys(summary).filter((key) => !(key in brief))).toEqual([]);
    // mutation: redefine a summary key in the brief's extend (e.g. acceptance) -> listed here, red
    expect(Object.keys(summary).filter((key) => brief[key] !== summary[key])).toEqual([]);
  });

  it("the registry names where the acceptance tip is under --json for each command", () => {
    // mutation: drop the path from either summary -> red, and docs/cli.md (generated from it) loses it too
    expect(summaryOf("show")).toContain("`.body.summary.acceptance.tip`");
    expect(summaryOf("brief")).toContain("`.body.acceptance.tip`");
  });
});
