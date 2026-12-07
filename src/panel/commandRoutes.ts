// S1 batch 2a (#644): the route table, projected from the operation descriptor.
//
// This module holds **no route list**. `controlApi.ts` used to spell every command twice — a route object with an inline
// target builder, and a `case` arm in an 84-arm switch. Batch 2a moves both onto the descriptor (`src/panel/operations.ts`),
// which records each verb's routes (path + the *name* of the builder) and its handler. This file turns those names into
// functions; `registerControlMutationRoutes` reads the same descriptor for the handler.
//
// The builders themselves are in `routeBehaviour.ts`, copied verbatim from the old array and proved against
// `docs/research/evidence/644-route-behaviour.json` (frozen before the move). A descriptor that carried the path list only
// would need a second table of paths to drive registration, which is the duplicate this slice exists to remove; so the
// builder name travels with the path.
import type { CommandVerbV1 } from "../control/webProtocol.js";
import { OPERATIONS } from "./operations.js";
import {
  CORRECTIONS_SCOPED, DEBUG_OPEN_SCOPED, FLOWS_SCOPED, PLAN_LIBRARY_SCOPED, REPOSITORY_SCOPED, SCHEDULE_SCOPED,
  SPEND_SCOPED, ORCHESTRATION_SCOPED, FROM_PARAMS, operatorScoped, routeTargets,
  type RouteTarget,
} from "./routeBehaviour.js";

/** The named builders a descriptor route may reference. `per-verb` resolves through `routeTargets(actorId)`. */
const NAMED: Readonly<Record<string, RouteTarget>> = {
  "from-params": FROM_PARAMS,
  spend: SPEND_SCOPED,
  orchestration: ORCHESTRATION_SCOPED,
  flows: FLOWS_SCOPED,
  "plan-library": PLAN_LIBRARY_SCOPED,
  schedule: SCHEDULE_SCOPED,
  repository: REPOSITORY_SCOPED,
  corrections: CORRECTIONS_SCOPED,
  "debug-open": DEBUG_OPEN_SCOPED,
};

/** The route rows the descriptor declares, flattened. Exported for the criteria that count them. */
export const ROUTES: ReadonlyArray<{ path: string; verb: CommandVerbV1; target: string }> =
  OPERATIONS.rows.flatMap((row) => row.routes.map((route) => ({ path: route.path, verb: row.verb as CommandVerbV1, target: route.target })));

/** Every command route and its verb; exported so the permission criterion can walk them against VERB_ACCESS. */
export function controlCommandRoutes(actorId: string): Array<{ path: string; verb: CommandVerbV1; target: RouteTarget }> {
  const perVerb = routeTargets(actorId);
  const operator = operatorScoped(actorId);
  return ROUTES.map((route) => ({
    path: route.path,
    verb: route.verb,
    target: route.target === "per-verb" ? (perVerb[route.verb] ?? missingBuilder(route.verb))
      : route.target === "operator" ? operator
      : (NAMED[route.target] ?? unknownBuilder(route.target)),
  }));
}

function missingBuilder(verb: string): RouteTarget {
  throw new Error(`operations: no route target builder for ${verb}`);
}

function unknownBuilder(name: string): RouteTarget {
  // A descriptor naming a builder that does not exist is a load-time error, never a silently wrong route.
  throw new Error(`operations: route builder "${name}" is not defined in commandRoutes.ts`);
}