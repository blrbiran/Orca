import { describe, expect, it } from "vitest";
import { dispatchVerb, runDispatch, VERB_HANDLERS } from "../../src/panel/routeBehaviour.js";
import { ROUTES } from "../../src/panel/commandRoutes.js";

/**
 * S1 batch 2a (#644): the dispatch a route actually performs.
 *
 * `tests/panel/routeBehaviour.test.ts` compares the handler *table* to the frozen switch. This file proves the part a
 * table comparison cannot: that `dispatchVerb` awaits exactly the arms the old switch awaited. The difference is real
 * behaviour, not style: for the 52 un-awaited verbs the old callback returned while the service call was still running, so
 * a failed promise surfaced somewhere other than the request. A dispatch that awaits everything passes every table
 * comparison and still changed when the request settles.
 */
const settled = (): { promise: Promise<void>; done: () => boolean } => {
  let done = false;
  const promise = new Promise<void>((resolve) => setTimeout(() => { done = true; resolve(); }, 5));
  return { promise, done: () => done };
};
type Service = Parameters<typeof dispatchVerb>[0];
const serviceOf = (methods: Record<string, unknown>): Service => methods as unknown as Service;

describe("dispatchVerb keeps the old switch's await semantics (#644 S1 batch 2a)", () => {
  it("an awaited arm hands the caller a promise that settles its work (confirm, awaited)", async () => {
    const work = settled();
    const dispatched = dispatchVerb(serviceOf({ confirm: () => work.promise }), { verb: "confirm" }, { client: "cli", principal: "user:1" });
    expect(dispatched.awaited).toBe(true);
    expect(work.done()).toBe(false);
    await dispatched.value;
    expect(work.done()).toBe(true);
  });

  it("an un-awaited arm reports awaited=false, so the caller does not settle it (archive-group, not awaited)", () => {
    const work = settled();
    const dispatched = dispatchVerb(serviceOf({ archiveGroup: () => work.promise }), { verb: "archive-group" }, { client: "cli", principal: "user:1" });
    expect(dispatched.awaited).toBe(false);
    // The caller skips the await; the work is still in flight exactly as the old callback left it.
    expect(work.done()).toBe(false);
  });

  it("passes the caller to the one handler that takes it, and nothing extra to the others", () => {
    const seen: unknown[] = [];
    const service = serviceOf({
      applyAgentUpdate: (_command: unknown, extra: unknown) => { seen.push(extra); },
      setLimit: (...args: unknown[]) => { seen.push(args.length); },
    });
    dispatchVerb(service, { verb: "apply-agent-update" }, { client: "web", principal: "user:7" });
    dispatchVerb(service, { verb: "set-limit" }, { client: "web", principal: "user:7" });
    expect(seen).toEqual([{ client: "web", principal: "user:7" }, 1]);
  });

  it("refuses a verb the table does not carry, and a method the service does not have", () => {
    expect(() => dispatchVerb(serviceOf({}), { verb: "no-such-verb" }, { client: "cli", principal: "user:1" })).toThrow(/route-not-found/);
    expect(() => dispatchVerb(serviceOf({}), { verb: "confirm" }, { client: "cli", principal: "user:1" })).toThrow(/route-not-found/);
  });

  it("a rejecting handler's promise stays a promise for both shapes -- awaited arms are settled by the caller, others are not", async () => {
    const boom = (): Promise<never> => Promise.reject(new Error("handler failed"));
    const awaited = dispatchVerb(serviceOf({ confirm: boom }), { verb: "confirm" }, { client: "cli", principal: "u" });
    await expect(awaited.value).rejects.toThrow("handler failed");
    const unawaited = dispatchVerb(serviceOf({ archiveGroup: boom }), { verb: "archive-group" }, { client: "cli", principal: "u" });
    expect(unawaited.awaited).toBe(false);
    await expect(unawaited.value).rejects.toThrow("handler failed");
  });

  it("runDispatch settles an awaited arm and does not wait for an un-awaited one", async () => {
    // This is the policy the registration callback applies, and it is the only place the decision is made. A dispatch that
    // awaits everything -- the one real behaviour regression this slice could introduce -- fails the un-awaited case here.
    const awaitedWork = settled();
    await runDispatch(serviceOf({ confirm: () => awaitedWork.promise }), { verb: "confirm" }, { client: "cli", principal: "u" });
    expect(awaitedWork.done()).toBe(true);

    const unawaitedWork = settled();
    await runDispatch(serviceOf({ archiveGroup: () => unawaitedWork.promise }), { verb: "archive-group" }, { client: "cli", principal: "u" });
    // If runDispatch awaited every arm, `done()` would be true here; the old switch left this promise in flight.
    expect(unawaitedWork.done()).toBe(false);
    await unawaitedWork.promise;
  });

  it("every route in the table names a path and a verb, and no path is registered twice", () => {
    expect(ROUTES.length).toBeGreaterThan(90);
    for (const route of ROUTES) {
      expect(route.path.startsWith("/api/control/"), route.path).toBe(true);
      expect(route.verb.length, route.path).toBeGreaterThan(2);
    }
    const paths = ROUTES.map((route) => route.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("the dispatch table is exhaustive over the route table, in both directions", () => {
    const verbs = new Set(ROUTES.map((route) => route.verb));
    for (const verb of verbs) expect(VERB_HANDLERS[verb], verb).toBeDefined();
    expect(Object.keys(VERB_HANDLERS).sort()).toEqual([...verbs].sort());
  });
});