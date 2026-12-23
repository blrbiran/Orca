// CLI v2 spec §7, §14 R1 (plan Task 1): --json prints exactly one line; human text otherwise; request rides on --json.
import { describe, expect, it } from "vitest";
import { printResponse } from "../../src/commands/output.js";

const capture = () => {
  const out: string[] = [];
  return { out, io: { stdout: (text: string) => out.push(text), stderr: (_text: string) => undefined } };
};

describe("printResponse (spec §7)", () => {
  it("--json: exactly one line, the v1 envelope, request included when given", () => {
    const { out, io } = capture();
    const request = { route: "groups/g/start", expectedRevision: 3, payload: {}, commandId: "cli-1" };
    const code = printResponse({ schema: "orca-cli-response-v1", status: 200, commandId: "cli-1", body: { a: "x\ny" } }, { json: true, quiet: false, format: () => "never" }, io, request);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]!.endsWith("\n")).toBe(true);
    expect(out[0]!.slice(0, -1).includes("\n")).toBe(false);
    expect(JSON.parse(out[0]!)).toEqual({ schema: "orca-cli-response-v1", status: 200, commandId: "cli-1", body: { a: "x\ny" }, request });
  });

  it("human: the formatter's text for 2xx; a named error line and exit 2 for a panel error; exit 1 for a local refusal", () => {
    const ok = capture();
    expect(printResponse({ schema: "orca-cli-response-v1", status: 200, body: { n: 1 } }, { json: false, quiet: false, format: (body) => `n=${(body as { n: number }).n}` }, ok.io)).toBe(0);
    expect(ok.out.join("")).toBe("n=1\n");
    const err: string[] = [];
    const io = { stdout: (_text: string) => undefined, stderr: (text: string) => err.push(text) };
    expect(printResponse({ schema: "orca-cli-response-v1", status: 409, body: { error: { code: "revision-conflict", message: "stale" } } }, { json: false, quiet: false, format: () => "" }, io)).toBe(2);
    expect(printResponse({ schema: "orca-cli-response-v1", status: 0, body: { error: { code: "panel-not-running", message: "none" } } }, { json: false, quiet: false, format: () => "" }, io)).toBe(1);
    expect(err.join("")).toContain("revision-conflict: stale");
    expect(err.join("")).toContain("panel-not-running: none");
  });

  // Issue #149 (session 3cfc2e73): the same --command-id re-run re-reads the revision, so the panel refuses it as a
  // different request (spec §14 R1, unchanged). The human output names the commands that look the id up or replay it;
  // --json stays the one-line envelope with nothing added.
  it("command-id-conflict: the human output names orca command show <id> and orca command retry --request; --json unchanged", () => {
    const conflict = { schema: "orca-cli-response-v1" as const, status: 409, commandId: "run-1", body: { error: { code: "command-id-conflict", message: "different bytes" } } };
    const err: string[] = [];
    const human = { stdout: (_text: string) => undefined, stderr: (text: string) => err.push(text) };
    expect(printResponse(conflict, { json: false, quiet: false, format: () => "" }, human)).toBe(2);
    expect(err.join("")).toContain("orca command show run-1 --group <group>");
    expect(err.join("")).toContain("orca command retry --request <file|->");
    const other: string[] = [];
    printResponse({ ...conflict, body: { error: { code: "revision-conflict", message: "stale" } } }, { json: false, quiet: false, format: () => "" }, { stdout: () => undefined, stderr: (text: string) => other.push(text) });
    expect(other.join("")).not.toContain("orca command show");
    const { out, io } = capture();
    printResponse(conflict, { json: true, quiet: false, format: () => "" }, io);
    expect(out).toEqual([`${JSON.stringify(conflict)}\n`]);
  });

  it("no automatic JSON when stdout is not a TTY: human text unless --json", () => {
    const { out, io } = capture();
    printResponse({ schema: "orca-cli-response-v1", status: 200, body: {} }, { json: false, quiet: false, format: () => "text" }, io);
    expect(out.join("")).toBe("text\n");
  });

  // CLI output spec 2026-12-23 §2, R1. Mutation: test --quiet before --json -> the line is gone, red.
  it("--json wins over --quiet, for an answer and for a refusal", () => {
    for (const status of [200, 0, 409]) {
      const { out, io } = capture();
      printResponse({ schema: "orca-cli-response-v1", status, body: { error: { code: "x", message: "y" } } }, { json: true, quiet: true, format: () => "text" }, io);
      expect(out, String(status)).toHaveLength(1);
    }
  });

  // Mutations: ignore options.exitCode -> exit 0, red; drop `code !== 0 ||` -> the text is gone under --quiet, red.
  it("a command's own exit code: its text is printed, --quiet or not; exit 0 is quiet", () => {
    const answer = { schema: "orca-cli-response-v1" as const, status: 200, body: { failed: 1 } };
    const shown = (quiet: boolean, exitCode?: number, status = 200): [number, string] => {
      const { out, io } = capture();
      return [printResponse({ ...answer, status }, { json: false, quiet, format: () => "text", ...(exitCode === undefined ? {} : { exitCode }) }, io), out.join("")];
    };
    expect(shown(false, 6)).toEqual([6, "text\n"]);
    expect(shown(true, 6)).toEqual([6, "text\n"]);
    expect(shown(true, 0)).toEqual([0, ""]);
    expect(shown(true)).toEqual([0, ""]);
    // store scrub: a 500 whose body names no error is the command's answer.
    expect(shown(true, 1, 500)).toEqual([1, "text\n"]);
  });

  // Mutation: print the text whenever exitCode is given -> a cancelled login prints on stdout, red.
  it("a named error keeps its error line with a command's own exit code", () => {
    const out: string[] = [], err: string[] = [];
    const code = printResponse({ schema: "orca-cli-response-v1", status: 0, body: { error: { code: "cancelled", message: "by you" } } },
      { json: false, quiet: true, format: () => "text", exitCode: 130 }, { stdout: (text) => out.push(text), stderr: (text) => err.push(text) });
    expect([code, out, err]).toEqual([130, [], ["orca: cancelled: by you\n"]]);
  });
});
