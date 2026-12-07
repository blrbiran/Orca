#!/usr/bin/env node
// Freezes the three wire-validation structures S1 batch 2d moves (#644).
//
//   node --import tsx scripts/snapshot-verb-schemas.mts > docs/research/evidence/644-verb-schemas.json
//
// 2d's failure mode is not "it does not parse", it is "the panel accepts a command it used to refuse, or refuses one it used
// to accept". The only oracle that can see that is the accepted set itself, so this records, per structure:
//   • the verb members, in order, as data;
//   • for each member of the two authority unions, the target kind and payload schema *name*, because a union arm that
//     keeps its verb but takes a different payload schema validates a different thing.
// It must run before the move.
import { commandVerbSchema, rawAuthorityCommandSchema, effectiveAuthorityCommandSchema } from "../src/control/webProtocol.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

const verbs = commandVerbSchema.options as string[];

/**
 * zod's discriminated union keeps its members in `options`; each member is an object with `verb`, `target` and `payload`.
 * The names are recovered from the shape, not by re-deriving the schema, so a changed schema changes this record.
 */

/**
 * A stable description of a zod schema: its type name plus the shape it validates (sorted keys, and which are optional).
 * The type name alone is useless here -- all 13 target schemas are `object` -- while the key set is exactly what changes
 * when a route accepts a different target or a different payload.
 */
function describe(schema: unknown): string {
  const def = (schema as { _def?: { typeName?: string; shape?: () => Record<string, unknown> } })._def;
  const typeName = def?.typeName ?? "unknown";
  const rawShape = typeof def?.shape === "function" ? def.shape() : def?.shape;
  if (rawShape === undefined) return typeName;
  const shape = rawShape as Record<string, unknown>;
  const keys = Object.keys(shape).sort().map((key) => {
    const inner = (shape[key] as { _def?: { typeName?: string }; isOptional?: () => boolean; safeParse?: (v: unknown) => { success: boolean } }).isOptional?.() === true ? `${key}?` : key;
    return inner;
  });
  return `${typeName}{${keys.join(",")}}`;
}

function unionMembers(schema: unknown): Array<{ verb: string; target: string; payload: string }> {
  const inner = (schema as { _def?: { schema?: unknown; options?: unknown[] } })._def;
  const options = (inner?.options ?? (inner?.schema as { _def?: { options?: unknown[] } } | undefined)?._def?.options ?? []) as Array<{ _def?: { shape?: () => Record<string, unknown> } }>;
  return options.map((option) => {
    const shape = option._def?.shape?.() ?? {};
    const literal = (shape.verb as { _def?: { value?: unknown } } | undefined)?._def?.value;
    return { verb: String(literal), target: describe(shape.target), payload: describe(shape.payload) };
  }).sort((a, b) => a.verb.localeCompare(b.verb));
}


/**
 * The zod schema *names* an arm uses, read from the authored source text of the two unions. The runtime shape (above) says
 * what is validated; the names say which schema validator is wired, and the effective union deliberately swaps four
 * payloads (`importPlan`->`effectiveImportPlan`, etc.). Both are part of "exactly today's members".
 */
const protocolSource = readFileSync(resolve(import.meta.dirname, "..", "src/control/webProtocol.ts"), "utf8");
const NAMED_ARMS = new Map<string, { rawTarget: string; rawPayload: string; effectiveTarget: string; effectivePayload: string }>();
{
  const grab = (start: string, end: string): Array<{ verb: string; target: string; payload: string }> => {
    const block = protocolSource.slice(protocolSource.indexOf(start), protocolSource.indexOf(end, protocolSource.indexOf(start)));
    return [...block.matchAll(/verb:\s*z\.literal\("([a-z0-9-]+)"\)[\s\S]*?target:\s*(\w+),\s*payload:\s*(\w+)/g)]
      .map((match) => ({ verb: match[1]!, target: match[2]!, payload: match[3]! }));
  };
  const raw = grab("const rawAuthorityCommandVariants", "const effectiveAuthorityCommandVariants");
  const effective = grab("const effectiveAuthorityCommandVariants", "const authorityCommandValueSchema");
  for (const arm of raw) {
    const peer = effective.find((entry) => entry.verb === arm.verb);
    NAMED_ARMS.set(arm.verb, { rawTarget: arm.target, rawPayload: arm.payload, effectiveTarget: peer?.target ?? "", effectivePayload: peer?.payload ?? "" });
  }
}
function namesOf(verb: string): { rawTarget: string; rawPayload: string; effectiveTarget: string; effectivePayload: string } {
  return NAMED_ARMS.get(verb) ?? { rawTarget: "", rawPayload: "", effectiveTarget: "", effectivePayload: "" };
}

const snapshot = {
  schema: "orca-verb-schemas-snapshot-v1",
  capturedFrom: "commandVerbSchema + rawAuthorityCommandSchema + effectiveAuthorityCommandSchema, before S1 batch 2d",
  counts: { verbs: verbs.length },
  verbs,
  rawAuthority: unionMembers(rawAuthorityCommandSchema).map((arm) => ({ ...arm, ...namesOf(arm.verb) })),
  effectiveAuthority: unionMembers(effectiveAuthorityCommandSchema).map((arm) => ({ ...arm, ...namesOf(arm.verb) })),
};
const text = JSON.stringify(snapshot, null, 2);
process.stdout.write(`${text}\n`);
process.stderr.write(`verb schemas: ${verbs.length} enum members, ${snapshot.rawAuthority.length} raw arms, ${snapshot.effectiveAuthority.length} effective arms, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}\n`);