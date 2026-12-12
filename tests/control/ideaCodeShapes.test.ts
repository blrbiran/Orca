import { describe, expect, it } from "vitest";
import { blocksAcceptance } from "../../src/shared/ideaShapeBlocking.js";
import { compareIdeaCodeShapes, ideaShapeLine, reviewIdeaCodeShapes, type IdeaShapeFinding } from "../../src/control/ideaCodeShapes.js";

const check = (idea: string, statement: string, criterion?: string) => compareIdeaCodeShapes(idea, {
  statement, acceptanceCriteria: criterion === undefined ? [] : [{ id: "AC1", text: criterion }],
});
const original = "`staleIds(issues, { now, staleAfterDays })`";

describe("quoted API shapes at requirement acceptance", () => {
  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("reports the quoted shape and the AC that flattened it", () => {
    expect(check(original, "Return stale IDs.", "`export function staleIds(issues, now, days)`")).toEqual([{
      kind: "changed", key: "staleIds", expected: ["staleIds(issues, { now, staleAfterDays })"],
      found: [{ location: "AC1", signature: "staleIds(issues, now, days)" }],
    }]);
  });

  it("shows the different positional form as an advisory rather than claiming none was found", () => {
    const [finding] = check(original, "`staleIds(issues, now, days)` returns the stale IDs.");
    expect(finding?.kind).toBe("unstated");
    expect(ideaShapeLine(finding!)).toMatch(/Possible signature change.*staleIds\(issues, \{ now, staleAfterDays \}\).*statement has "staleIds\(issues, now, days\)"/);
  });

  it.each([
    ["plain call", original, "Call staleIds(issues, options).", undefined, ["unstated"]],
    ["rejected positional call", original, "Reject `staleIds(issues, now, days)`.", undefined, ["unstated"]],
    ["negated declaration", original, "Do not export `function staleIds(issues, now, days)`.", undefined, ["unstated"]],
    ["trailing negation", original, "`function staleIds(issues, now, days)` must not be exposed.", undefined, ["unstated"]],
    ["nested assertion call", original, "`assert.throws(() => staleIds(issues, now, days))`", undefined, ["unstated"]],
    ["nested function expression", original, "`assert.throws(function staleIds(issues, now, days) {})`", undefined, ["unstated"]],
    ["blockquoted shell fence", original, "> ```sh\n> function staleIds(issues, now, days)\n> ```", undefined, ["unstated"]],
    ["blockquoted shell idea", "> ```sh\n> `staleIds(issues, {now})`\n> ```", "`function staleIds(issues, now, days)`", undefined, []],
    ["original omission", original, "`staleIds` returns sorted IDs.", undefined, ["unstated"]],
    ["zero arguments", original, "`staleIds()` throws.", undefined, ["unstated"]],
    ["literal arguments", original, "`staleIds(issues, 30)` throws.", undefined, ["unstated"]],
    ["mixed calls", original, "`staleIds(issues, now, days)`", original, ["mixed"]],
    ["migration", "Replace `f(a,b)` with `f({a,b})`.", "Export the replacement.", "`f({a,b})`", []],
    ["unary example", "```ts\nconsole.log(msg)\n```", "`console.log(a,b)`", undefined, []],
    ["object value example", "`count(a, {now: 30})`", "`count(a, b)`", undefined, []],
    ["literal example", "`count(a, 3)`", "`count(a, {b})`", undefined, []],
    ["prose", "Export f(a,{b}).", "`f(a,b)`", undefined, []],
    ["other language", "```sh\nf(a,{b})\n```", "`f(a,b)`", undefined, []],
    ["array literal arguments", original, "`staleIds(issues, [true, false])` throws.", undefined, ["unstated"]],
    ["quoted message in code", original, '`assert.equal(message, "staleIds(issues, now, days)")`', undefined, ["unstated"]],
    ["commented example in code", original, "```ts\n// staleIds(issues, now, days)\n```", undefined, ["unstated"]],
    ["spaced receiver", "`api.map(a,{b})`", "`other . api.map(a,b)`", undefined, ["not-mentioned"]],
    ["other receiver", "`api.map(a,{b})`", "`other.map(a,b)`", undefined, ["not-mentioned"]],
    ["English word", "`map(a,{b})`", "Read the map.", undefined, ["not-mentioned"]],
    ["statement only", original, original, undefined, ["statement-only"]],
    ["object key order", original, "Return stale IDs.", "`staleIds(rows, { staleAfterDays, now })`", []],
    ["typed positional", "`f(items, opts: {now: Date})`", "Use an options value.", "`f(rows, config)`", []],
    ["types and trailing commas", "```ts\nfunction $get<T>(fn: (x: T) => Pair<T, string>, {now: date = Date.now()},) {}\n```", "Exists.", "`$get(cb, {now})`", []],
  ] as const)("allows %s", (_case, idea, statement, criterion, kinds) => {
    expect(check(idea, statement, criterion).map((finding) => finding.kind)).toEqual(kinds);
  });

  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("detects a positional change to a nested typed signature with a trailing comma and a dollar-prefixed name", () => {
    const idea = "```ts\nfunction $get<T>(fn: (x: T) => Pair<T, string>, {now: date = Date.now()},) {}\n```";
    expect(check(idea, "`function $get(fn, now)`")[0]).toMatchObject({ kind: "changed", key: "$get" });
  });

  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("compares destructured object keys", () => {
    expect(check(original, "`function staleIds(rows, { now })`")[0]?.kind).toBe("changed");
  });

  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("reports eligible shapes in a supported fence", () => {
    expect(check("```typescript\nfunction f(a, {b}) {}\n```", "`function f(a,b)`")[0]?.kind).toBe("changed");
  });

  it("reports the number of distinct shapes beyond the cap", () => {
    const idea = Array.from({ length: 33 }, (_, i) => `\`f${i}(one,two)\``).join(" ");
    expect(check(idea, "Nothing named.").at(-1)).toMatchObject({ kind: "limit", skipped: 1 });
  });
});

