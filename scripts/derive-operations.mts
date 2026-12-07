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
//   • the dispatch handler is a *statement* in controlApi.ts's switch (`await service.confirm(command)`), not a value;
//     the generator reads each arm's source text and copies it verbatim.
//   • the payload builders live on the CLI rows; they are copied by reference (the function source), not re-written.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REGISTRY } from "../src/commands/registry.js";
import { HUMAN_ONLY_FIELDS, SOCKET_TIER, VERB_ACCESS } from "../src/panel/humanOnly.js";
import { tierPredicateName } from "../src/panel/tierPredicates.js";
import { controlCommandRoutes } from "../src/panel/controlApi.js";

export interface OperationRow {
  verb: string;
  routes: string[];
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

/** The switch's arms: verb -> the statement after `case "verb":` up to `break;` (a grouped arm yields the same text). */
function dispatchArms(source: string): Map<string, string> {
  const arms = new Map<string, string>();
  const start = source.indexOf("switch (command.verb) {");
  const defaultAt = source.indexOf('default: throw new ControlError("route-not-found")', start);
  if (start < 0 || defaultAt < 0) throw new Error("dispatch switch not found in controlApi.ts");
  const body = source.slice(start, defaultAt);
  const parts = body.split(/\n\s*case\s+/).slice(1);
  for (const part of parts) {
    const first = /^"([a-z0-9-]+)":/.exec(part);
    if (first === null) continue;
    const verbs: string[] = [first[1]!];
    let rest = part.slice(first[0].length);
    for (;;) {
      const more = /^\s*case\s+"([a-z0-9-]+)":/.exec(rest);
      if (more === null) break;
      verbs.push(more[1]!);
      rest = rest.slice(more[0].length);
    }
    const statement = rest.split("break;")[0]!.trim();
    for (const verb of verbs) arms.set(verb, statement);
  }
  return arms;
}

/** Assemble the descriptor rows from the live modules. Pure: same tree in, same bytes out. */
export function deriveOperations(controlApiSource: string): OperationSurfaceData {
  const routesByVerb = new Map<string, string[]>();
  for (const route of controlCommandRoutes("operations-generator")) {
    routesByVerb.set(route.verb, [...(routesByVerb.get(route.verb) ?? []), route.path]);
  }
  const arms = dispatchArms(controlApiSource);
  const cliByVerb = new Map<string, Array<Record<string, unknown>>>();
  for (const def of REGISTRY) {
    if (def.mapsTo.kind !== "verb") continue;
    const spelling: Record<string, unknown> = {
      domain: def.domain, action: def.action, access: def.access ?? null,
      ...(def.raw === true ? { raw: true } : {}), ...(def.hidden === true ? { hidden: true } : {}),
      positionals: def.positionals.map((p) => ({ name: p.name, summary: p.summary, required: p.required ?? false })),
      flags: def.flags.map((f) => ({ name: f.name, type: f.type, summary: f.summary, ...(f.required === true ? { required: true } : {}) })),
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
  const data = deriveOperations(readFileSync(resolve(root, "src/panel/controlApi.ts"), "utf8"));
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  process.stderr.write(`derive-operations: ${data.rows.length} verbs, ${data.gaps.length} gap(s)\n`);
  for (const gap of data.gaps) process.stderr.write(`  gap: ${gap}\n`);
}