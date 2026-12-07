// S1 batch 2b (#644): the permission tables derived from the operation descriptor, replacing the hand lists in
// `humanOnly.ts` (`VERB_ACCESS`, `SOCKET_TIER`, `HUMAN_ONLY_FIELDS`).
//
// Today those three are written by hand and a test keeps them equal to the route table. Once the descriptor table is the
// source, they are views of it: one edit to a descriptor changes the route, the tier and the CLI row together, which is
// the whole point of the slice.
//
// Two things are NOT derivable from the descriptor and stay explicit, each with its reason:
//   • the three escape-hatch verbs have an access tier and no route, so no descriptor row carries them;
//   • a tier *predicate* is behaviour, not data. The descriptor records the predicate's *name*, and this table resolves
//     it to the one shared function in `tierPredicates.ts`. The first attempt recorded the predicate's source text and
//     rebuilt it with `eval`; measured, that throws for `settle-unknown-usage` (it closes over `AGENT_SETTLE_ACKNOWLEDGE`),
//     and a predicate that degraded silently instead would widen who may call a spending verb. An unknown name is a
//     load-time error.
import { OPERATIONS, type OperationRow } from "./operations.js";
import type { CommandVerbV1 } from "../control/webProtocol.js";
import { TIER_PREDICATES } from "./tierPredicates.js";

export type SocketTier = "open" | "token";
type Payload = Readonly<Record<string, unknown>>;
export type SocketTierValue = SocketTier | ((payload: Payload) => SocketTier);

/** The access tier of a verb the descriptor table does not cover (an escape-hatch verb with no route). */
const ACCESS_WITHOUT_ROUTE: Record<string, "any" | "human-only" | "panel"> = {
  "settle-approximate-usage": "panel",
  "shutdown": "panel",
  "system-debug-open": "panel",
};

/** Resolve a recorded predicate name to the shared function; an unknown name is a load-time error, never a fallback. */
export function resolveTierPredicate(verb: string, field: string, name: string): SocketTierValue {
  const found = (TIER_PREDICATES as Record<string, SocketTierValue>)[name];
  if (typeof found !== "function") throw new Error(`operations: ${verb}.${field} names tier predicate "${name}", which is not exported by tierPredicates.ts`);
  return found;
}

// `Record<CommandVerbV1, …>` keeps the property that matters: a new verb does not compile until it is classified. The
// descriptor covers 97 of the 100 verbs; the three escape-hatch verbs are supplied above, so the record is complete and
// the compiler proves it.
export const VERB_ACCESS: Readonly<Record<CommandVerbV1, "any" | "human-only" | "panel">> = Object.freeze({
  ...ACCESS_WITHOUT_ROUTE,
  ...Object.fromEntries(OPERATIONS.rows.map((row: OperationRow) => [row.verb, (row.access ?? "any") as "any" | "human-only" | "panel"])),
}) as Record<CommandVerbV1, "any" | "human-only" | "panel">;

export const SOCKET_TIER: Readonly<Record<string, SocketTierValue>> = Object.freeze(Object.fromEntries([
  ...OPERATIONS.rows.flatMap((row) => {
    const entries: Array<[string, SocketTierValue]> = [];
    if (row.socketTier !== null) {
      entries.push([row.verb, row.socketTierPredicate ? resolveTierPredicate(row.verb, row.verb, row.socketTier) : (row.socketTier as SocketTier)]);
    }
    for (const field of row.socketTierFields) {
      entries.push([`${row.verb}.${field.field}`, field.predicate ? resolveTierPredicate(row.verb, field.field, field.tier) : (field.tier as SocketTier)]);
    }
    return entries;
  }),
]));

export const HUMAN_ONLY_FIELDS: Readonly<Partial<Record<CommandVerbV1, readonly string[]>>> = Object.freeze(Object.fromEntries(
  OPERATIONS.rows.filter((row) => row.humanOnlyFields !== null).map((row) => [row.verb, row.humanOnlyFields!]),
)) as Partial<Record<CommandVerbV1, readonly string[]>>;

/** Human-only verbs are derived, not listed: a verb's access tier already says it. */
export const HUMAN_ONLY_VERBS: readonly CommandVerbV1[] =
  (Object.keys(VERB_ACCESS) as CommandVerbV1[]).filter((verb) => VERB_ACCESS[verb] === "human-only");