import { describe, expect, it } from "vitest";
import { text } from "../../src/commands/domains/format.js";

// Tester #731/#738: the generic text view cut every nested value at 160 characters (114 of 194 group show lines) and
// printed epoch milliseconds. Mutations: go back to compact(value, 160) for long objects -> "…" and no block, red;
// drop the time rendering -> the raw number, red.
describe("the generic text view (#731 #738)", () => {
  const long = { plan: { goal: "x".repeat(200), tasks: 3 }, short: { a: 1 }, updatedAt: 1794216348035, count: 1794216348035 };
  it("lays a long nested value out as a block and keeps a short one on its line", () => {
    const out = text(long);
    expect(out).toContain(`plan:\n  goal: ${"x".repeat(200)}\n  tasks: 3`);
    expect(out).toContain('short: {"a":1}');
    expect(out).not.toContain("…");
  });
  it("reads a millisecond epoch under a time-named key as ISO, and leaves other numbers alone", () => {
    const out = text(long);
    expect(out).toContain("updatedAt: 2026-11-09T09:25:48.035Z");
    expect(out).toContain("count: 1794216348035");
  });
  // Tester #731 (remainder): a real brief still had 7 cut lines -- requirement review verdicts four levels down, each an
  // object in a list, and a long string in a list -- all printed through compact(160). The text view now cuts nothing:
  // a value that does not fit its line is laid out as a block at any depth, a list's items included.
  // Mutations: bring back a depth limit -> the verdicts on one cut line, red; print list items with compact() -> the long
  // string cut, red.
  it("lays out deep lists of objects and long strings in lists whole, at any depth", () => {
    const missing = "Loading notes from a second CLI invocation must see the notes the first one saved; ".repeat(3);
    const brief = { requirementReview: { state: "not-passed", rounds: [{ roundNo: 4, result: "not-passed", verdicts: [
      { id: "AC1", verdict: "not-met", evidence: [{ path: "src/notes.js", line: 4 }, { path: "src/notes.js", line: 26 }, { path: "src/notes.js", line: 73 }], missing },
      { id: "AC2", verdict: "met", evidence: [{ path: "src/search.js", line: 2 }], missing: null }] }] },
      acceptance: { criteria: [missing] } };
    const out = text(brief);
    expect(out).not.toContain("…");
    expect(out).not.toContain("--json shows them whole");
    expect(out).toContain(`missing: ${missing}`);
    expect(out).toContain(JSON.stringify(missing));
    expect(out).toContain('{"path":"src/notes.js","line":73}');
    expect(out).toContain('- {"id":"AC2","verdict":"met","evidence":[{"path":"src/search.js","line":2}],"missing":null}');
  });
  it("leaves out the keys a caller already rendered", () => {
    expect(text({ cost: { a: 1 }, state: "ok" }, "", new Set(["cost"]))).toBe("state: ok");
  });
});