// #640 disposition (2026-12-12): ordinary quoted examples stay advisory; an explicit export omitted from the agreement
// requires confirmation. One predicate decides, so the server, CLI and Web cannot disagree.
describe("the shape acceptance predicate (#640)", () => {
  const finding = (kind: IdeaShapeFinding["kind"], extra: Partial<IdeaShapeFinding> = {}): IdeaShapeFinding =>
    ({ kind, key: "f", expected: ["f(a,{b})"], found: [], ...extra });

  it.each([
    ["changed", {}, true],
    ["unstated", {}, false],
    ["unstated", { affirmedExport: true as const }, true],
    ["mixed", { affirmedExport: true as const }, false],
    ["not-mentioned", { affirmedExport: true as const }, false],
    ["statement-only", {}, false],
    ["limit", {}, false],
  ] as const)("treats %s (%j) as blocking=%s", (kind, extra, blocking) => {
    expect(blocksAcceptance(finding(kind, extra))).toBe(blocking);
  });
});

describe("explicit exports in the idea (#640)", () => {
  const bullet = (path: string, signature: string): string => `- \`${path}\` exports \`${signature}\``;

  it("marks the tester's quoted-path bullet omitted from a prose-only agreement", () => {
    const [finding] = check(bullet("src/aging/policy.js", "staleIds(issues, { now, staleAfterDays })"), "`staleIds` returns the stale IDs.");
    expect(finding).toMatchObject({ kind: "unstated", key: "staleIds", found: [], affirmedExport: true });
    expect(blocksAcceptance(finding!)).toBe(true);
    // The receipt names an omission, never an established alternate signature.
    expect(ideaShapeLine(finding!)).toContain("does not restate the exported signature for staleIds");
    expect(ideaShapeLine(finding!)).toContain("No alternate signature is established");
  });

  it("marks a quoted declaration omitted from a prose-only agreement", () => {
    const [finding] = check("```ts\nfunction staleIds(issues, { now, staleAfterDays }) {}\n```", "`staleIds` returns the stale IDs.");
    expect(finding).toMatchObject({ kind: "unstated", key: "staleIds", affirmedExport: true });
  });

  it("marks a different form in the agreement as blocking without implying the idea was established", () => {
    const [finding] = check(bullet("src/aging/policy.js", "staleIds(issues, { now, staleAfterDays })"), "The statement writes `staleIds(issues, now, days)`.");
    expect(finding).toMatchObject({ kind: "unstated", key: "staleIds", affirmedExport: true,
      found: [{ location: "statement", signature: "staleIds(issues, now, days)" }] });
    expect(ideaShapeLine(finding!)).toContain("Possible signature change for staleIds");
  });

  // `Exports \`f(...)\`` without a source path is the long-standing ordinary example (the original #640 prose fixture).
  it("keeps an ordinary quoted example advisory", () => {
    const [finding] = check("Exports `staleIds(issues, { now, staleAfterDays })`.", "`staleIds` returns the stale IDs.");
    expect(finding).toMatchObject({ kind: "unstated" });
    expect(finding!.affirmedExport).toBeUndefined();
    expect(blocksAcceptance(finding!)).toBe(false);
  });

  it.each([
    ["a negative bullet", bullet("src/x.js", "staleIds(issues, { now })").replace("` exports", "` does not export")],
    ["an example bullet", bullet("src/x.js", "staleIds(issues, { now })").replace("- ", "- for example, ")],
    ["a negated declaration", "Do not export `function staleIds(issues, { now }) {}`"],
    ["an example declaration", "For example: `function staleIds(issues, { now }) {}`"],
    ["a call example", "Call `staleIds(issues, { now })` once."],
  ])("keeps %s advisory", (_case, idea) => {
    const [finding] = check(idea, "`staleIds` returns the stale IDs.");
    expect(finding?.kind).toBe("unstated");
    expect(finding?.affirmedExport).toBeUndefined();
    expect(blocksAcceptance(finding!)).toBe(false);
  });

  it("recognizes an explicit repeat of a previously quoted example", () => {
    const idea = `${original} is used below.\n${bullet("src/x.js", "staleIds(issues, { now, staleAfterDays })")}`;
    expect(check(idea, "`staleIds` returns IDs.")[0]?.affirmedExport).toBe(true);
  });

  it.each([
    bullet("src/x.js", "staleIds(issues, { now })") + " only in this example.",
    bullet("src/x.js", "assert.throws(() => staleIds(issues, { now }))"),
  ])("does not promote a qualified export or nested call in %s", (idea) => {
    expect(check(idea, "`staleIds` returns IDs.")[0]?.affirmedExport).toBeUndefined();
  });

  it("includes a signature preserved in a criterion in review without emitting a draft warning", () => {
    const agreed = { statement: "Returns IDs.", acceptanceCriteria: [{ id: "AC1", text: original }] };
    expect(compareIdeaCodeShapes(original, agreed)).toEqual([]);
    expect(reviewIdeaCodeShapes(original, agreed)).toEqual([{ key: "staleIds", expected: [original.slice(1, -1)],
      found: [{ location: "AC1", signature: original.slice(1, -1) }] }]);
  });

  it("recognizes an affirmative export on the agreement side when its shape changed", () => {
    const [finding] = check(original, bullet("src/x.js", "staleIds(issues, now, days)"));
    expect(finding).toMatchObject({ kind: "changed", key: "staleIds" });
    expect(blocksAcceptance(finding!)).toBe(true);
  });

  it("keeps an example or negated agreement form advisory", () => {
    const example = check(original, bullet("src/x.js", "staleIds(issues, now, days)").replace("- ", "- for example, "))[0];
    expect(example?.kind).toBe("unstated");
    expect(example?.affirmedExport).toBeUndefined();
    const negative = check(original, bullet("src/x.js", "staleIds(issues, now, days)").replace("` exports", "` does not export"))[0];
    expect(negative?.kind).toBe("unstated");
    expect(negative?.affirmedExport).toBeUndefined();
  });
});


