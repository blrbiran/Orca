import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";

// #644 R9-8: the suite's git spawns must not pay the xcrun shim (18 ms vs 5 ms each), and must still run the very
// binary the shim would have run, so no criterion sees a different git.
describe.runIf(process.platform === "darwin")("direct git in test processes", () => {
  it("resolves git on PATH to xcrun's git, not the /usr/bin shim", () => {
    const resolved = realpathSync(execFileSync("/usr/bin/which", ["git"], { encoding: "utf8" }).trim());
    expect(resolved).not.toBe("/usr/bin/git");
    expect(resolved).toBe(realpathSync(execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" }).trim()));
  });
});
