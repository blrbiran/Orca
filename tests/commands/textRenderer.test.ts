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
  it("cuts only past the depth limit, and then says where the whole value is", () => {
    const deep = { a: { b: { c: { d: { e: "y".repeat(300) } } } } };
    const out = text(deep);
    expect(out).toContain("…");
    expect(out.split("\n").at(-1)).toBe("(some values are cut; --json shows them whole)");
  });
  it("leaves out the keys a caller already rendered", () => {
    expect(text({ cost: { a: 1 }, state: "ok" }, "", new Set(["cost"]))).toBe("state: ok");
  });
});
