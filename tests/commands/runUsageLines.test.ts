// Tester #285: during a codex execute `run show` printed `used.tokens=9544` and an unmoving lastActivityAt for nine
// minutes, and `group brief` a group cost of a few hundred thousand, while the run was producing output and spending
// millions. The CLI now separates a provisional Codex response reading from booked work, names when that work was
// booked, notes recent transcript output, and, after the run ends, shows its booked usage by kind.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";
import { findCommand } from "../../src/commands/registry.js";

useFakePanels();

const BOOKED = Date.UTC(2026, 10, 12, 2, 43, 0), WRITTEN = Date.UTC(2026, 10, 12, 2, 51, 7);
const UNDER_WAY = { runId: "run-1", taskId: "t1", state: "accepted", phase: "work", endedAt: null, used: { tokens: 9544 }, usageObservation: "phase-end", usageAt: BOOKED,
  liveUsage: { attempt: 2, phase: "execute", tokens: 9_544_000, observedAt: "2026-11-12T02:51:07.000Z", revision: 3 } };
const ENDED = { ...UNDER_WAY, state: "landed", endedAt: BOOKED + 1, usageBreakdown: { input: 211_395, output: 122_592, cacheRead: 6_563_840, cacheWrite: 0 } };

async function show(run: Record<string, unknown>, transcripts: Record<string, unknown> | null): Promise<{ lines: string[]; json: unknown }> {
  const p = await fakePanel({
    "GET summary": { status: 200, body: { schema: "orca-control-summary-v1", groups: [{ groupId: "g-alpha", state: "running", commandRevision: 5 }] } },
    "GET groups/g-alpha": { status: 200, body: { schema: "orca-control-group-v1", summary: { groupId: "g-alpha", repoId: "repo-1", state: "running", commandRevision: 5 },
      workItems: [{ taskId: "t1", status: "active", currentRunId: "run-1" }], runs: [run] } },
    "GET runs/run-1/activity": { status: 200, body: { schema: "orca-run-activity-v1", runId: "run-1", entries: [] } },
    "GET runs/run-1/evidence": { status: 200, body: { schema: "orca-run-evidence-v1", runId: "run-1", entries: [] } },
    ...(transcripts === null ? {} : { "GET runs/run-1/transcripts": { status: 200, body: { schema: "orca-run-transcripts-v1", runId: "run-1", available: true, calls: [], ...transcripts } } }),
  });
  const out = await cli(["run", "show", "run-1", "--group", "g-alpha"], p.dir);
  expect(out.code, out.stderr).toBe(0);
  const json = await cli(["run", "show", "run-1", "--group", "g-alpha", "--json"], p.dir);
  return { lines: out.stdout.split("\n"), json: json.json().body };
}

describe("run show labels usage by what the ledger and observations know (#777)", () => {
  it("labels an ordinary used figure as booked, without claiming provider attestation", async () => {
    const { lines } = await show(ENDED, null);
    // Mutation: drop the ended-run booked line or call it provider-reported -> red.
    expect(lines).toContain("used: 9,544 tokens (booked to the ledger; not provider-attested spend)");
    expect(lines.join("\n")).not.toContain("provider-reported");
  });

  it("says unknown rather than zero for unknown work", async () => {
    const { lines } = await show({ ...ENDED, state: "blocked", outcome: null, usageUnknown: true, used: { tokens: 0 } }, null);
    expect(lines).toContain("used: unknown (usage is unknown, not zero; the booked figure is not a provider total)");
    expect(lines).not.toContain("used: 0 tokens (booked to the ledger; not provider-attested spend)");
  });

  it("shows a numeric approximate floor separately even when used differs from the floor", async () => {
    const { lines } = await show({ ...ENDED, state: "settled-restartable", used: { tokens: 1_500 }, usageApproximate: { floorTokens: 1_234 } }, null);
    expect(lines).toContain("used: 1,500 tokens (booked to the ledger; not provider-attested spend)");
    // used.tokens != floorTokens: the floor is its own observed lower-bound booking, never the displayed total.
    expect(lines).toContain("approximate floor: at least 1,234 tokens (usage not reported; observed lower-bound booking, not an exact total)");
  });

  it("shows a null approximate floor as unknown and never at least zero", async () => {
    const { lines } = await show({ ...ENDED, state: "settled-restartable", used: { tokens: 0 }, usageApproximate: { floorTokens: null } }, null);
    expect(lines).toContain("approximate floor: unknown (usage not reported; booked zero is not proof of zero provider spend)");
    expect(lines.join("\n")).not.toContain("at least 0");
  });

  it("shows a lower bound separately from booked used tokens", async () => {
    const { lines } = await show({ ...ENDED, state: "settled-restartable", used: { tokens: 1_500 }, usageLowerBound: 1_234 }, null);
    expect(lines).toContain("used: 1,500 tokens (booked to the ledger; not provider-attested spend)");
    expect(lines).toContain("observed: at least 1,234 tokens across calls with incomplete usage reports (lower bound)");
  });
});

