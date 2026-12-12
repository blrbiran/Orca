import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";
import { runRegistered } from "../../src/commands/run.js";
import { findCommand } from "../../src/commands/registry.js";

useFakePanels();
const finding = { kind: "changed", key: "staleIds", expected: ["staleIds(issues, {now})"], found: [{ location: "AC8", signature: "staleIds(issues, now)" }] };
const route = "groups/g-alpha/requirement";
const view = {
  summary: { groupId: "g-alpha", commandRevision: 5, requirement: { roundNo: 3, draftNo: 2 } },
  requirement: { ideaShapes: [finding] },
  clarify: { chain: [1, 3] },
  rounds: [
    { roundNo: 1, state: "answered", result: { questions: [{ id: "R1.Q1" }], glossary: [{ id: "R1.G1" }], adrs: [{ id: "R1.ADR1" }] } },
    { roundNo: 2, state: "answered", result: { questions: [{ id: "R2.Q1" }], glossary: [], adrs: [] } },
    { roundNo: 3, state: "answered", closing: true, result: { questions: [], glossary: [], adrs: [] } },
  ],
  drafts: [{ draftNo: 2, draftHash: "b".repeat(64), state: "awaiting-review", layers: null, fullSuiteUnset: "npm test", output: { requirementConflicts: [{}] } }],
};
const refusal = { status: 422, body: { error: { code: "requirement-idea-shapes-changed", message: "requirement-idea-shapes-changed:staleIds", retryable: false } } };

describe("CLI guidance for idea signatures", () => {
  // Ruling: human approved rewriting necessary criteria (Orca session 74135111, 2026-12-03)
  it("combines the three draft acknowledgements in a runnable retry", async () => {
    const w = await world({}, { [`GET ${route}`]: { status: 200, body: view } });
    writeFileSync(join(w.dir, "token.json"), JSON.stringify({ schema: "orca-person-token-v1", token: "fake" }), { mode: 0o600 });
    const env = { ORCA_PERSON_DIR: w.dir };
    const out = await cli(["requirement", "accept", "g-alpha", "--as-person", "--json"], w.dir, { env });
    const line = `orca requirement accept g-alpha --despite-conflicts --without-full-suite --despite-idea-changes --if-revision 5 --as-person --control-state-dir ${w.dir}`;
    expect(out.json().body.next).toContain(line);
    const retried = await runRegistered(line.split(" ").slice(1), { stdout() {}, stderr() {}, cwd: "/", env, stdinIsTTY: false });
    expect(retried).toBe(0);
    expect(w.requests.find((request) => request.method === "POST")?.headers["x-orca-person-token"]).toBe("fake");
    expect(w.posts().at(-1)?.payload).toEqual({ draftNo: 2, draftHash: "b".repeat(64), withoutFullSuite: true, despiteIdeaChanges: true });
  });

  it("refuses the printed acknowledgement after the viewed draft is replaced", async () => {
    let shown: typeof view = view;
    const w = await world({}, { [`GET ${route}`]: () => ({ status: 200, body: shown }), [`POST ${route}/accept`]: (req, nth) => {
      if (nth === 0) return refusal;
      const { expectedRevision } = JSON.parse(req.text);
      return expectedRevision !== shown.summary.commandRevision
        ? { status: 409, body: { error: { code: "revision-conflict", message: "Draft changed", commandRevision: shown.summary.commandRevision, retryable: false } } }
        : { status: 200, body: { result: { kind: "requirement-draft-accepted" } } };
    } });
    const out = await cli(["requirement", "accept", "g-alpha", "--despite-conflicts", "--without-full-suite", "--json"], w.dir);
    const retry = out.json().body.next[0] as string;
    expect(retry).not.toContain("--command-id");
    w.state.view.summary.commandRevision = 6;
    shown = { ...view, summary: { ...view.summary, commandRevision: 6, requirement: { roundNo: 4, draftNo: 3 } },
      drafts: [{ ...view.drafts[0]!, draftNo: 3, draftHash: "c".repeat(64) }] };
    let stderr = "";
    const status = await runRegistered(retry.split(" ").slice(1), { stdout() {}, stderr(line) { stderr += line; }, cwd: "/", env: {}, stdinIsTTY: false });
    expect(status).toBe(2);
    expect(stderr).toContain("revision-conflict");
    const [first, second] = w.posts();
    expect(second?.commandId).not.toBe(first?.commandId);
    expect(second?.expectedRevision).toBe(5);
  });

  it("names the latest revisable active round and keeps templates out of next", async () => {
    const w = await world({}, { [`GET ${route}`]: { status: 200, body: view }, [`POST ${route}/accept`]: refusal });
    const out = await cli(["requirement", "accept", "g-alpha", "--despite-conflicts", "--without-full-suite"], w.dir);
    expect(out.stderr).toContain("AC8 has");
    expect(out.stderr).toContain(`orca requirement revise g-alpha --round 1 --file <answers.json> --control-state-dir ${w.dir}`);
    expect(out.stderr).toContain("R1.Q1");
    expect(out.stderr).toContain("R1.G1");
    expect(out.stderr).toContain("R1.ADR1");
    expect(out.stderr.split("\n").filter((row) => row.includes("orca: next:")).join(" ")).not.toContain("<answers.json>");
  });

  it("explains the option to open a corrected requirement when no answered question can be revised", async () => {
    const w = await world({}, { [`GET ${route}`]: { status: 200, body: { ...view, clarify: { chain: [3] } } }, [`POST ${route}/accept`]: refusal });
    const out = await cli(["requirement", "accept", "g-alpha", "--despite-conflicts", "--without-full-suite"], w.dir);
    expect(out.stderr).toContain("No answered round has a question to revise.");
    expect(out.stderr).not.toContain("--file");
  });

  it("offers the override for an explicitly exported signature the agreement only omits", async () => {
    const omitted = { kind: "unstated", key: "staleIds", expected: ["staleIds(issues, {now})"], found: [], affirmedExport: true };
    const w = await world({}, { [`GET ${route}`]: { status: 200, body: { ...view, requirement: { ideaShapes: [omitted] } } } });
    const out = await cli(["requirement", "accept", "g-alpha"], w.dir);
    expect(out.stderr).toContain("does not restate the exported signature for staleIds");
    expect(out.stderr).toContain("No alternate signature is established");
    expect(out.stderr).toContain("--despite-idea-changes --if-revision 5");
  });

  it.each([["requirement", "show"], ["group", "brief"]])("shows both pending and accepted findings in %s %s", (domain, action) => {
    const row = findCommand([domain, action]);
    if (!("def" in row)) throw new Error("Missing command");
    const format = row.def.format;
    expect(format({ groupId: "g-alpha", requirement: { ideaShapes: [finding] } })).toContain("Idea signature changed for staleIds.");
    expect(format({ groupId: "g-alpha", requirement: { acceptedIdeaShapes: { draftNo: 2, acceptedBy: "user:owner", entries: [finding] } } })).toContain("Draft 2 accepted by user:owner");
  });
});
