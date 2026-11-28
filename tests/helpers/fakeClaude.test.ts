import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { fakeClaude, type FakeClaude } from "./fakeClaude.js";

// #590 root B: the fake claude is a shell wrapper. It used to `exec node`, so a PATH filter that removes every
// directory holding a real `claude` (and therefore the node beside it) made the fake fail with "node: not found".
// The wrapper now names process.execPath, so the fake starts regardless of PATH.
describe("the fake claude launcher (#590 root B)", () => {
  let f: FakeClaude | undefined;
  afterEach(async () => { await f?.teardown(); f = undefined; });

  it("runs when PATH has no node", async () => {
    f = await fakeClaude();
    const { stdout } = await promisify(execFile)(f.claude, [], { env: f.env({ PATH: "/usr/bin:/bin" }) });
    expect(stdout).toContain('"type":"result"');
  });
});
