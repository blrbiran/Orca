import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { OperationCliSpelling } from "../../src/panel/operations.js";
import { OPERATIONS } from "../../src/panel/operations.js";
import { REGISTRY } from "../../src/commands/registry.js";

/**
 * S1 batch 2c (#644): the CLI spelling of every verb lives in the operation descriptor, and this file proves it against a
 * snapshot of the full `REGISTRY` rows taken while the 126 hand rows still existed
 * (`docs/research/evidence/644-cli-registry.json`, `scripts/snapshot-cli-registry.mts`).
 *
 * Why a full-`REGISTRY` snapshot: the older surface snapshot carries only domain/action/verb/access/raw/hidden, so it
 * cannot see `repeatable`, `humanOnly`, `variadic`, the exit-code table or the positional text. A generated row that
 * dropped `--accept`'s `repeatable` would print the same route, parse the same argv for the first value, and pass every
 * other criterion; only this file catches it.
 *
 * Behaviour is out of scope here by design (it does not move in 2c): the snapshot records only *which* behaviour fields
 * exist, by identity kind, never their source text (source text is not stable across transforms).
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-cli-registry.json"), "utf8")) as {
  counts: { rows: number };
  rows: Array<{
    key: string; verb: string; domain: string; action: string; summary: string;
    hidden: true | null; raw: true | null; answersUnmounted: true | null; exitCodes: Record<string, string> | null;
    positionals: Array<{ name: string; summary: string; required: boolean; variadic?: true; isProject?: true }>;
    flags: Array<{ name: string; type: string; summary: string; required?: true; repeatable?: true; humanOnly?: true }>;
    access: string; examples: string[]; requiresIfRevision: boolean;
    hasPayload: boolean; hasRoute: boolean; hasScopeId: boolean; hasConflictDocument: boolean;
    scope: string; hasHint: boolean; hasNext: boolean; hasFormatWith: boolean; hasJsonBody: boolean;
  }>;
};

/** The descriptor's cli row, in the oracle's shape (so a difference names a field, not a serialization). */
function descriptorRow(spelling: OperationCliSpelling, verb: string): (typeof oracle.rows)[number] {
  const def = REGISTRY.find((row) => row.mapsTo.kind === "verb" && row.mapsTo.verb === verb && row.domain === spelling.domain && row.action === spelling.action);
  return {
    key: `${spelling.domain} ${spelling.action}`,
    verb,
    domain: spelling.domain,
    action: spelling.action,
    summary: spelling.summary,
    hidden: spelling.hidden === true ? true : null,
    raw: spelling.raw === true ? true : null,
    answersUnmounted: spelling.answersUnmounted === true ? true : null,
    exitCodes: spelling.exitCodes ?? null,
    positionals: spelling.positionals.map((p) => ({ ...p })),
    flags: spelling.flags.map((f) => ({ ...f })),
    access: spelling.access!,
    examples: [...spelling.examples],
    requiresIfRevision: spelling.requiresIfRevision === true,
    // The behaviour fields stay in REGISTRY in 2c; the descriptor records the same presence so a later batch that moves
    // them is proved against today's row rather than a hand copy.
    hasPayload: typeof (def?.mapsTo as { payload?: unknown } | undefined)?.payload === "function",
    hasRoute: typeof (def?.mapsTo as { route?: unknown } | undefined)?.route === "function",
    hasScopeId: typeof (def?.mapsTo as { scopeId?: unknown } | undefined)?.scopeId === "function",
    hasConflictDocument: typeof (def?.mapsTo as { conflictDocument?: unknown } | undefined)?.conflictDocument === "function",
    scope: typeof (def?.mapsTo as { scope?: unknown } | undefined)?.scope === "function" ? "function" : String((def?.mapsTo as { scope?: unknown } | undefined)?.scope),
    hasHint: typeof def?.hint === "function",
    hasNext: typeof def?.next === "function",
    hasFormatWith: typeof def?.formatWith === "function",
    hasJsonBody: typeof def?.jsonBody === "function",
  };
}

const descriptorByKey = new Map<string, (typeof oracle.rows)[number]>();
for (const row of OPERATIONS.rows) for (const spelling of row.cli) descriptorByKey.set(`${spelling.domain} ${spelling.action}`, descriptorRow(spelling, row.verb));

