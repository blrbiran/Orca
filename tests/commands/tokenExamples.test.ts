// Tester #609: 9 verbs across 12 reference examples are shown to a person as the thing to type, and every one of them
// is `access: "token"` — copying the line gets `control-person-token-required: … resend it with --as-person`. The
// regeneration path (generate.ts) copies `def.examples` verbatim, and `group brief` builds its own answer command by
// hand, so both have to carry the flag for the example to be runnable as printed.
import { describe, expect, it } from "vitest";
import { REGISTRY } from "../../src/commands/registry.js";

describe("person-token command examples are copyable (#609)", () => {
  it("every example on a token-access command carries --as-person", () => {
    const missing = REGISTRY.filter((def) => def.access === "token")
      .flatMap((def) => def.examples
        .filter((example) => !example.includes("--as-person"))
        .map((example) => `${def.domain} ${def.action ?? ""}: ${example}`));
    expect(missing, "an example a person is told to type but which is refused without --as-person").toEqual([]);
  });
});