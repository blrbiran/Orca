import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveOperations } from "../../scripts/derive-operations.mjs";
import { VERB_ACCESS } from "../../src/panel/humanOnly.js";

/**
 * Task 1 of the route-A spine: the descriptor table assembled from today's four hand sources is *complete* against the
 * frozen oracle captured before any list moved (`docs/research/evidence/644-operation-surface.json`,
 * sha256 146a1473…). The oracle is data, not a hand copy: it records what the old lists said, so the parity check is
 * "the generated table says the same", and it is deleted with the hand lists in a later task.
 *
 * Why parity matters here and not "does it parse": the whole point of the slice is that five hand lists agree today
 * only because a test keeps them equal. If the assembled table can silently drop a verb, the generations built on it
 * (routes, dispatch, tiers, CLI rows) would drop it too, and the coverage test that used to catch that is what this
 * slice retires. So the table is checked entry for entry against the snapshot first.
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-operation-surface.json"), "utf8")) as {
  counts: { routeVerbs: number; routePaths: number; registryVerbRows: number; distinctCliVerbs: number; verbsInAccessTable: number };
  routes: Array<{ verb: string; path: string }>;
};
const controlApiSource = readFileSync(resolve(import.meta.dirname, "../../src/panel/controlApi.ts"), "utf8");
const derived = deriveOperations(controlApiSource);

const routesOf = (verb: string): string[] => oracle.routes.filter((route) => route.verb === verb).map((route) => route.path).sort();

describe("the operation descriptors match the frozen surface (#644 S1)", () => {
  it("covers every route-bearing verb the oracle recorded, and no others", () => {
    expect(derived.rows.map((row) => row.verb).sort()).toEqual([...new Set(oracle.routes.map((route) => route.verb))].sort());
    expect(derived.rows.length).toBe(oracle.counts.routeVerbs);
  });

  it("carries each verb's routes exactly as the oracle recorded them (verb, path, multiplicity)", () => {
    for (const row of derived.rows) expect(row.routes.slice().sort(), row.verb).toEqual(routesOf(row.verb));
    expect(derived.rows.reduce((n, row) => n + row.routes.length, 0)).toBe(oracle.counts.routePaths);
  });

  it("carries the access tier every verb has, and names the three escape-hatch verbs it does not cover", () => {
    for (const row of derived.rows) expect(row.access, row.verb).toBe((VERB_ACCESS as Record<string, string>)[row.verb]);
    // The escape-hatch verbs are access entries with no route: they are a named gap, never a silent omission.
    const noRoute = Object.keys(VERB_ACCESS).filter((verb) => !derived.rows.some((row) => row.verb === verb));
    expect(noRoute.sort()).toEqual(["settle-approximate-usage", "shutdown", "system-debug-open"]);
    expect(derived.gaps.filter((gap) => gap.includes("escape-hatch only"))).toHaveLength(noRoute.length);
  });

  it("carries the dispatch statement the old switch ran for every verb", () => {
    const missing = derived.rows.filter((row) => row.dispatch === null).map((row) => row.verb);
    expect(missing).toEqual([]);
    // Spot-check the shapes the switch used, including the grouped arms and the one arm that is not `service.x(command)`.
    const byVerb = new Map(derived.rows.map((row) => [row.verb, row.dispatch]));
    expect(byVerb.get("confirm")).toBe("await service.confirm(command);");
    expect(byVerb.get("retry-task")).toBe("await service.retryTaskOnAgent(command);");
    expect(byVerb.get("flow-start")).toBe("await service.flowCommand(command);");
    expect(byVerb.get("set-check-settings")).toBe("service.setCheckSettings(command);");
  });

  it("carries a CLI spelling set for every verb, and the total matches the oracle", () => {
    expect(derived.rows.filter((row) => row.cli.length === 0).map((row) => row.verb)).toEqual([]);
    expect(derived.rows.reduce((n, row) => n + row.cli.length, 0)).toBe(oracle.counts.registryVerbRows);
  });

  it("keeps SOCKET_TIER's field rows and its predicate rows, not just a string per verb", () => {
    const fields = new Map(derived.rows.filter((row) => row.socketTierFields.length > 0).map((row) => [row.verb, row.socketTierFields]));
    expect(fields.get("confirm")?.map((entry) => entry.field)).toEqual(["integrationHash"]);
    expect(fields.get("import-plan")?.map((entry) => entry.field).sort()).toEqual(["integration", "tokenLimit"]);
    // proposal-edit's tier is a predicate over the payload: it must survive as the name of the shared function, or the
    // field rule is lost.
    const proposal = fields.get("proposal-edit") ?? [];
    expect(proposal.map((entry) => entry.field)).toEqual(["proposedGroupLimit"]);
    expect(proposal[0]!.tier).toBe("proposal-edit.proposedGroupLimit");
  });
});