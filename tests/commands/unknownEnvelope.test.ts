// #663: `--json` promises exactly one envelope line. An unknown command or a typo'd domain was the one path that
// printed nothing on stdout (only a human line on stderr), so a caller's `JSON.parse(stdout)` crashed instead of
// reading a structured refusal. The envelope now answers that path too; the human text is unchanged without --json.
import { describe, expect, it } from "vitest";
import { main } from "../../src/cli.js";
import { captureStreams } from "../scheduler/sandbox.js";

const parsed = (stdout: string) => JSON.parse(stdout.trim());

describe("#663: an unknown command answers with the one-line envelope under --json", () => {
  it.each([
    [["nope", "--json"]],
    [["--json", "nope"]],
    [["grp", "list", "--json"]],
    [["--json", "grp", "list"]],
  ])("one envelope line, exit 1: %j", async (argv) => {
    const { result, stdout } = await captureStreams(() => main(argv));
    expect(result).toBe(1);
    const lines = stdout.split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(parsed(lines[0]!)).toMatchObject({
      schema: "orca-cli-response-v1", status: 0,
      body: { error: { code: "control-cli-argument-invalid" } },
    });
  });

  it("keeps the human text on stderr, and prints nothing on stdout, without --json", async () => {
    const { result, stdout, stderr } = await captureStreams(() => main(["nope"]));
    expect(result).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("unknown command");
  });

  it("a word far from every command, and a bare --json run, still answer one envelope", async () => {
    for (const argv of [["zzzzzzzzzzzz", "--json"], ["--json"]]) {
      const { result, stdout } = await captureStreams(() => main(argv));
      expect(result, JSON.stringify(argv)).toBe(1);
      const lines = stdout.split("\n").filter((line) => line.length > 0);
      expect(lines, JSON.stringify(argv)).toHaveLength(1);
      expect(parsed(lines[0]!).body.error.code).toBe("control-cli-argument-invalid");
    }
    // Without --json both keep the human page and its exit code.
    const bare = await captureStreams(() => main([]));
    expect([bare.result, bare.stdout]).toEqual([1, ""]);
    expect(bare.stderr).toContain("usage: orca");
  });
});