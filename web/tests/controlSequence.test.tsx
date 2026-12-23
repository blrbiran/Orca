// @vitest-environment jsdom
/**
 * W5 (human ruling H16, 2026-10-01) and #215: one control that needs two commands -- today the settlement at known zero
 * and the run's close -- is sent by the page itself, the second at the commandRevision the first one's success returned,
 * and it stops at the first refusal. No manual step, no retry. (These cases moved here from the retired estimate's
 * "Apply all" test, spec 2026-12-21-retire-estimate-history-forecast-design.md D1, onto the one control that still sends
 * a sequence; App's sendControlSequence is unchanged.)
 */
import { isOpenRead, openReadAnswer } from "./fixtures/openRead.js";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { AccountContext } from "../src/AuthGate.js";
import type { Me } from "../src/auth.js";
import type { ControlSummaryV1, RecoveryViewV1 } from "../src/controlTypes.js";
import { config, run, view as viewOf } from "./usageRecoveryFixture.js";

const remaining = { work: { tokens: 91, activeMs: 920, attempts: 3, sessions: 4 }, handoff: { tokens: 51, activeMs: 520, attempts: 5, sessions: 6 } };
const failed = run({ state: "blocked", outcome: "failed", stopReason: "rate-limited",
  unknownUsageSettlement: { generation: 7, highWater: 2, remaining, allowed: true, refusalReason: null, acknowledge: "release-known-zero" } });
const view = () => viewOf([failed]);
const summary: ControlSummaryV1 = { schema: "orca-control-summary-v1", epoch: "epoch-a", changeSeq: 4, resetRequired: false, dispatchBlocked: false, groups: [view().summary] };
const recovery: RecoveryViewV1 = { schema: "orca-control-recovery-v1", epoch: "epoch-a", dispatchBlocked: false, blockers: [] };
const owner: Me = { user: { id: "u1", name: "olga", roles: ["owner"], mustChangePassword: false }, expiresAt: 0, sessionDays: 15 };
const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SETTLE_ROUTE = "/api/control/groups/g/settle-unknown-usage";
const CLOSE_ROUTE = "/api/control/groups/g/close-run";
const success = (verb: string, commandRevision: number, result: object) => ({
  status: 200, body: { schema: "orca-command-success-v1", commandId: "x", actorId: "operator", verb, target: { kind: "group", groupId: "g" }, commandRevision, projectionSeq: 5, effectivePayloadHash: "1".repeat(64), authorityCommandHash: "2".repeat(64), result },
});

let answers: Record<string, Array<{ status: number; body: unknown }>>;
let requests: Array<{ url: string; method: string; body: unknown }>;

beforeEach(() => {
  answers = {}; requests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input), method = init?.method ?? "GET";
    requests.push({ url, method, body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
    if (url === "/api/todo") return jsonResponse({ rows: [] });
    if (url === "/api/projects") return jsonResponse({ projects: [{ projectKey: "orca", controlRepoId: "orca" }] });
    if (url === "/api/metrics") return jsonResponse({ report: { as_of: "2026-09-21T00:00:00.000Z", as_of_mode: "wall_clock", repos: [], correction_rate: { numerator_corrections_excluding_stale: 0, denominator_decisions: 0, rate_excluding_stale: null, corrections_total_including_stale: 0, by_decision_kind: [], buckets: [], caveats: [] }, repair_rate: { numerator_overturned: 0, denominator_corrections_including_stale: 0, rate: null, stale_only: { numerator_overturned: 0, denominator_corrections: 0, rate: null, known_bias: "" }, buckets: [], caveats: [] }, backlog: { open_corrections: 0, oldest_age_ms: null, oldest_correction_id: null, by_correction_kind: [] }, breakdown_by_correction_kind_including_stale: [], review_coverage: { available: false, reason: "none" }, unresolved_decisions: [], unkeyable_repos: [], malformed_lines: [] }, panel_review_coverage: { reviewed_high_tier: 0, high_tier_total: 0, rate: 0, caveat: "" } });
    if (url === "/api/chains") return jsonResponse({ repos: [] });
    if (url === "/api/control/config") return jsonResponse(config);
    if (url.startsWith("/api/control/summary")) return jsonResponse(summary);
    if (isOpenRead(url)) return jsonResponse(openReadAnswer(url, summary));
    if (url === "/api/control/recovery") return jsonResponse(recovery);
    // The group read after each command answers the view as before: nothing but the success body carries the new revision.
    if (url === "/api/control/groups/g") return jsonResponse(view());
    if (method === "POST" && answers[url]?.length) {
      const next = answers[url]!.shift()!;
      return jsonResponse(next.body, next.status);
    }
    if (url.startsWith("/api/")) return jsonResponse({ error: { code: "route-not-found", message: "not served here", commandRevision: null, evidenceIds: [], retryable: false } }, 404);
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
});
afterEach(() => { cleanup(); window.sessionStorage.clear(); vi.restoreAllMocks(); window.location.hash = ""; });

const posts = () => requests.filter((request) => request.method === "POST").map((request) => ({ url: request.url, body: request.body }));
/** Everything the page does after a command settles -- the group re-read -- has happened, and then a tick more. */
const settled = async (postCount: number): Promise<void> => {
  await waitFor(() => {
    const lastPost = requests.map((request) => request.method).lastIndexOf("POST");
    expect(posts()).toHaveLength(postCount);
    expect(requests.slice(lastPost + 1).some((request) => request.url === "/api/control/groups/g")).toBe(true);
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
};
const pressSettleAndClose = async (): Promise<void> => {
  window.location.hash = "#tasks";
  render(<AccountContext.Provider value={owner}><App /></AccountContext.Provider>);
  fireEvent.click(await screen.findByRole("button", { name: /^g · / }));
  fireEvent.click(await screen.findByRole("tab", { name: /^Runs and evidence/ }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Release unknown usage unmetered" }))[0]!);
  fireEvent.click(screen.getByRole("checkbox", { name: "I understand and approve this release" }));
  fireEvent.click(screen.getByRole("button", { name: "Settle at zero and close the run" }));
};

describe("a control that sends two commands (W5, human ruling H16; #215)", () => {
  // mutation: sendControlSequence sends every action at its own expectedRevision -> close-run at 6, not 11 -> red
  it("sends the settlement, then close-run at the revision the first success returned, with no manual step", async () => {
    answers = {
      [SETTLE_ROUTE]: [success("settle-unknown-usage", 11, { kind: "usage-settled" })],
      [CLOSE_ROUTE]: [success("close-run", 12, { kind: "run-closed" })],
    };
    await pressSettleAndClose();
    await settled(2);
    expect(posts()).toEqual([
      { url: SETTLE_ROUTE, body: expect.objectContaining({ expectedRevision: 6 }) },
      { url: CLOSE_ROUTE, body: expect.objectContaining({ expectedRevision: 11, payload: { runId: "run-a" } }) },
    ]);
  });

  // mutation: sendControlSequence ignores a refusal and goes on -> close-run is sent -> red
  it("stops at the first refusal and shows it; the close-run is never sent", async () => {
    answers = {
      [SETTLE_ROUTE]: [{ status: 409, body: { error: { code: "revision-conflict", message: "revision-conflict", commandRevision: 6, evidenceIds: [], retryable: false } } }],
      [CLOSE_ROUTE]: [success("close-run", 12, { kind: "run-closed" })],
    };
    await pressSettleAndClose();
    await settled(1);
    expect(posts().map((post) => post.url)).toEqual([SETTLE_ROUTE]);
  });
});
