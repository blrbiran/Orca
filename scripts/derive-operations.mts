#!/usr/bin/env node
// Task 1 of the route-A spine (docs/superpowers/plans/2026-12-07-refactor-spine.md): assemble one descriptor table from
// today's four hand sources, so the later tasks can generate the route registration, the dispatch, the tier check and
// the CLI rows from it.
//
//   node --import tsx scripts/derive-operations.mts > src/panel/operations.data.ts
//
// It reads the live modules; it does not retype them. The output is then hand-owned source (a normal TS module). Running
// it again on the same tree produces the same bytes, which is what makes it reviewable in a diff.
//
// What it cannot read from the modules, it names in `gaps` so the reader sees what was not derivable:
//   • the dispatch statement is synthesised from `VERB_HANDLERS` (src/panel/routeBehaviour.ts), which *is* the dispatch now.
//     Before S1 batch 2a it was scraped out of controlApi.ts's switch; that switch no longer exists, and reading a source
//     text for behaviour was always the weaker proof.
//   • the payload builders live on the CLI rows; they are copied by reference (the function source), not re-written.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REGISTRY } from "../src/commands/registry.js";
import { HUMAN_ONLY_FIELDS, SOCKET_TIER, VERB_ACCESS } from "../src/panel/humanOnly.js";
import { tierPredicateName } from "../src/panel/tierPredicates.js";

import { routeTargets, VERB_HANDLERS, SPEND_SCOPED, ORCHESTRATION_SCOPED, FLOWS_SCOPED, PLAN_LIBRARY_SCOPED, SCHEDULE_SCOPED, REPOSITORY_SCOPED, CORRECTIONS_SCOPED, DEBUG_OPEN_SCOPED } from "../src/panel/routeBehaviour.js";


export interface OperationRow {
  verb: string;
  /**
   * Every route this verb serves, with the name of the builder that resolves its target. The name is data; the builder is
   * a function in `routeBehaviour.ts`. A path list alone cannot drive the route table (the builder is what a route *does*),
   * and a second table of paths would be the duplicate this slice exists to remove.
   */
  routes: Array<{ path: string; target: string }>;
  access: string | null;
  /**
   * SOCKET_TIER's own row for the bare verb, or null: the tier string ("open" / "token"), or the *name* of a predicate in
   * `src/panel/tierPredicates.ts` when the tier depends on the payload. Never the function itself: this table is written
   * out as JSON, and `JSON.stringify` drops function values (measured: 9 predicate rows became null). Never the
   * predicate's source text either: a rebuilt copy of `settle-unknown-usage` throws because it closes over
   * `AGENT_SETTLE_ACKNOWLEDGE`, and a predicate that silently degrades to a string widens a spending verb.
   */
  socketTier: string | null;
  socketTierPredicate: boolean;
  /** SOCKET_TIER's `verb.field` rows: the field-level tiering the access matrix walks. */
  socketTierFields: Array<{ field: string; tier: string; predicate: boolean }>;
  humanOnlyFields: readonly string[] | null;
  /** The exact statement the old switch ran for this verb, or null when it could not be parsed. */
  dispatch: string | null;
  cli: Array<Record<string, unknown>>;
}
export interface OperationSurfaceData { schema: "orca-operations-v1"; rows: OperationRow[]; gaps: string[] }

/**
 * The dispatch statement, rebuilt from the handler table: `service.<method>(command)` awaited or not, plus the one arm that
 * also takes the caller. This is a *description* of the dispatch for the frozen oracle, not a second dispatch.
 */
function dispatchStatements(): Map<string, string> {
  const statements = new Map<string, string>();
  for (const [verb, handler] of Object.entries(VERB_HANDLERS)) {
    const call = `service.${handler.method}(command${handler.extra === undefined ? "" : ", { client, principal: principalLabel(principal) }"})`;
    statements.set(verb, `${handler.awaited ? "await " : ""}${call};`);
  }
  return statements;
}

/** The builders a route may name; identity is the only thing that distinguishes two functions with the same source. */
const SHARED_BUILDERS: Record<string, unknown> = {
  "from-params": (params: Record<string, string>) => ({ groupId: String(params.groupId), target: { kind: "group" as const, groupId: String(params.groupId) } }),
  "spend": SPEND_SCOPED,
  "orchestration": ORCHESTRATION_SCOPED,
  "flows": FLOWS_SCOPED,
  "plan-library": PLAN_LIBRARY_SCOPED,
  "schedule": SCHEDULE_SCOPED,
  "repository": REPOSITORY_SCOPED,
  "corrections": CORRECTIONS_SCOPED,
  "debug-open": DEBUG_OPEN_SCOPED,
};

/** The builder each frozen route ran, named; the frozen file records each builder's source, the live module its identity. */
function FROZEN_ROUTES(): Array<{ path: string; verb: string; target: string }> {
  const frozen = JSON.parse(readFileSync(resolve(import.meta.dirname, "..", "docs/research/evidence/644-route-behaviour.json"), "utf8")) as {
    routes: Array<{ path: string; verb: string; target: string }>;
  };
  return frozen.routes.map((route) => ({ path: route.path, verb: route.verb, target: nameOfFrozenBuilder(route.verb, route.target) }));
}

