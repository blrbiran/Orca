// #539 Revision 4: `orca task accept-attempt --accept-red <check>` (repeatable) carries the named checks in the command's
// payload; without it the payload is the bytes it was before (taskId, runId, note).
import { describe, expect, it } from "vitest";
import { parseArgs } from "../../src/commands/parse.js";
import { REGISTRY } from "../../src/commands/registry.js";

const def = REGISTRY.find((entry) => entry.domain === "task" && entry.action === "accept-attempt")!;
const payloadOf = (argv: string[]) => {
  const args = parseArgs(def, ["g", "a", ...argv]);
  return (def.mapsTo as unknown as { payload: (c: unknown) => unknown }).payload({ args, ids: { group: "g", task: "a" } });
};

describe("accept-attempt --accept-red (#539)", () => {
  it("carries every named check, in order", () => {
    // mutation: drop acceptRed from the payload -> red
    expect(payloadOf(["--run", "r1", "--note", "flaky", "--accept-red", "npm test", "--accept-red", "npm run e2e"]))
      .toEqual({ taskId: "a", runId: "r1", note: "flaky", acceptRed: ["npm test", "npm run e2e"] });
  });
  it("without the flag the payload keeps its bytes", () => {
    expect(JSON.stringify(payloadOf(["--run", "r1", "--note", "flaky"]))).toBe('{"taskId":"a","runId":"r1","note":"flaky"}');
  });
});

// Spec 2026-12-25 C1: the corrected lists, on both exits; an absent flag is an absent (unchanged) list.
describe("--check, --setup and --no-setup correct a stopped task's commands", () => {
  const retry = REGISTRY.find((entry) => entry.domain === "task" && entry.action === "retry")!;
  const retryPayload = async (argv: string[]) => (retry.mapsTo as unknown as { payload: (c: unknown) => Promise<unknown> }).payload({
    args: parseArgs(retry, ["g", "a", ...argv]), ids: { group: "g", task: "a" }, read: async () => ({ workItems: [{ taskId: "a", currentRunId: "r1" }] }) });
  it("carries the whole lists, in order; --no-setup is the empty list", async () => {
    expect(payloadOf(["--run", "r1", "--note", "n", "--check", "npm test", "--check", "npm run lint", "--setup", "npm ci"]))
      .toEqual({ taskId: "a", runId: "r1", note: "n", checks: ["npm test", "npm run lint"], setup: ["npm ci"] });
    // mutation: drop the --no-setup branch -> no setup in the payload, red
    expect(await retryPayload(["--no-setup"])).toEqual({ taskId: "a", runId: "r1", setup: [] });
    expect(await retryPayload([])).toEqual({ taskId: "a", runId: "r1" });
  });
  it("refuses --no-setup beside --setup", async () => {
    await expect(retryPayload(["--no-setup", "--setup", "npm ci"])).rejects.toThrow("--no-setup takes no --setup");
  });
});

// Tester #478 criterion 5: `accept-attempt --run <a run that is not the task's current one>` was refused with no next step.
// The hint names the current run and the command for it; with no other current run to name, where to look.
// Mutation (seen red): drop the `accept-attempt-run-not-current` branch of the hint -> undefined, red.
describe("accept-attempt refused run-not-current names the current run (#478)", () => {
  const hintFor = async (currentRunId: string | null, run = "run-old") => {
    const args = parseArgs(def, ["g", "a", "--run", run, "--note", "n"]);
    const context = { args, ids: { group: "g", task: "a" }, read: async (path: string) => {
      expect(path).toBe("groups/g");
      return { workItems: [{ taskId: "a", currentRunId }] };
    } };
    return await def.hint!({ code: "accept-attempt-run-not-current", message: "accept-attempt-run-not-current:blocked" }, context as never);
  };
  it("names the task's current run and the command that accepts it", async () => {
    expect(await hintFor("run-new")).toBe("the task's current run is run-new; once it has stopped: orca task accept-attempt g a --run run-new --note '<why>' --as-person (orca run show run-new shows it)");
  });
  it("with no other current run, says where to look", async () => {
    for (const current of [null, "run-old"]) {
      expect(await hintFor(current)).toBe("only the task's latest run, while the task is blocked on it, can have its attempt accepted; orca group brief g names what the task waits on");
    }
  });
});