describe("reviewed affirmative context (#640)", () => {
  const shape = "staleIds(issues, {now})";
  const bullet = "- `src/x.js` exports `staleIds(issues, {now})`";
  it.each(["Do not export `staleIds(issues, {now})`", "`assert.throws(() => staleIds(issues, {now}))`", "Tests call `staleIds(issues, {now})` to check the error."])("does not let %s mask an affirmative rewrite", (criterion) => {
    expect(check(bullet, "- `src/x.js` exports `staleIds(issues, now)`", criterion)[0]?.kind).toBe("changed");
  });
  it.each([
    "Add an aging policy.\n- `export function staleIds(issues, {now})`\n- Sort ascending.",
    "Add an aging policy.\n- ``src/x.js`` exports `staleIds(issues, {now})`",
    "- `src/legacy.js` exports `staleIds(issues, {now})`",
  ])("recognizes a sourced signature or declaration in %s", (idea) => {
    expect(check(idea, "staleIds returns IDs")[0]?.affirmedExport).toBe(true);
  });
  it.each(["Legacy API example only:", "For reference:", "Do not export:"])("keeps the list beneath %s advisory", (lead) => {
    const [finding] = check(`${lead}\n${bullet}`, "staleIds returns IDs");
    expect(finding).toMatchObject({kind: "unstated", expected: [shape]});
    expect(blocksAcceptance(finding!)).toBe(false);
  });
});


