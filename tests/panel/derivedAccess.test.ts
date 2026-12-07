import { describe, expect, it } from "vitest";
import {
  HUMAN_ONLY_FIELDS as HAND_FIELDS,
  HUMAN_ONLY_VERBS as HAND_VERBS,
  SOCKET_TIER as HAND_SOCKET,
  VERB_ACCESS as HAND_VERB_ACCESS,
} from "../../src/panel/humanOnly.js";
import { HUMAN_ONLY_FIELDS, HUMAN_ONLY_VERBS, SOCKET_TIER, VERB_ACCESS } from "../../src/panel/derivedAccess.js";

/**
 * S1 batch 2b (#644): the permission tables the panel enforces are now views of the operation descriptor, and this file is
 * the equivalence proof against the hand tables they replace, taken *before* those tables are deleted.
 *
 * The comparison is on behaviour, not on shape: key order differs by construction (escape-hatch verbs are supplied first,
 * because they have no descriptor row), so an order-sensitive `toEqual` would fail on a difference that cannot change a
 * decision. Every predicate is called with a corpus of payloads that exercises its branches; the corpus is the point —
 * a tier predicate that silently degrades to a string is a widened permission on a spending verb, not a cosmetic bug.
 *
 * Once `humanOnly.ts` no longer exports these four tables this file retires with it; until then it is what proves the
 * derivation did not change an answer.
 */
const PROBES: ReadonlyArray<Record<string, unknown>> = [
  {},
  { choice: "accept-unchanged" },
  { choice: "run" },
  { capOnly: true, operations: [] },
  { capOnly: true, operations: [{ op: "add" }] },
  { kind: "command", body: { command: "pause" } },
  { kind: "command", body: { command: "defer", effects: { step: "proceed" } } },
  { kind: "command", body: { command: "defer", effects: { step: "wait" } } },
  { kind: "message" },
  { set: { command: "npm test" } },
  { set: { budgetTokens: 10 } },
  { set: { trigger: "task" } },
  { integration: { delivery: "keep" } },
  { integration: { delivery: "push-branch" } },
  { criteriaReviewTokens: 1 },
  { remove: true },
  { enabled: false },
  { proposedGroupLimit: 1 },
  { operations: [{ op: "remove" }] },
];

const value = (entry: unknown, payload: Record<string, unknown>): unknown => (typeof entry === "function" ? (entry as (p: unknown) => unknown)(payload) : entry);

describe("the derived permission tables answer exactly as the hand tables did (#644 S1 batch 2b)", () => {
  it("VERB_ACCESS: the same 100 verbs with the same tier, order-insensitively", () => {
    expect(Object.keys(VERB_ACCESS).sort()).toEqual(Object.keys(HAND_VERB_ACCESS).sort());
    for (const verb of Object.keys(HAND_VERB_ACCESS) as Array<keyof typeof HAND_VERB_ACCESS>) {
      expect(VERB_ACCESS[verb], verb).toBe(HAND_VERB_ACCESS[verb]);
    }
  });

  it("SOCKET_TIER: the same entries, and every predicate answers the same on every probe", () => {
    expect(Object.keys(SOCKET_TIER).sort()).toEqual(Object.keys(HAND_SOCKET).sort());
    for (const entry of Object.keys(HAND_SOCKET)) {
      for (const payload of PROBES) {
        expect(value(SOCKET_TIER[entry], payload), `${entry} on ${JSON.stringify(payload)}`)
          .toBe(value((HAND_SOCKET as Record<string, unknown>)[entry], payload));
      }
    }
  });

  it("HUMAN_ONLY_FIELDS and HUMAN_ONLY_VERBS: the same verbs and the same fields", () => {
    expect(Object.keys(HUMAN_ONLY_FIELDS).sort()).toEqual(Object.keys(HAND_FIELDS).sort());
    for (const verb of Object.keys(HAND_FIELDS) as Array<keyof typeof HAND_FIELDS>) {
      expect([...(HUMAN_ONLY_FIELDS[verb] ?? [])], verb).toEqual([...(HAND_FIELDS[verb] ?? [])]);
    }
    expect([...HUMAN_ONLY_VERBS].sort()).toEqual([...HAND_VERBS].sort());
  });

  it("a predicate is a named shared function, and an unknown name fails loudly instead of becoming a string tier", async () => {
    // The descriptor records a predicate's *name*, never its source: a rebuilt copy of `settle-unknown-usage` throws
    // because it closes over AGENT_SETTLE_ACKNOWLEDGE (measured), and a silent fallback would widen a spending verb.
    const { OPERATIONS } = await import("../../src/panel/operations.js");
    const predicateRows = OPERATIONS.rows.filter((row) => row.socketTierPredicate || row.socketTierFields.some((field) => field.predicate));
    const names = predicateRows.flatMap((row) => [
      ...(row.socketTierPredicate && row.socketTier !== null ? [row.socketTier] : []),
      ...row.socketTierFields.filter((field) => field.predicate).map((field) => field.tier),
    ]);
    // Ten predicate entries (nine verb-level plus proposal-edit.proposedGroupLimit); each a bare identifier.
    expect(names).toHaveLength(10);
    for (const name of names) expect(name, name).toMatch(/^[a-z][A-Za-z0-9.-]*$/);
    // The derived table resolves them to the one shared function object, so a tier cannot fork from its predicate.
    const { resolveTierPredicate } = await import("../../src/panel/derivedAccess.js");
    const { TIER_PREDICATES } = await import("../../src/panel/tierPredicates.js");
    for (const name of names) expect(resolveTierPredicate("probe", "probe", name), name).toBe((TIER_PREDICATES as Record<string, unknown>)[name]);
    // A name that is not exported is a load-time error, not a fallback.
    expect(() => resolveTierPredicate("probe", "field", "no-such-predicate")).toThrow(/names tier predicate "no-such-predicate"/);
    // These two predicates are exactly the ones that read a module constant / a module function and would break if their
    // source text were re-evaluated in another module scope.
    expect((TIER_PREDICATES as Record<string, unknown>).flowMessage ?? (TIER_PREDICATES as Record<string, unknown>)["flow-message"]).toBeDefined();
    expect((TIER_PREDICATES as Record<string, unknown>)["settle-unknown-usage"]).toBeDefined();
  });
});