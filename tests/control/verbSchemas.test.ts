import { describe as suite, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commandVerbSchema, rawAuthorityCommandSchema, effectiveAuthorityCommandSchema } from "../../src/control/webProtocol.js";

/**
 * S1 batch 2d (#644): the wire-validation structures keep exactly today's accepted set, against a frozen snapshot taken
 * before the move (`docs/research/evidence/644-verb-schemas.json`).
 *
 * The failure this guards is not "it does not parse"; it is "the panel accepts a command it used to refuse, or refuses one
 * it used to accept". So the comparison is the member list, the arm's target and payload **shape**, and — separately — the
 * zod schema **name** an arm wires (the effective union deliberately swaps four payloads for their `effective*` twins).
 * A shape-only check would miss that swap; a name-only check would miss a schema whose fields changed.
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-verb-schemas.json"), "utf8")) as {
  verbs: string[];
  rawAuthority: Array<{ verb: string; target: string; payload: string; rawTarget: string; rawPayload: string }>;
  effectiveAuthority: Array<{ verb: string; target: string; payload: string; effectiveTarget: string; effectivePayload: string }>;
};

function shapeOf(schema: unknown): string {
  const def = (schema as { _def?: { typeName?: string; shape?: () => Record<string, unknown> } })._def;
  const typeName = def?.typeName ?? "unknown";
  const rawShape = typeof def?.shape === "function" ? def.shape() : def?.shape;
  if (rawShape === undefined) return typeName;
  const shape = rawShape as Record<string, unknown>;
  // Optional keys carry `?`, exactly as the snapshot records them: an arm whose field became optional validates a wider
  // input than before, which is the change this criterion exists to see.
  const keys = Object.keys(shape).sort().map((key) => ((shape[key] as { isOptional?: () => boolean }).isOptional?.() === true ? `${key}?` : key));
  return `${typeName}{${keys.join(",")}}`;
}

function unionMembers(schema: unknown): Array<{ verb: string; target: string; payload: string }> {
  const def = (schema as { _def?: { options?: unknown[]; schema?: { _def?: { options?: unknown[] } } } })._def;
  const inner = def?.options === undefined ? def?.schema?._def : def;
  const options = (inner?.options ?? []) as Array<{ _def?: { shape?: unknown } }>;
  return options.map((option) => {
    const raw = option._def?.shape;
    const shape = (typeof raw === "function" ? (raw as () => Record<string, unknown>)() : raw ?? {}) as Record<string, unknown>;
    const verb = (shape.verb as { _def?: { value?: unknown } } | undefined)?._def?.value;
    return { verb: String(verb), target: shapeOf(shape.target), payload: shapeOf(shape.payload) };
  }).sort((a, b) => a.verb.localeCompare(b.verb));
}

/** The zod schema names an arm wires, read from the authored source, exactly as the snapshot recorded them. */
function namedArms(): Map<string, { rawTarget: string; rawPayload: string; effectiveTarget: string; effectivePayload: string }> {
  const source = readFileSync(resolve(import.meta.dirname, "../../src/control/webProtocol.ts"), "utf8");
  const grab = (start: string, end: string): Array<{ verb: string; target: string; payload: string }> => {
    const from = source.indexOf(start);
    const block = source.slice(from, source.indexOf(end, from));
    return [...block.matchAll(/verb:\s*z\.literal\("([a-z0-9-]+)"\)[\s\S]*?target:\s*(\w+),\s*payload:\s*(\w+)/g)]
      .map((match) => ({ verb: match[1]!, target: match[2]!, payload: match[3]! }));
  };
  const raw = grab("const rawAuthorityCommandVariants", "const effectiveAuthorityCommandVariants");
  const effective = grab("const effectiveAuthorityCommandVariants", "const authorityCommandValueSchema");
  const out = new Map<string, { rawTarget: string; rawPayload: string; effectiveTarget: string; effectivePayload: string }>();
  for (const arm of raw) {
    const peer = effective.find((entry) => entry.verb === arm.verb);
    out.set(arm.verb, { rawTarget: arm.target, rawPayload: arm.payload, effectiveTarget: peer?.target ?? "", effectivePayload: peer?.payload ?? "" });
  }
  return out;
}

suite("the verb enum and the two authority unions keep today's accepted set (#644 S1 batch 2d)", () => {
  it("the enum has exactly the frozen members, and nothing else", () => {
    expect((commandVerbSchema.options as string[]).slice().sort()).toEqual(oracle.verbs.slice().sort());
    expect(commandVerbSchema.options).toHaveLength(oracle.verbs.length);
  });

  it("the raw union has one arm per frozen verb, with the same target and payload shape", () => {
    expect(unionMembers(rawAuthorityCommandSchema)).toEqual(oracle.rawAuthority.map(({ verb, target, payload }) => ({ verb, target, payload })));
  });

  it("the effective union has one arm per frozen verb, with the same target and payload shape", () => {
    expect(unionMembers(effectiveAuthorityCommandSchema)).toEqual(oracle.effectiveAuthority.map(({ verb, target, payload }) => ({ verb, target, payload })));
  });

  it("each arm still wires the same zod schema by name -- the effective union's four swaps included", () => {
    const live = namedArms();
    for (const arm of oracle.rawAuthority) {
      const found = live.get(arm.verb);
      expect(found, arm.verb).toBeDefined();
      expect(found!.rawTarget).toBe(arm.rawTarget);
      expect(found!.rawPayload).toBe(arm.rawPayload);
    }
    for (const arm of oracle.effectiveAuthority) {
      const found = live.get(arm.verb);
      expect(found!.effectiveTarget).toBe(arm.effectiveTarget);
      expect(found!.effectivePayload).toBe(arm.effectivePayload);
    }
    // The four swaps are the reason a name check exists at all; if they ever vanish the oracle should too.
    const swapped = oracle.rawAuthority.filter((arm) => arm.rawPayload !== oracle.effectiveAuthority.find((e) => e.verb === arm.verb)!.effectivePayload);
    expect(swapped.map((arm) => arm.verb).sort()).toEqual(["handoff-stop", "import-plan", "proposal-edit", "requirement-open"]);
  });

  it("the three escape-hatch verbs are enum members with no route arm, as before", () => {
    expect((commandVerbSchema.options as string[])).toEqual(expect.arrayContaining(["shutdown", "system-debug-open", "settle-approximate-usage"]));
  });
});