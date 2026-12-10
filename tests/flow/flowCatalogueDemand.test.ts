import { expect, it, vi } from "vitest";
import { getFlowRun } from "../../src/flow/store.js";
import { fakeChildPort } from "./fixtures/childPort.js";
import { flowWorld } from "./fixtures/flowWorld.js";

const first = [{ agent: "codex", model: "first-model", tier: "high" as const }];
const later = [{ agent: "claude", model: "later-model", tier: "high" as const }];

async function workWorld(role: boolean) {
  const children = fakeChildPort();
  const w = await flowWorld({ one: {
    yaml: `format: orca-flow-v1\nid: one\nworkspace: {kind: dir}\nbudget: {tokensPerRun: 1200}\n${role ? "roles: {worker: {tier: low}}\n" : ""}steps:\n  - {id: work, kind: work, prompt: p.md${role ? ", role: worker" : ""}}\n`,
    assets: { "p.md": "Write one note.\n" },
  } }, { children: children.port });
  return { w, children };
}

it("a fresh flow awaits the current ordered catalogue, but a start replay and named work use its frozen role", async () => {
  const { w, children } = await workWorld(true);
  try {
    const read = vi.spyOn(w.deps, "agents").mockResolvedValue(first);
    const input = { templateRef: "builtin/one", idempotencyKey: "origin-one" };
    const started = await w.start(input);
    expect(getFlowRun(w.store, started.flowRunId)?.body).toMatchObject({roles: {worker: {agent: "codex", model: "first-model"}}});
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValue(later);
    expect(await w.start(input)).toEqual(started);
    await w.advance();
    expect(read).toHaveBeenCalledTimes(1);
    expect(children.counts()).toEqual({ opens: 1, dispatches: 1 });
    expect([...children.opened.values()].map(c => c.plan.agent)).toEqual([{ agent: "codex", model: "first-model" }]);
  } finally { await w.dispose(); }
});

it("roleless work reports failed selection, then retries the same draw with today's default", async () => {
  const { w, children } = await workWorld(false);
  try {
    const read = vi.spyOn(w.deps, "agents");
    const { flowRunId } = await w.start({ templateRef: "builtin/one" });
    expect(read).not.toHaveBeenCalled();
    read.mockRejectedValueOnce(new Error("catalogue offline"));
    await w.advance();
    expect(children.counts().opens).toBe(0);
    expect(getFlowRun(w.store, flowRunId)?.body).toMatchObject({lastError: {message: "catalogue offline"}});
    const work = w.latest(flowRunId, "work");
    expect(work).toMatchObject({seq: 1, state: "running", childGroupId: null});
    read.mockResolvedValue(later);
    await w.advance();
    expect([...children.opened.values()].map(c => c.plan.agent)).toEqual([{agent: "claude", model: "later-model"}]);
    expect(w.latest(flowRunId, "work")).toMatchObject({seq: 1, state: "running"});
    expect(read).toHaveBeenCalledTimes(2);
    const run = getFlowRun(w.store, flowRunId)!;
    expect(run.poolDrawn).toBe(1200);
    const body = run.body as { draws: Record<string, unknown>; lastError?: unknown };
    expect(Object.keys(body.draws)).toHaveLength(1);
    expect(body.lastError).toBeUndefined();
    await w.advance();
    expect(read).toHaveBeenCalledTimes(2);
    expect(children.counts()).toEqual({ opens: 1, dispatches: 1 });
  } finally { await w.dispose(); }
});