describe("run show of a run whose agent reports usage at phase end (#285)", () => {
  // Ruling: 「这次批准改写所有必要的判据」 (human, tester follow-up J, 2026-11-13): tests/commands/runUsageLines.test.ts:32-38
  // read "producing output" at the real clock, a day after WRITTEN; #285's second half bounds that claim by
  // TRANSCRIPT_STALE_MS, so this criterion pins the clock 7 s after the write (as the dogfood run show was read).
  afterEach(() => { vi.useRealTimers(); });
  it("says the used figure is the last phase end's, and that the transcript is still being written", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: WRITTEN + 7_000 });
    const { lines, json } = await show(UNDER_WAY, { lastTranscriptAt: WRITTEN });
    // mutation: drop runUsageLines from run show -> red
    expect(lines).toContain("used: 9,544 tokens (as of the last phase end at 02:43Z; booked usage updates only when a phase ends)");
    // mutation: drop the transcripts read from run show's compose -> red
    expect(lines).toContain("transcript: producing output, last at 02:51:07Z");
    // #285: the completed response's own observation, distinct from the booked figure.
    expect(lines).toContain("observed: at least 9,544,000 tokens in execute (attempt 2), last response at 2026-11-12T02:51:07.000Z (provisional: not booked; any live ceiling is checked after an observed response, so an in-flight request may pass it)");
    expect(json).toMatchObject({ lastTranscriptAt: WRITTEN, run: { liveUsage: UNDER_WAY.liveUsage } });
  });

  it("before any phase ended, says so; a listing that cannot be read adds nothing and fails nothing", async () => {
    const { lines, json } = await show({ ...UNDER_WAY, usageAt: undefined }, null);
    expect(lines).toContain("used: 9,544 tokens (no phase has ended yet; booked usage updates only when a phase ends)");
    expect(lines.some((line) => line.startsWith("transcript:"))).toBe(false);
    expect(json).not.toHaveProperty("lastTranscriptAt");
  });

  it("an agent that observes usage live gets no such line", async () => {
    // mutation: runUsageLines ignores usageObservation -> red
    expect((await show({ ...UNDER_WAY, usageObservation: "realtime" }, null)).lines.join("\n")).not.toContain("phase end");
  });

  it("keeps the booked amount visible beside a provisional Codex response reading", async () => {
    const { lines } = await show({ ...UNDER_WAY, usageObservation: "realtime" }, null);
    expect(lines).toContain("used: 9,544 tokens (last booked at 02:43Z; response reading is provisional)");
    expect(lines).toContain("observed: at least 9,544,000 tokens in execute (attempt 2), last response at 2026-11-12T02:51:07.000Z (provisional: not booked; any live ceiling is checked after an observed response, so an in-flight request may pass it)");
  });

  it("shows an incomplete call's floor separately from booked usage after a stall (#520)", async () => {
    const run = { ...ENDED, state: "blocked", outcome: "failed", failureCause: { cause: "stalled", phase: "execute" }, usageLowerBound: 7_890_281 };
    const { lines } = await show(run, null);
    expect(lines).toContain("observed: at least 7,890,281 tokens across calls with incomplete usage reports (lower bound)");
    expect(lines.some((line) => line.includes("last sampled response"))).toBe(false);
    expect(lines).toContain("usage by kind: input 211,395 / output 122,592 / cacheRead 6,563,840");
  });

  it.each(["failed", "exhausted"])("names a %s stall's last sampled response when the worker reports no final floor (#520)", async (outcome) => {
    const { lines } = await show({ ...ENDED, state: "blocked", outcome, failureCause: { cause: "stalled", phase: "execute" } }, null);
    expect(lines).toContain("observed: at least 9,544,000 tokens in execute (attempt 2), last sampled response at 2026-11-12T02:51:07.000Z (provisional)");
  });

  it("an ended run shows its usage by kind and no producing line", async () => {
    const { lines } = await show(ENDED, { lastTranscriptAt: WRITTEN });
    // mutation: drop the by-kind line -> red
    expect(lines).toContain("usage by kind: input 211,395 / output 122,592 / cacheRead 6,563,840");
    expect(lines.join("\n")).not.toContain("producing output");
    expect(lines.join("\n")).not.toContain("as of the last phase end");
    const { lines: written } = await show({ ...ENDED, usageBreakdown: { ...ENDED.usageBreakdown, cacheWrite: 12 } }, null);
    expect(written).toContain("usage by kind: input 211,395 / output 122,592 / cacheRead 6,563,840 / cacheWrite 12");
  });
});