describe("governing Markdown blocks (#640)", () => {
  const idea = "- `src/x.js` exports `staleIds(issues, {now})`";
  const rewrite = "- `src/x.js` exports `staleIds(issues, now)`";
  it.each([
    "Do not export\n`staleIds(issues, {now})`",
    "- Do not export\n  the old form\n  `staleIds(issues, {now})`",
    "Do not export\nstaleIds(issues, {now})",
  ])("does not let a soft wrap mask an affirmative rewrite: %s", (criterion) => {
    expect(check(idea, rewrite, criterion)[0]?.kind).toBe("changed");
  });
  it.each([
    `- For reference:\n  ${idea}`,
    `## Examples\n\n${idea}`,
    "For example, the legacy API used this form.\n\n```ts\nexport function staleIds(issues, {now}) {}\n```",
  ])("keeps the example lead-in attached to %s", (example) => {
    const [finding] = check(example, "staleIds returns IDs.");
    expect(finding?.kind).toBe("unstated");
    expect(blocksAcceptance(finding!)).toBe(false);
  });
  it.each(["## Tests API", "## Tests API:"])("does not treat an API heading as a test example: %s", (heading) => {
    const [finding] = check(`${heading}\n\n${idea}`, "staleIds returns IDs.");
    expect(blocksAcceptance(finding!)).toBe(true);
  });
  it("stops collecting at the cap and reports overflow as a lower bound", () => {
    const long = Array.from({ length: 80 }, (_, i) => `- \`src/x.js\` exports \`f${i}(one,two)\``).join("\n");
    const findings = check(long, "Nothing named.");
    expect(findings.slice(0, -1).map(({ key }) => key)).toEqual(Array.from({ length: 32 }, (_, i) => `f${i}`));
    expect(findings.at(-1)).toMatchObject({ kind: "limit", skipped: 1 });
    expect(ideaShapeLine(findings.at(-1)!)).toContain("At least 1 more");
  });
});


describe("sentence and container boundaries (#640)", () => {
  const shape = "`staleIds(issues, {now})`";
  const declaration = "`export function staleIds(issues, now)`";
  it.each([
    [shape, `Do not export ${shape}.\n${declaration}`],
    [shape, `Never mutate inputs.\n${declaration}`],
    [`- \`src/x.js\` exports ${shape}`, `Do not export ${shape}.\n${declaration}`],
    [shape, `${declaration}\n\n${shape}`],
  ])("keeps a differing affirmative declaration blocking in %s / %s", (idea, statement) => {
    expect(check(idea, statement)[0]?.kind).toBe("changed");
  });
  it.each([
    "> > The legacy recipe is an example.",
    "- For reference:\n  The legacy recipe is an example.",
  ])("does not carry %s into a top-level fence", (intro) => {
    const idea = `${intro}\n\n\`\`\`ts\nexport function staleIds(issues, {now}) {}\n\`\`\``;
    expect(check(idea, "staleIds returns IDs.")[0]?.affirmedExport).toBe(true);
  });
});


describe("scanner containment regressions (#640)", () => {
  const original = "staleIds(issues, {now})";
  it("restores the parent example list after an embedded blockquote", () => {
    const statement = ['- For reference:', '  > A fenced example follows.', '', '  ```ts',
      '  export function staleIds(issues, now)', '  ```'].join("\n");
    expect(check(`\`${original}\``, statement)).toEqual([{
      kind: "unstated", key: "staleIds", expected: [original], found: [{ location: "statement", signature: "staleIds(issues, now)" }],
    }]);
  });
  it("keeps a bare signature intact across punctuation in a string default", () => {
    const statement = 'staleIds(issues, {now = "a. b"})';
    expect(check(`- \`src/x.js\` exports \`${original}\``, statement)).toEqual([{
      kind: "statement-only", key: "staleIds", expected: [original], found: [{ location: "statement", signature: statement }],
    }]);
  });
});
