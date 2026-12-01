// #539 Revision 4: `orca task accept-attempt --accept-red <check>` (repeatable) carries the named checks in the command's
// payload; without it the payload is the bytes it was before (taskId, runId, note).
import { describe, expect, it } from "vitest";
import { parseArgs } from "../../src/commands/parse.js";
import { REGISTRY } from "../../src/commands/registry.js";

const def = REGISTRY.find((entry) => entry.domain === "task" && entry.action === "accept-attempt")!;
const payloadOf = (argv: string[]) => {
  const args = parseArgs(def, ["g", "a", ...argv]);
  return (def.mapsTo as unknown as { payload: (c: unknown) => unknown }).payload({ args, ids: { group: "g", task: "a" } });
};

describe("accept-attempt --accept-red (#539)", () => {
  it("carries every named check, in order", () => {
    // mutation: drop acceptRed from the payload -> red
    expect(payloadOf(["--run", "r1", "--note", "flaky", "--accept-red", "npm test", "--accept-red", "npm run e2e"]))
      .toEqual({ taskId: "a", runId: "r1", note: "flaky", acceptRed: ["npm test", "npm run e2e"] });
  });
  it("without the flag the payload keeps its bytes", () => {
    expect(JSON.stringify(payloadOf(["--run", "r1", "--note", "flaky"]))).toBe('{"taskId":"a","runId":"r1","note":"flaky"}');
  });
});