/** Which named builder a frozen route's source text corresponds to. `per-verb` when it is that verb's own builder. */
function nameOfFrozenBuilder(verb: string, source: string): string {
  const perVerb = routeTargets("naming-probe")[verb];
  const flat = (text: string): string => text.replace(/\s+/g, "");
  // The 53 `:groupId` routes all ran the one `fromParams` builder; its source text identifies it for every such verb.
  if (flat(source) === "params=>scoped(idSchema.parse(params.groupId))") return "from-params";
  if (perVerb !== undefined && flat(String(perVerb)) === flat(source)) return "per-verb";
  for (const [name, builder] of Object.entries(SHARED_BUILDERS)) if (flat(String(builder)) === flat(source)) return name;
  // The two operator-scoped routes print the same source for every actor id; their probe answer is what identifies them.
  if (verb === "set-agent-preferences" || verb === "apply-agent-update") return "operator";
  // Three routes write the repository scope inline rather than naming the constant; same behaviour, same function shape.
  if (flat(source).includes("@repository:") && flat(source).includes("kind:\"repository\"")) return "per-verb";
  return "per-verb";
}

function targetName(target: unknown, verb: string): string {
  void verb;
  for (const [name, shared] of Object.entries(SHARED_BUILDERS)) if (shared === target) return name;
  return "per-verb";
}

export function deriveOperations(): OperationSurfaceData {
  // Routes come from the one source that still knows them without the descriptor: the frozen route-behaviour evidence,
  // which records every path, verb and builder before this slice moved them. Using `controlCommandRoutes()` here would be
  // circular -- it reads the descriptor this function writes.
  const routesByVerb = new Map<string, Array<{ path: string; target: string }>>();
  for (const route of FROZEN_ROUTES()) {
    routesByVerb.set(route.verb, [...(routesByVerb.get(route.verb) ?? []), { path: route.path, target: route.target }]);
  }
  const arms = dispatchStatements();
  const cliByVerb = new Map<string, Array<Record<string, unknown>>>();
  for (const def of REGISTRY) {
    if (def.mapsTo.kind !== "verb") continue;
    const spelling: Record<string, unknown> = {
      domain: def.domain, action: def.action, access: def.access ?? null,
      ...(def.raw === true ? { raw: true } : {}), ...(def.hidden === true ? { hidden: true } : {}),
      ...(def.answersUnmounted === true ? { answersUnmounted: true } : {}),
      ...(def.exitCodes === undefined ? {} : { exitCodes: Object.fromEntries(Object.entries(def.exitCodes).map(([code, text]) => [String(code), text])) }),
      positionals: def.positionals.map((p) => ({
        name: p.name, summary: p.summary, required: p.required ?? false,
        ...(p.variadic === true ? { variadic: true } : {}), ...(p.isProject === true ? { isProject: true } : {}),
      })),
      flags: def.flags.map((f) => ({
        name: f.name, type: f.type, summary: f.summary,
        ...(f.required === true ? { required: true } : {}), ...(f.repeatable === true ? { repeatable: true } : {}), ...(f.humanOnly === true ? { humanOnly: true } : {}),
      })),
      summary: def.summary, examples: [...def.examples],
      ...(def.mapsTo.requiresIfRevision === true ? { requiresIfRevision: true } : {}),
    };
    cliByVerb.set(def.mapsTo.verb, [...(cliByVerb.get(def.mapsTo.verb) ?? []), spelling]);
  }

  const gaps: string[] = [];
  const verbs = [...routesByVerb.keys()].sort();
  for (const verb of verbs) {
    if (!arms.has(verb)) gaps.push(`${verb}: no dispatch arm found (grouped or formatted differently)`);
    if (!cliByVerb.has(verb)) gaps.push(`${verb}: no CLI verb row`);
  }
  for (const verb of Object.keys(VERB_ACCESS)) if (!routesByVerb.has(verb)) gaps.push(`${verb}: access entry with no route (escape-hatch only)`);

  const rows: OperationRow[] = verbs.map((verb) => {
    const tier = (SOCKET_TIER as Record<string, unknown>)[verb];
    // A predicate is recorded by the name of the shared function it is, never by its source text: a rebuilt copy loses
    // the module constants it closes over (measured: settle-unknown-usage's AGENT_SETTLE_ACKNOWLEDGE). A function that is
    // not one of the named predicates is a hard error, not a stringified function -- a silent fallback would widen a tier.
    const tierName = tier === undefined ? null : typeof tier === "function" ? tierPredicateName(tier) : (tier as string);
    if (typeof tier === "function" && tierName === null) throw new Error(`${verb}: SOCKET_TIER predicate is not one of TIER_PREDICATES`);
    return {
      verb,
      routes: routesByVerb.get(verb)!,
      access: (VERB_ACCESS as Record<string, string>)[verb] ?? null,
      socketTier: tierName,
      socketTierPredicate: typeof tier === "function",
      socketTierFields: Object.entries(SOCKET_TIER as Record<string, unknown>)
        .filter(([entry]) => entry.startsWith(`${verb}.`))
        .map(([entry, value]) => {
          const name = typeof value === "function" ? tierPredicateName(value) : (value as string);
          if (typeof value === "function" && name === null) throw new Error(`${entry}: SOCKET_TIER predicate is not one of TIER_PREDICATES`);
          return { field: entry.slice(verb.length + 1), tier: name!, predicate: typeof value === "function" };
        }),
      humanOnlyFields: (HUMAN_ONLY_FIELDS as Record<string, readonly string[] | undefined>)[verb] ?? null,
      dispatch: arms.get(verb) ?? null,
      cli: cliByVerb.get(verb) ?? [],
    };
  });
  return { schema: "orca-operations-v1", rows, gaps };
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const root = resolve(import.meta.dirname, "..");

  const data = deriveOperations();
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  process.stderr.write(`derive-operations: ${data.rows.length} verbs, ${data.gaps.length} gap(s)\n`);
  for (const gap of data.gaps) process.stderr.write(`  gap: ${gap}\n`);
}