// Tester #285 (follow-up J): the dogfood run was blocked, its worker dead, and run show still said "producing output" from
// a transcript last written 25 hours before. A blocked run, or a write older than TRANSCRIPT_STALE_MS, says when the
// output stopped; only a run not blocked with a recent write is producing output.
describe("run show does not call a blocked or silent run producing output (#285, follow-up J)", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("a blocked run says its output stopped, with the last write, and no phase-end used line", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: WRITTEN + 7_000 });
    const { lines } = await show({ ...UNDER_WAY, state: "blocked" }, { lastTranscriptAt: WRITTEN });
    // mutation: underWay / transcriptLive ignore blocked -> red here.
    expect(lines.join("\n")).not.toContain("producing output");
    expect(lines).toContain("transcript: no output since 02:51:07Z (the run is blocked)");
    expect(lines.join("\n")).not.toContain("as of the last phase end");
    // A blocked run's last observed response is not live: the run waits on a person, not on a response.
    expect(lines.join("\n")).not.toContain("observed: at least");
  });
  it("a run under way whose transcript was last written over ten minutes ago is not producing output; ten minutes is", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: WRITTEN + 10 * 60_000 + 1 });
    // mutation: transcriptLive ignores the age -> red here.
    expect((await show(UNDER_WAY, { lastTranscriptAt: WRITTEN })).lines).toContain("transcript: no output since 02:51:07Z (over 10 minutes ago)");
    vi.setSystemTime(WRITTEN + 10 * 60_000);
    expect((await show(UNDER_WAY, { lastTranscriptAt: WRITTEN })).lines).toContain("transcript: producing output, last at 02:51:07Z");
  });
});

describe("group brief and group show say the group's used figure lags (#285)", () => {
  const def = (argv: string[]) => { const found = findCommand(argv); if (!("def" in found)) throw new Error(argv.join(" ")); return found.def; };
  const LINE = "budget: used is as of the last phase end at 02:43Z for 1 run under way (run-1); booked usage updates only when a phase ends";

  it("group brief prints the brief's phaseEndUsage as a sentence", () => {
    // mutation: drop the brief row's format -> red
    expect(def(["group", "brief"]).format({ schema: "orca-group-brief-v1", groupId: "g-alpha", phaseEndUsage: { runIds: ["run-1"], asOf: BOOKED } }).split("\n")).toContain(LINE);
    expect(def(["group", "brief"]).format({ schema: "orca-group-brief-v1", groupId: "g-alpha" })).not.toContain("phase end");
  });

  it("group show derives it from the runs under way", () => {
    const view = (runs: unknown[]) => ({ schema: "orca-control-group-v1", summary: { groupId: "g-alpha" }, workItems: [], runs });
    // mutation: drop phaseEndBudgetLines from formatWithUnestimated -> red
    expect(def(["group", "show"]).format(view([UNDER_WAY])).split("\n")).toContain(LINE);
    expect(def(["group", "show"]).format(view([ENDED]))).not.toContain("as of the last phase end");
  });
});

// Tester #741: a 13.8-minute requirement review read as `review: reviewing` and `running: 0`; the brief's activeRuns name
// each run under way, its purpose or task, and how long it has run -- once, not again in the generic dump.
describe("group brief names its runs under way (#741)", () => {
  const def = (argv: string[]) => { const found = findCommand(argv); if (!("def" in found)) throw new Error(argv.join(" ")); return found.def; };
  it("prints one line per active run, of any purpose", () => {
    const out = def(["group", "brief"]).format({ schema: "orca-group-brief-v1", groupId: "g-alpha", activeRuns: [
      { runId: "run-review", taskId: null, phase: "single-call", purpose: "requirement-review", startedAt: 1, elapsedMs: 13.8 * 60_000 },
      { runId: "run-a", taskId: "T1", phase: "work", startedAt: 1, elapsedMs: 2 * 60_000 },
      { runId: "run-b", taskId: "T2", phase: "estimate", startedAt: null, elapsedMs: null }] });
    const lines = out.split("\n");
    // mutation: drop activeRunLines from the brief's format -> red
    expect(lines).toContain("running: requirement-review (run-review), 14 min so far");
    expect(lines).toContain("running: task T1 work (run-a), 2 min so far");
    expect(lines).toContain("running: task T2 estimate (run-b), not started yet");
    // mutation: drop activeRuns from the generic dump's omit set -> the runIds a second time, red
    expect(out.split("run-review").length - 1).toBe(1);
  });
});
