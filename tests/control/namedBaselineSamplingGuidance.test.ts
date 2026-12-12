import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildSplitPrompt } from "../../src/control/requirementSplit.js";

it.each([
  { mode: "single", multi: false },
  { mode: "multi", multi: true },
])("puts named baseline sampling guidance before fenced data in $mode mode", ({ multi }) => {
  const overview = { canonicalJson: "{}", hash: "5390000000000000" };
  const prompt = buildSplitPrompt({ document: "Measure the approved baseline.", overview, earlierDrafts: [], multi });
  const fenceAt = prompt.indexOf(`\n\n<<<ORCA-DATA requirement-document ${overview.hash}\n`);
  expect(fenceAt).toBeGreaterThan(0);

  const marker = "- Named baseline sampling";
  const rule = prompt.slice(0, fenceAt).split("\n").find((line) => line.startsWith(marker));
  expect(rule, "missing named baseline sampling instruction before requirement-document").toBeDefined();
  expect(prompt.split(marker)).toHaveLength(2);
  for (const phrase of [
    "benchmark-owned required check only when",
    "explicitly approved by the human before the task",
    "independent provenance",
    "cannot authorize or widen",
    "refer any proposed expansion to the owner",
    "expected SHA-256 from the approved contract",
    "exact command and arguments, cwd, immutable base/tree and setup",
    "exact test file and nested test path",
    "failure fingerprint",
    "at most two full samples",
    "save the receipt in the attempt's verification evidence",
    "ordinary criterion for all other measurements",
  ]) {
    expect(rule).toContain(phrase);
  }
});

it("documents the qualified named baseline sampling argv and where to find its receipt", () => {
  const cli = readFileSync(new URL("../../docs/cli.md", import.meta.url), "utf8");
  // Hand-written prose lives outside the generated commands block (drift.test.ts owns that block byte for byte);
  // find the subsection after the closing marker and stop at the next heading of any level.
  const afterMarkers = cli.split(/^<!-- \/generated:commands -->\n/m)[1];
  const subsection = afterMarkers?.split(/^#### Named baseline sampling\n/m)[1]?.split(/^#{1,6} /m)[0];
  const command = subsection?.match(/^```sh\n(node [^\n]+)\n```$/m)?.[1];
  expect(command, "missing named baseline sampling shell example after the generated commands block").toBeDefined();

  // The example uses only bare words and double-quoted variable references, with no embedded spaces.
  const words = command?.split(/[ \t]+/) ?? [];
  for (const word of words) expect(word).toMatch(/^(?:[\w./-]+|"\$[A-Z_][A-Z_0-9]*")$/);
  expect(words.map((word) => word.replace(/^"|"$/g, ""))).toEqual([
    "node", "test/named-baseline-sampling.mjs", "--declaration", "$APPROVED_DECLARATION", "--sha256", "$APPROVED_SHA256",
  ]);
  for (const phrase of [
    "Human owners approve the fixture and declaration",
    "Set `APPROVED_DECLARATION` and `APPROVED_SHA256` from the approved contract",
    "expected SHA-256 of the declaration's exact bytes",
    "`tests/control/fixtures/named-baseline-sampling/namedBaselineSampling.mjs`",
    "`test/named-baseline-sampling.mjs` in the target worktree",
    "`ORCA_NAMED_BASELINE_V1` receipt in the passed check's evidence in `attempts/1/verify.json`",
  ]) {
    expect(subsection).toContain(phrase);
  }
});
