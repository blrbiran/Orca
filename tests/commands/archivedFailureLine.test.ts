import { describe, expect, it } from "vitest";
import { firstFailureLines } from "../../src/commands/domains/reads.js";
import { findCommand } from "../../src/commands/registry.js";

// Tester #726: an archived group's brief opened with `failure: budget-exhausted -- task T1`, read as a live failure.
// Mutation: label by blocked/other only -> "failure:", red.
describe("an archived group's first failure is history (#726)", () => {
  const card = { firstFailure: { taskId: "T1", cause: "budget-exhausted" } };
  it("is labelled last failure (archived); a live group's stays failure / problem", () => {
    expect(firstFailureLines({ state: "archived", card })[0]).toBe("last failure (archived): budget-exhausted — task T1");
    expect(firstFailureLines({ state: "running", card })[0]).toBe("failure: budget-exhausted — task T1");
    expect(firstFailureLines({ state: "blocked", card })[0]).toBe("problem: budget-exhausted — task T1");
  });
});

// Tester #726 (remainder): beside `state: archived` the brief text still read `stopState: paused`, `counts: {blocked: 1}`
// and a started orchestration as live. The text view puts the stored lifecycle fields of an archived or closed group
// under one `as archived:` heading; a live group's text and every group's --json keep them where they were.
describe("an archived group's stored state reads as history in the brief text (#726)", () => {
  const def = (argv: string[]) => { const found = findCommand(argv); if (!("def" in found)) throw new Error(argv.join(" ")); return found.def; };
  const brief = (state: string) => ({ schema: "orca-group-brief-v1", groupId: "g", state, ...(state === "running" ? {} : { storedState: "ready" }), stopMode: "pause", stopState: "paused",
    counts: { idle: 0, running: 0, waiting: 0, blocked: 1, done: 0 }, orchestration: { mode: "hold", state: "started" }, archived: state !== "running" });
  it("puts storedState, the stop, counts and orchestration under `as archived:` (or `as closed:`)", () => {
    const lines = def(["group", "brief"]).format(brief("archived")).split("\n");
    // mutation: render the archived brief with the plain text(body) -> `stopState: paused` at the top level, red
    expect(lines).not.toContain("stopState: paused");
    const at = lines.indexOf("as archived:");
    expect(at).toBeGreaterThan(lines.indexOf("state: archived"));
    expect(lines.slice(at + 1, at + 6)).toEqual(["  storedState: ready", "  stopMode: pause", "  stopState: paused",
      '  counts: {"idle":0,"running":0,"waiting":0,"blocked":1,"done":0}', '  orchestration: {"mode":"hold","state":"started"}']);
    expect(def(["group", "brief"]).format(brief("closed")).split("\n")).toContain("as closed:");
  });
  it("leaves a live group's brief as it was", () => {
    const lines = def(["group", "brief"]).format(brief("running")).split("\n");
    // mutation: apply the heading whatever the state -> `as running:`, red
    expect(lines).toContain("stopState: paused");
    expect(lines.join("\n")).not.toMatch(/^as /m);
  });
});
