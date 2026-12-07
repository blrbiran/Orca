import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HUMAN_ONLY_FIELDS,
  HUMAN_ONLY_VERBS,
  SOCKET_TIER,
  VERB_ACCESS,
  socketTier,
} from "../../src/panel/humanOnly.js";
import { permissionRefusal } from "../../src/panel/permissions.js";

/**
 * S1 batch 2f (#644): the panel's permission tables are the operation descriptor's views, and this file is the
 * equivalence proof against the hand tables that were deleted in this batch, frozen first
 * (`docs/research/evidence/644-permission-tables.json`).
 *
 * The proof is against *bytes captured while the hand tables existed*, not against a second hand list: after 2f there is
 * no hand list left to compare with, so a self-comparison would pass no matter what. Every `SOCKET_TIER` entry is called
 * with the corpus that exercises each predicate's branches; a tier predicate that silently degraded to a string would
 * widen a spending verb, which is a permission, not a cosmetic bug.
 *
 * It also pins the wiring that batch 2b left dangling: `src/panel/permissions.ts` used to import the hand tables, so the
 * derived table was proved equal to a table nobody read. The last test below answers a real verb through
 * `permissionRefusal`, so deleting the re-export from `humanOnly.ts` fails here rather than passing silently.
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-permission-tables.json"), "utf8")) as {
  counts: { verbs: number; socketEntries: number; probes: number; humanOnlyFieldVerbs: number; humanOnlyVerbs: number };
  probes: Array<Record<string, unknown>>;
  verbAccess: Record<string, "any" | "human-only" | "panel">;
  socketTier: Record<string, unknown[]>;
  humanOnlyFields: Record<string, string[]>;
  humanOnlyVerbs: string[];
};

const value = (entry: unknown, payload: Record<string, unknown>): unknown => (typeof entry === "function" ? (entry as (p: unknown) => unknown)(payload) : entry);

describe("the permission tables are the descriptor's views (#644 S1 batch 2f)", () => {
  it("VERB_ACCESS: the same verbs with the same tier the frozen hand table gave", () => {
    expect(Object.keys(VERB_ACCESS).sort()).toEqual(Object.keys(oracle.verbAccess).sort());
    expect(Object.keys(VERB_ACCESS)).toHaveLength(oracle.counts.verbs);
    for (const [verb, tier] of Object.entries(oracle.verbAccess)) expect((VERB_ACCESS as Record<string, string>)[verb], verb).toBe(tier);
  });

  it("SOCKET_TIER: every entry, and every predicate answers as it did on every probe", () => {
    expect(Object.keys(SOCKET_TIER).sort()).toEqual(Object.keys(oracle.socketTier).sort());
    expect(Object.keys(SOCKET_TIER)).toHaveLength(oracle.counts.socketEntries);
    expect(oracle.probes).toHaveLength(oracle.counts.probes);
    for (const [entry, answers] of Object.entries(oracle.socketTier)) {
      const got = oracle.probes.map((payload) => value((SOCKET_TIER as Record<string, unknown>)[entry], payload));
      expect(got, entry).toEqual(answers);
    }
  });

  it("HUMAN_ONLY_FIELDS and HUMAN_ONLY_VERBS: the same verbs and fields, order-insensitively", () => {
    expect(Object.keys(HUMAN_ONLY_FIELDS).sort()).toEqual(Object.keys(oracle.humanOnlyFields).sort());
    for (const [verb, fields] of Object.entries(oracle.humanOnlyFields)) expect([...(HUMAN_ONLY_FIELDS as Record<string, readonly string[]>)[verb]!], verb).toEqual(fields);
    expect([...HUMAN_ONLY_VERBS].sort()).toEqual(oracle.humanOnlyVerbs);
    expect(HUMAN_ONLY_VERBS).toHaveLength(oracle.counts.humanOnlyVerbs);
  });

  it("the panel answers through the derived table: a human-only verb is refused to a member, and the tier note rides the refusal", () => {
    // A member is refused a human-only verb; the answer comes from the table this file just proved, so removing the
    // re-export from humanOnly.ts (or pointing permissions.ts back at a hand list) fails here.
    const member = { kind: "user" as const, userId: "u1", name: "member", roles: ["member" as const] };
    expect(permissionRefusal(member, "set-limit", {})?.code).toBe("control-verb-human-only");
    expect(permissionRefusal(member, "requirement-open", { limit: "1000" })?.code).toBe("control-field-human-only");
    // An `any` verb with no human-only field is open to the same member; this is the positive half (a table that
    // refused everything would pass the two assertions above).
    expect(permissionRefusal(member, "requirement-open", { idea: "x" })).toBeNull();
    // The socket tier still distinguishes the two forms of settle-unknown-usage (the predicate reads the payload).
    expect(socketTier("settle-unknown-usage", {})).toBe("token");
  });
});
