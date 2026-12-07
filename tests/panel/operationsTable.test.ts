import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OPERATIONS } from "../../src/panel/operations.js";
import { VERB_ACCESS } from "../../src/panel/humanOnly.js";

/**
 * S1 Task 1b of the route-A spine: the checked-in descriptor table (`src/panel/operations.ts`) agrees entry for entry with
 * the frozen oracle captured before any list moved (`docs/research/evidence/644-operation-surface.json`).
 *
 * Task 1 checked the *generator*; this file checks the *shipped table*. The difference matters: a generator that is right
 * proves nothing about the module S1's later batches will move code onto, and the earlier version could not fail when the
 * module was missing entirely (there was no module). The oracle is data, not a hand copy: it records what the old lists
 * said, so the criterion is "the table says the same", and it is deleted together with the hand lists in Task 2f.
 *
 * Why parity and not "does it parse": five hand lists agree today only because tests keep them equal. If this table can
 * silently drop a verb, every derivation built on it drops the verb too, and the coverage test that used to catch that is
 * exactly the test this slice retires.
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-operation-surface.json"), "utf8")) as {
  counts: { routeVerbs: number; routePaths: number; registryVerbRows: number; distinctCliVerbs: number; verbsInAccessTable: number };
  routes: Array<{ verb: string; path: string }>;
};

const routesOf = (verb: string): string[] => oracle.routes.filter((route) => route.verb === verb).map((route) => route.path).sort();

describe("the checked-in operations table matches the frozen surface (#644 S1 Task 1b)", () => {
  it("covers every route-bearing verb the oracle recorded, and no others", () => {
    expect(OPERATIONS.rows.map((row) => row.verb).sort()).toEqual([...new Set(oracle.routes.map((route) => route.verb))].sort());
    expect(OPERATIONS.rows.length).toBe(oracle.counts.routeVerbs);
  });

  it("carries each verb's routes exactly as the oracle recorded them (verb, path, multiplicity)", () => {
    for (const row of OPERATIONS.rows) expect(row.routes.map((route) => route.path).sort(), row.verb).toEqual(routesOf(row.verb));
    expect(OPERATIONS.rows.reduce((n, row) => n + row.routes.length, 0)).toBe(oracle.counts.routePaths);
  });

  it("carries the access tier every verb has, and names the three escape-hatch verbs it does not cover", () => {
    for (const row of OPERATIONS.rows) expect(row.access, row.verb).toBe((VERB_ACCESS as Record<string, string>)[row.verb]);
    const noRoute = Object.keys(VERB_ACCESS).filter((verb) => !OPERATIONS.rows.some((row) => row.verb === verb));
    expect(noRoute.sort()).toEqual(["settle-approximate-usage", "shutdown", "system-debug-open"]);
    expect(OPERATIONS.gaps.filter((gap) => gap.includes("escape-hatch only"))).toHaveLength(noRoute.length);
  });

  it("carries the dispatch statement the old switch ran for every verb", () => {
    expect(OPERATIONS.rows.filter((row) => row.dispatch === null).map((row) => row.verb)).toEqual([]);
    const byVerb = new Map(OPERATIONS.rows.map((row) => [row.verb, row.dispatch]));
    // The grouped flow-* arm, the one arm that calls retryTaskOnAgent, and the one that is not awaited.
    expect(byVerb.get("flow-start")).toBe("await service.flowCommand(command);");
    expect(byVerb.get("retry-task")).toBe("await service.retryTaskOnAgent(command);");
    expect(byVerb.get("set-check-settings")).toBe("service.setCheckSettings(command);");
  });

  it("carries a CLI spelling set for every verb, and the total matches the oracle", () => {
    expect(OPERATIONS.rows.filter((row) => row.cli.length === 0).map((row) => row.verb)).toEqual([]);
    expect(OPERATIONS.rows.reduce((n, row) => n + row.cli.length, 0)).toBe(oracle.counts.registryVerbRows);
  });

  it("keeps SOCKET_TIER's field rows and its predicate rows as source, not as a lost function", () => {
    const fields = new Map(OPERATIONS.rows.filter((row) => row.socketTierFields.length > 0).map((row) => [row.verb, row.socketTierFields]));
    expect(fields.get("confirm")?.map((entry) => entry.field)).toEqual(["integrationHash"]);
    expect(fields.get("import-plan")?.map((entry) => entry.field).sort()).toEqual(["integration", "tokenLimit"]);
    const proposal = fields.get("proposal-edit") ?? [];
    expect(proposal.map((entry) => entry.field)).toEqual(["proposedGroupLimit"]);
    // A predicate is recorded by the *name* of the shared function, never dropped and never source text: the JSON form
    // lost all 9 predicate rows (stringify drops functions), and a rebuilt source loses the module constants it closes
    // over. Every predicate row therefore names something tierPredicates.ts exports.
    expect(proposal[0]!.predicate).toBe(true);
    expect(proposal[0]!.tier).toBe("proposal-edit.proposedGroupLimit");
    const predicates = OPERATIONS.rows.filter((row) => row.socketTierPredicate);
    expect(predicates).toHaveLength(9);
    for (const row of predicates) expect(row.socketTier, row.verb).toMatch(/^[a-z][A-Za-z0-9.-]*$/);
  });
});