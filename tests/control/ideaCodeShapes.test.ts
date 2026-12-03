import { describe, expect, it } from "vitest";
import { compareIdeaCodeShapes } from "../../src/control/ideaCodeShapes.js";

const check = (idea: string, statement: string, criterion?: string) => compareIdeaCodeShapes(idea, {
  statement, acceptanceCriteria: criterion === undefined ? [] : [{ id: "AC1", text: criterion }],
});
const original = "`staleIds(issues, { now, staleAfterDays })`";

describe("quoted API shapes at requirement acceptance", () => {
  it("reports the quoted shape and the AC that flattened it", () => {
    expect(check(original, "Return stale IDs.", "`staleIds(issues, now, days)`")).toEqual([{
      kind: "changed", key: "staleIds", expected: ["staleIds(issues, { now, staleAfterDays })"],
      found: [{ location: "AC1", signature: "staleIds(issues, now, days)" }],
    }]);
  });

  it.each([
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

  it("detects a positional change to a nested typed signature with a trailing comma and a dollar-prefixed name", () => {
    const idea = "```ts\nfunction $get<T>(fn: (x: T) => Pair<T, string>, {now: date = Date.now()},) {}\n```";
    expect(check(idea, "$get(fn, now)")[0]).toMatchObject({ kind: "changed", key: "$get" });
  });

  it("compares destructured object keys", () => {
    expect(check(original, "`staleIds(rows, { now })`")[0]?.kind).toBe("changed");
  });

  it("reports eligible shapes in a supported fence", () => {
    expect(check("```typescript\nfunction f(a, {b}) {}\n```", "f(a,b)")[0]?.kind).toBe("changed");
  });

  it("reports the number of distinct shapes beyond the cap", () => {
    const idea = Array.from({ length: 33 }, (_, i) => `\`f${i}(one,two)\``).join(" ");
    expect(check(idea, "Nothing named.").at(-1)).toMatchObject({ kind: "limit", skipped: 1 });
  });
});
