// Tester #590 (product half): the panel started a chain through node_modules/.bin/tsx, whose shebang needs `node` on
// PATH; under launchd with an nvm-only node that is chain-start-failed. The default launcher is this process's node.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chainLauncher } from "../../src/panel/chains.js";

describe("the chain supervisor launcher (#590)", () => {
  it("runs tsx's CLI with this process's own node, not the PATH-dependent shim", () => {
    const [command, prefix] = chainLauncher(undefined);
    // mutation: go back to node_modules/.bin/tsx -> red
    expect(command).toBe(process.execPath);
    expect(prefix).toHaveLength(1);
    expect(prefix[0]).toMatch(/node_modules\/tsx\/dist\/cli\.mjs$/);
    expect(existsSync(prefix[0]!)).toBe(true);
  });
  it("a test's override binary is used as given", () => {
    expect(chainLauncher("/x/fake-tsx")).toEqual(["/x/fake-tsx", []]);
  });
});
