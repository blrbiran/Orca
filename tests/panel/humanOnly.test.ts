import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { StartedPanel } from "../../src/panel/server.js";
import { sessionFor } from "./fixtures/auth.js";
import { boot, overSocket, useSocketPanels, workspace } from "./fixtures/socketPanel.js";
import { amountSchema, budgetAmountSchema } from "../../src/control/schema.js";
import { rawAuthorityCommandSchema, spendTokensSchema } from "../../src/control/webProtocol.js";
import { AGENT_AMOUNT_FIELDS, HUMAN_ONLY_FIELDS, HUMAN_ONLY_VERBS, humanOnlyRefusal } from "../../src/panel/humanOnly.js";

const LEAF_KINDS = [z.ZodString, z.ZodNumber, z.ZodBoolean, z.ZodLiteral, z.ZodEnum, z.ZodNativeEnum, z.ZodNull, z.ZodUndefined, z.ZodUnknown, z.ZodAny, z.ZodDate, z.ZodBigInt];

/** Every amountSchema or spend-cap amount field in every raw command payload, as "<verb>:<path>" (spec §5, C19; accounts spec §3.5). */
function amountFields(): string[] {
  const found: string[] = [];
  const walk = (schema: z.ZodTypeAny, verb: string, path: string[]): void => {
    if (schema === amountSchema || schema === budgetAmountSchema || schema === spendTokensSchema) { found.push(`${verb}:${path.join(".")}`); return; }
    if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return walk(schema.unwrap(), verb, path);
    if (schema instanceof z.ZodDefault) return walk(schema._def.innerType, verb, path);
    if (schema instanceof z.ZodEffects) return walk(schema.innerType(), verb, path);
    if (schema instanceof z.ZodLazy) return walk((schema as z.ZodLazy<z.ZodTypeAny>).schema, verb, path);
    if (schema instanceof z.ZodArray) return walk(schema.element, verb, [...path, "[]"]);
    if (schema instanceof z.ZodRecord) return walk(schema.valueSchema, verb, [...path, "{}"]);
    if (schema instanceof z.ZodObject) { for (const [key, child] of Object.entries(schema.shape)) walk(child as z.ZodTypeAny, verb, [...path, key]); return; }
    if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) { for (const option of schema.options as z.ZodTypeAny[]) walk(option, verb, path); return; }
    if (schema instanceof z.ZodIntersection) { walk(schema._def.left, verb, path); walk(schema._def.right, verb, path); return; }
    // A kind this walker does not know could hide an amount; fail rather than skip it silently.
    if (LEAF_KINDS.some((kind) => schema instanceof kind)) return;
    throw new Error(`unhandled zod kind ${schema.constructor.name} at ${verb}:${path.join(".")}`);
  };
  const union = (rawAuthorityCommandSchema as unknown as z.ZodEffects<z.ZodDiscriminatedUnion<"verb", z.ZodObject<{ verb: z.ZodTypeAny } & z.ZodRawShape>[]>>).innerType();
  for (const option of union.options) {
    const verb = (option.shape.verb as z.ZodLiteral<string>).value;
    walk(option.shape.payload as z.ZodTypeAny, verb, []);
  }
  return [...new Set(found)].sort();
}

describe("the human-only surface (spec §5)", () => {
  it("covers every amount a raw command can carry, or lists it with a reason (C19)", () => {
    const fields = amountFields();
    // Non-vacuous: the walk must see the inputs the specs name, the spend cap's amount among them.
    expect(fields).toEqual(expect.arrayContaining(["set-limit:limit", "requirement-open:limit", "proposal-edit:proposedGroupLimit", "set-spend-cap:tokens"]));
    // Accounts spec §3.5: the cap verbs, and the calendar that moves their boundaries, are human-only.
    expect(HUMAN_ONLY_VERBS).toEqual(expect.arrayContaining(["set-limit", "set-spend-cap", "clear-spend-cap", "set-usage-calendar"]));
    const covered = (entry: string): boolean => {
      const [verb, path] = entry.split(":") as [string, string];
      return (HUMAN_ONLY_VERBS as readonly string[]).includes(verb)
        || ((HUMAN_ONLY_FIELDS as Record<string, readonly string[]>)[verb] ?? []).includes(path)
        || Object.hasOwn(AGENT_AMOUNT_FIELDS, entry);
    };
    expect(fields.filter((entry) => !covered(entry))).toEqual([]);
    for (const reason of Object.values(AGENT_AMOUNT_FIELDS)) expect(reason.trim()).not.toBe("");
  });

  it("refuses the verb and the two fields, and nothing else", () => {
    expect(humanOnlyRefusal("set-limit", { limit: {} })?.code).toBe("control-verb-human-only");
    expect(humanOnlyRefusal("requirement-open", { groupId: "g", limit: {} })?.code).toBe("control-field-human-only");
    expect(humanOnlyRefusal("proposal-edit", { proposedGroupLimit: {} })?.code).toBe("control-field-human-only");
    expect(humanOnlyRefusal("requirement-open", { groupId: "g" })).toBe(null);
    expect(humanOnlyRefusal("proposal-edit", { operations: [] })).toBe(null);
    expect(humanOnlyRefusal("confirm", { limit: {} })).toBe(null);
    expect(humanOnlyRefusal("requirement-open", "not an object")).toBe(null);
    // An inherited property is not the payload's own field.
    expect(humanOnlyRefusal("requirement-open", Object.create({ limit: {} }))).toBe(null);
  });
});

useSocketPanels();

const commandIds = (state: string): string[] => {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(join(state, "control.sqlite"), { readOnly: true });
  try { return (db.prepare("SELECT id FROM commands ORDER BY id").all() as Array<{ id: string }>).map((row) => row.id); } finally { db.close(); }
};

// Ruling (human, 2026-12-24, "旧审批流：自动结清旧行并整块删除"; landed-undo spec 2026-12-23, Correction 1): the two commands are gone, with no alias.
describe("the retired answers to a refused decision", () => {
  it.each(["approve", "reject"])("has no route for %s, on the socket or for an owner on the Web, and books nothing", async (action) => {
    const w = await workspace();
    const panel = await boot(w, [], { port: true });
    const route = `/api/control/groups/g/decisions/${action}`;
    const body = { commandId: `ad-${action}`, expectedRevision: 0, payload: { pendingId: "pending-run-x-0" } };
    const socket = await overSocket((panel as StartedPanel).socketPath!, "POST", route, { "x-orca-client": "cli:test" }, body);
    const owner = await (await sessionFor(panel, w.env)).fetch(route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // mutation: put the verb's route back -> 404 with group-not-found's code and a booked command, red
    expect([socket.status, owner.status]).toEqual([404, 404]);
    expect([socket.text, await owner.text()].filter((text) => text.includes("group-not-found"))).toEqual([]);
    expect(commandIds(w.state).filter((id) => id.startsWith("ad-"))).toEqual([]);
  });
});
