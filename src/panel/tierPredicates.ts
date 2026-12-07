// S1 batch 2b (#644): the socket-tier predicates, as named values.
//
// These were inline arrows inside `SOCKET_TIER` in `humanOnly.ts`. The descriptor table records a tier as data, and the
// first attempt made it record the predicate's *source text* and rebuild it with `eval`. Measured defect: one predicate
// closes over a module constant (`settle-unknown-usage` reads `AGENT_SETTLE_ACKNOWLEDGE`), so a rebuilt copy throws
// `AGENT_SETTLE_ACKNOWLEDGE is not defined`, and a predicate that *silently* degraded would widen a spending verb.
//
// So behaviour stays behaviour: each predicate is a named export here, the descriptor names it, and both the hand table
// (until it is deleted) and the derived table import the same function object. Naming is the one thing in the operation
// surface that is neither a route nor a tier string -- the master design allows exactly this ("the descriptor points at
// it by name"), and this module is where the names point.
import { AGENT_SETTLE_ACKNOWLEDGE } from "../control/commandClient.js";

export type SocketTier = "open" | "token";
type Payload = Readonly<Record<string, unknown>>;

/** §15.1: `keep` changes nothing about where work goes; any other delivery (a merge, a push, a PR) does. */
export const deliveryTier = (p: Payload): SocketTier => {
  const integration = p.integration;
  return typeof integration === "object" && integration !== null && (integration as Payload).delivery === "keep" ? "open" : "token";
};

export const TIER_PREDICATES = {
  "flow-message": (p: Payload): SocketTier => {
    const body = typeof p.body === "object" && p.body !== null ? p.body as Payload : null;
    if (p.kind !== "command") return "open";
    if (body === null) return "open";
    const command = body.command;
    if (command === "pause" || command === "resume" || command === "note") return "token";
    if (command !== "defer" || body.effects === undefined) return "open";
    const effects = body.effects;
    if (typeof effects !== "object" || effects === null || Array.isArray(effects)) return "token";
    return Object.values(effects).some((choice) => choice !== "wait") ? "token" : "open";
  },
  "flow-plan-step": (p: Payload): SocketTier => (p.choice === "accept-unchanged" ? "open" : "token"),
  "plan-library-save": (p: Payload): SocketTier => (p.entryId === undefined ? "open" : "token"),
  "proposal-edit.proposedGroupLimit": (p: Payload): SocketTier =>
    (p.capOnly === true && Array.isArray(p.operations) && p.operations.length === 0 ? "open" : "token"),
  "schedule-enable": (p: Payload): SocketTier => (p.enabled === false ? "open" : "token"),
  "set-check-settings": (p: Payload): SocketTier => {
    const set = typeof p.set === "object" && p.set !== null ? p.set as Payload : null;
    if (set === null) return "token";
    return typeof set.command === "string" || Object.hasOwn(set, "budgetTokens") ? "token" : "open";
  },
  "set-group-integration": deliveryTier,
  "set-orchestration-settings": (p: Payload): SocketTier => (Object.hasOwn(p, "criteriaReviewTokens") ? "token" : "open"),
  "set-scheduled-check": (p: Payload): SocketTier => (p.remove !== true && p.enabled !== false ? "token" : "open"),
  "settle-unknown-usage": (p: Payload): SocketTier =>
    (typeof p.acknowledge === "string" && (AGENT_SETTLE_ACKNOWLEDGE as readonly string[]).includes(p.acknowledge) ? "open" : "token"),
} as const satisfies Record<string, (payload: Payload) => SocketTier>;

export type TierPredicateName = keyof typeof TIER_PREDICATES;

/** The name a predicate is recorded under in the descriptor, or null when the entry is a plain tier string. */
export function tierPredicateName(value: unknown): TierPredicateName | null {
  for (const [name, predicate] of Object.entries(TIER_PREDICATES)) if (predicate === value) return name as TierPredicateName;
  return null;
}