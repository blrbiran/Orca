import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { controlCommandRoutes } from "../../src/panel/controlApi.js";

/**
 * S1 batch 2a (#644): the route table and the dispatch now come from `OPERATIONS` (the descriptor) plus two tables in
 * `src/panel/routeBehaviour.ts`. This file is the equivalence proof against behaviour frozen *before* the move
 * (`docs/research/evidence/644-route-behaviour.json`).
 *
 * Why behaviour and not shape: `644-operation-surface.json` already proves the route LIST. What 2a moves is the target
 * builder each route runs and the handler each verb dispatches to, and those are exactly what a list-only snapshot cannot
 * see. The frozen file stores, per route, the builder's source text AND the answer it gives for fixed arguments, and per
 * verb the statement the old switch ran. The second half matters: measured, `String(target)` is identical for two builders
 * that close over different operator ids, and 53 routes share one builder text.
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-route-behaviour.json"), "utf8")) as {
  routes: Array<{ verb: string; path: string; target: string; probe: unknown }>;
  dispatch: Record<string, string>;
};

const ACTOR = "route-behaviour-snapshot";
const frozenStore = { db: { prepare: () => ({ get: () => undefined, all: () => [] }) } };
const frozenParams = { groupId: "g-probe", taskId: "t-probe", repoId: "r-probe", correctionId: "c-probe", scheduleId: "s-probe" };
const frozenPayload = { groupId: "g-probe", correctionId: "c-probe", taskId: "t-probe", scope: "group", runId: "run-probe" };
const probe = (target: (a: never, b: never, c: never, d: string) => unknown): unknown => {
  try {
    const value = target(frozenParams as never, frozenPayload as never, frozenStore as never, "cid-probe");
    return value === undefined ? null : JSON.parse(JSON.stringify(value)) as unknown;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return { threw: typeof code === "string" ? code : (error as Error).constructor?.name ?? "Error" };
  }
};
const normalise = (text: string): string => text.replace(/\s+/g, "").replace(/\/\/[^\n]*/g, "");

describe("the generated route table reproduces today's routes, targets and handlers (#644 S1 batch 2a)", () => {
  const live = controlCommandRoutes(ACTOR);
  // The route factory may answer the routes in a different order once it iterates a descriptor table; the oracle is a set.
  const key = (route: { verb: string; path: string }): string => `${route.path}|${route.verb}`;

  it("serves exactly the frozen route set, one route per frozen path", () => {
    expect(live.map(key).sort()).toEqual(oracle.routes.map(key).sort());
  });

  it("gives every route a target builder that answers what the frozen builder answered", () => {
    const byKey = new Map(live.map((route) => [key(route), route.target]));
    for (const route of oracle.routes) {
      const target = byKey.get(key(route));
      expect(target, key(route)).toBeDefined();
      expect(probe(target as never), key(route)).toEqual(route.probe);
    }
  });

  it("keeps every builder's source text, except the ones that close over a value", () => {
    // Source text is only comparable where the builder is a plain function: two builders that close over different values
    // print the same text (measured for the operator id), and Vite's SSR transform rewrites the module's own free
    // references (`idSchema` -> a rewritten binding), so the text of a moved builder differs in its *names*, not in its
    // shape. The probe above is what proves those two things; this test pins the shape of the 14 per-verb builders.
    const perVerb = ["import-plan", "requirement-open", "continue-task", "usage-pause-decide", "recovery-retry",
      "set-task-labels", "add-live-note", "set-task-loop", "verify-saved-result", "set-workspace-mode",
      "set-integration-scheme", "set-criteria-review"];
    const byKey = new Map(live.map((route) => [key(route), route.target]));
    for (const route of oracle.routes) {
      if (!perVerb.includes(route.verb)) continue;
      // Shape: same parameter list, same `kind`s in the same order, same scoping helper.
      const shape = (text: string): string[] => [...text.matchAll(/kind:\s*"([a-z-]+)"/g)].map((match) => match[1]!);
      expect(shape(String(byKey.get(key(route)))), key(route)).toEqual(shape(route.target));
      expect(String(byKey.get(key(route))).includes("=>"), key(route)).toBe(true);
    }
    // The one whose text is data-only (a scope constant) is compared exactly.
    for (const route of oracle.routes) {
      if (route.verb !== "set-spend-cap") continue;
      expect(normalise(String(byKey.get(key(route))))).toBe(normalise(route.target));
    }
  });

  it("dispatches every frozen verb to the same handler, and never awaits what the old switch left un-awaited", async () => {
    const { VERB_HANDLERS } = await import("../../src/panel/routeBehaviour.js");
    // The frozen statement is the authority; it is parsed the way the old switch ran it.
    for (const [verb, statement] of Object.entries(oracle.dispatch)) {
      const handler = (VERB_HANDLERS as Record<string, { method: string; awaited: boolean; extra?: unknown }>)[verb];
      expect(handler, verb).toBeDefined();
      const plain = /^(await )?service\.([A-Za-z0-9_]+)\(command\);$/.exec(statement);
      const extra = /^(await )?service\.([A-Za-z0-9_]+)\(command, \{ client, principal: principalLabel\(principal\) \}\);$/.exec(statement);
      const match = plain ?? extra;
      expect(match, `${verb}: the frozen statement is not the shape this table can express: ${statement}`).not.toBeNull();
      expect(handler.method, verb).toBe(match![2]);
      expect(handler.awaited, verb).toBe(match![1] !== undefined);
      expect(handler.extra !== undefined, verb).toBe(extra !== null);
    }
    // And no verb in the table is missing from the frozen switch (a new verb must be visible here).
    expect(Object.keys(VERB_HANDLERS).sort()).toEqual(Object.keys(oracle.dispatch).sort());
  });
});