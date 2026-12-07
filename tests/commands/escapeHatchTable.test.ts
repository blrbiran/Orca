import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { OPERATIONS } from "../../src/panel/operations.js";

/**
 * S1 batch 2f (#644): the escape-hatch reference's route table is generated from the operation descriptor
 * (`scripts/gen-escape-hatch-table.mts`), and this file is the equivalence proof against the 99 rows that were typed by
 * hand, frozen before the move (`docs/research/evidence/644-escape-hatch-routes.json`).
 *
 * Why it matters: the file is the sixth copy of the route list (the independent review's C1), and `tests/commands/drift.test.ts`
 * used to assert it was *hand-written*. The prose above the table stays hand-owned -- it explains the escape hatch -- so
 * the criterion is about the table block only: every frozen row is present, in order, with the same payload, and every
 * descriptor route is covered or named as missing a payload example.
 */
const ROOT = resolve(import.meta.dirname, "..", "..");
const file = readFileSync(resolve(ROOT, "skills/orca-control/references/escape-hatch.md"), "utf8");
const frozen = JSON.parse(readFileSync(resolve(ROOT, "docs/research/evidence/644-escape-hatch-routes.json"), "utf8")) as {
  counts: { rows: number };
  rows: Array<{ verb: string; route: string; payload: string }>;
};

const BEGIN = "<!-- generated:routes -->";
const END = "<!-- /generated:routes -->";
const block = (() => {
  const begin = file.indexOf(BEGIN);
  const end = file.indexOf(END);
  expect(begin, `${BEGIN} is present`).toBeGreaterThan(-1);
  expect(end, `${END} follows ${BEGIN}`).toBeGreaterThan(begin);
  return file.slice(begin, end);
})();
const rows = block.split("\n").filter((line) => line.startsWith("| `POST"));

describe("the escape-hatch route table is the descriptor's view (#644 S1 batch 2f)", () => {
  it("carries exactly the frozen rows, in the frozen order, byte for byte", () => {
    const expected = frozen.rows.map((row) => `| \`POST ${row.route}\` | ${row.verb} | ${row.payload} |`);
    expect(rows).toEqual(expected);
    expect(rows).toHaveLength(frozen.counts.rows);
  });

  it("covers every descriptor route: each generated row names a route the descriptor really serves", () => {
    const served = new Set(OPERATIONS.rows.flatMap((row) => row.routes.map((route) => `${row.verb} ${route.path}`)));
    // `<groupId>` in the reference is the descriptor's `:groupId`, and the reference drops the /api/control/ prefix.
    const descriptorKey = (verb: string, route: string): string => `${verb} /api/control/${route.replace(/<([^>]+)>/g, ":$1")}`;
    for (const row of frozen.rows) expect(served.has(descriptorKey(row.verb, row.route)), `${row.verb} ${row.route}`).toBe(true);
  });

  it("a route the descriptor serves but the table does not list cannot slip in silently: the two sets differ by exactly the known gap", () => {
    // Measured at the 2f capture: apply-agent-update has a descriptor route and no hand payload example (it is operator-
    // scoped and reached by `orca agent apply-update`), so it is the one known difference. A new one makes this fail.
    const served = OPERATIONS.rows.flatMap((row) => row.routes.map((route) => `${row.verb} /api/control/${route.path.split("/").slice(3).join("/")}`));
    const listed = new Set(frozen.rows.map((row) => `${row.verb} /api/control/${row.route.replace(/<([^>]+)>/g, ":$1")}`));
    expect(served.filter((key) => !listed.has(key)).sort()).toEqual(["apply-agent-update /api/control/operator/apply-agent-update"]);
  });
});
