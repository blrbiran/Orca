// CLI v2 spec §11 (plan Task 13), reshaped by S1 batch 2c/2f (#644): every control verb the panel knows has a CLI
// spelling, or is named on the explicit escape-hatch-only list -- so a new verb cannot silently miss the CLI, the generated
// references and the MCP tool.
//
// Before 2c this compared REGISTRY's verb rows against VERB_ACCESS, two hand lists. Both are now views of one descriptor
// row, so the old comparison could not fail for the reason it existed. What remains worth defending is the two edges the
// derivation does not close by construction:
//   • a verb in the access table with no REGISTRY row and not on the escape-hatch list (a panel verb nobody can send);
//   • the escape-hatch list itself drifting (hiding a mapped verb, or naming one that is not an access entry).
// The descriptor-row-with-empty-cli case is NOT a criterion here: `verb()` reads the spelling through `cliDataOf`, which
// throws at load time when a row has none (measured: emptying archive-group's `cli` fails module load by name, before any
// test runs). A second check would be a criterion that can never be the thing that fails.
import { describe, expect, it } from "vitest";
import { ESCAPE_HATCH_ONLY, REGISTRY } from "../../src/commands/registry.js";
import { VERB_ACCESS } from "../../src/panel/humanOnly.js";

const mappedVerbs = new Set(REGISTRY.flatMap((def) => (def.mapsTo.kind === "verb" ? [def.mapsTo.verb] : [])));

describe("verb coverage (spec §11)", () => {
  it("every access-classified verb has a CLI row or is escape-hatch only", () => {
    const missing = Object.keys(VERB_ACCESS).filter((verb) => !mappedVerbs.has(verb as never) && !(ESCAPE_HATCH_ONLY as readonly string[]).includes(verb));
    expect(missing).toEqual([]);
  });

  it("the escape-hatch list names only real verbs that have no command (it cannot hide a mapped verb)", () => {
    // Ruling: 「这次批准改写所有必要的判据。」 (session 86352010) -- spec 2026-11-06 soft-mode loop run settlement (d) adds
    // Orca's own panel-class verb settle-approximate-usage, which no command sends.
    expect([...ESCAPE_HATCH_ONLY]).toEqual(["shutdown", "system-debug-open", "settle-approximate-usage"]);
    for (const verb of ESCAPE_HATCH_ONLY) {
      expect(Object.keys(VERB_ACCESS)).toContain(verb);
      expect(mappedVerbs.has(verb as never)).toBe(false);
    }
  });
});