describe("the descriptor carries every CLI spelling the hand REGISTRY carried (#644 S1 batch 2c)", () => {
  it("has exactly the oracle's rows, by key", () => {
    expect([...descriptorByKey.keys()].sort()).toEqual(oracle.rows.map((row) => row.key).sort());
    expect(descriptorByKey.size).toBe(oracle.counts.rows);
  });

  it("每个字段逐行相等（positionals、flags 含 repeatable/humanOnly/variadic/isProject、exitCodes、scope 种类）", () => {
    for (const expected of oracle.rows) {
      const got = descriptorByKey.get(expected.key);
      expect(got, expected.key).toBeDefined();
      // Compare field by field so a failure names the field: a whole-row toEqual prints a 20-field diff.
      for (const field of ["verb", "domain", "action", "summary", "hidden", "raw", "answersUnmounted", "exitCodes", "positionals", "flags", "access", "examples", "requiresIfRevision", "hasPayload", "hasRoute", "hasScopeId", "hasConflictDocument", "scope", "hasHint", "hasNext", "hasFormatWith", "hasJsonBody"] as const) {
        // #543 changes help, not the spelling or route. Keep the historical snapshot intact.
        const value = expected.key === "group recheck" && field === "summary"
          ? "run failed acceptance again on the same tip or delivered commit"
          // Spec 2026-12-23 (one reader): the help says which groups the reviewer still judges.
          : expected.key === "project set-criteria-review" && field === "summary"
          ? "whether Orca's reviewer judges a flagged test change before a person sees it, in a group without a requirement review (a requirement review reads its group's test changes itself)"
          // Spec 2026-12-23 (group dead ends, D4): the help says a partial handoff stop is lifted too, and what comes next.
          : expected.key === "group resume-handoff" && field === "summary"
          ? "resume after a finished handoff stop (a partial one too: a task it left nothing to continue from is then retried with `orca task retry`); --continue <task> continues that task from its checkpoint"
          // #772 corrects the default the help states (the code's own constant); every other flag is compared as it was.
          : expected.key === "orchestration set" && field === "flags"
            ? JSON.parse(JSON.stringify(expected[field]).replace("(default 200000; a person's setting)", "(default 1000000; a person's setting)"))
          // Spec 2026-12-23 group dead ends D3: every single call can be settled, blocked or closed by a stop.
          : expected.key === "recovery retry" && field === "flags"
            ? JSON.parse(JSON.stringify(expected[field]).replace("(a requirement, estimate or flow call)", "(a requirement, review, goal judge, quota probe or flow call, blocked or closed by a stop)")
              .replace("a requirement or estimate call's charge above 250,000 tokens needs one", "outside a flow a charge above 250,000 tokens needs one")) : expected[field];
        expect(got![field], `${expected.key}.${field}`).toEqual(value);
      }
    }
  });

  it("保留 repeatable / humanOnly / variadic 这些【判据看不到就会丢】的标记，逐个点名", () => {
    // The oracle is the 126 verb-mapping rows only. `isProject` (project show) and the exit-code tables (control,
    // dev) live on read and local rows, which 2c does not move, so their absence here is correct, not missing data.
    const counted = (select: (row: (typeof oracle.rows)[number]) => number): number => oracle.rows.reduce((n, row) => n + select(row), 0);
    // 31 at capture; +2 on 2026-12-18 (#670: orchestration set --orphan-hold / --orphan-unhold, appended to the oracle).
    expect(counted((row) => row.flags.filter((f) => f.repeatable).length)).toBe(33);
    expect(counted((row) => row.flags.filter((f) => f.humanOnly).length)).toBe(6);
    expect(counted((row) => row.positionals.filter((p) => p.variadic).length)).toBe(2);
    // Spot-check the shapes: a repeatable flag, a human-only flag, a variadic positional.
    expect(oracle.rows.find((row) => row.key === "agent apply-update")!.flags.find((f) => f.name === "accept")!.repeatable).toBe(true);
    expect(oracle.rows.find((row) => row.key === "requirement open")!.flags.find((f) => f.name === "limit")!.humanOnly).toBe(true);
    expect(oracle.rows.find((row) => row.key === "check reset")!.positionals.some((p) => p.variadic)).toBe(true);
  });
});
