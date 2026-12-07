#!/usr/bin/env node
// The frozen route/behaviour oracle for S1 batches 2a (routes + dispatch) and 2e (web paths) (#644).
//
//   node --import tsx scripts/snapshot-route-behaviour.mts > docs/research/evidence/644-route-behaviour.json
//
// `644-operation-surface.json` records the *paths and verbs*, which is enough to prove a route list did not change. It is
// not enough to prove the route still points at the same target builder, or that a verb still dispatches to the same
// handler: those are behaviour, and the whole point of 2a is to move where they are written down without changing them.
// This snapshot records, per verb, the target builder's source text and the dispatch statement, so 2a's criterion can
// compare behaviour instead of shape.
//
// It must run on the tree where the old lists are still the authority (before 2a). A function's source text is stable for
// an unchanged function, so the comparison is exact, not fuzzy.
import { controlCommandRoutes, type RouteTarget } from "../src/panel/controlApi.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";

const root = resolve(import.meta.dirname, "..");
const apiSource = readFileSync(resolve(root, "src/panel/controlApi.ts"), "utf8");

/** The switch's arms: verb -> the statement it runs. Mirrors `scripts/derive-operations.mts`'s parser on purpose. */
function dispatchArms(source: string): Record<string, string> {
  const start = source.indexOf("switch (command.verb) {");
  const defaultAt = source.indexOf('default: throw new ControlError("route-not-found")', start);
  if (start < 0 || defaultAt < 0) throw new Error("dispatch switch not found in controlApi.ts");
  const body = source.slice(start, defaultAt);
  const arms: Record<string, string> = {};
  for (const part of body.split(/\n\s*case\s+/).slice(1)) {
    const first = /^"([a-z0-9-]+)":/.exec(part);
    if (first === null) continue;
    const verbs = [first[1]!];
    let rest = part.slice(first[0].length);
    for (;;) {
      const more = /^\s*case\s+"([a-z0-9-]+)":/.exec(rest);
      if (more === null) break;
      verbs.push(more[1]!);
      rest = rest.slice(more[0].length);
    }
    const statement = rest.split("break;")[0]!.trim();
    for (const verb of verbs) arms[verb] = statement;
  }
  return arms;
}

const routes = controlCommandRoutes("route-behaviour-snapshot").map((route) => ({
  verb: route.verb,
  path: route.path,
  // `String(fn)` is the function's own source; a target builder that changes (or is swapped for another) changes this.
  // It does NOT distinguish two closures over different values: measured, `controlCommandRoutes("A")` and
  // `controlCommandRoutes("B")` print the same source for `set-agent-preferences` and return different targets. So the
  // probe below records what the builder *does*, not only what it looks like.
  target: String(route.target),
  probe: probeTarget(route.target),
}));

/**
 * Call the builder with fixed arguments and record the answer, or the refusal's code. The store is an inert stub: a
 * builder that needs real rows (recovery-retry, correction-debug-open) throws, and the thrown code is itself a stable,
 * comparable behaviour. Anything non-serialisable is reduced to a string so the file stays diffable.
 */
function probeTarget(target: RouteTarget): unknown {
  const store = { db: { prepare: () => ({ get: () => undefined, all: () => [] }) } };
  const params = { groupId: "g-probe", taskId: "t-probe", repoId: "r-probe", correctionId: "c-probe", scheduleId: "s-probe" };
  const payload = { groupId: "g-probe", correctionId: "c-probe", taskId: "t-probe", scope: "group", runId: "run-probe" };
  try {
    const value = target(params, payload, store, "cid-probe");
    return value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return { threw: typeof code === "string" ? code : (error as Error).constructor?.name ?? "Error" };
  }
}
const arms = dispatchArms(apiSource);
const verbs = [...new Set(routes.map((route) => route.verb))].sort();

const snapshot = {
  schema: "orca-route-behaviour-snapshot-v1",
  capturedFrom: "controlCommandRoutes + the dispatch switch, before S1 batch 2a moves them",
  counts: { routes: routes.length, verbs: verbs.length, verbsWithDispatch: Object.keys(arms).length },
  routes,
  dispatch: Object.fromEntries(verbs.map((verb) => [verb, arms[verb] ?? null])),
};
const text = JSON.stringify(snapshot, null, 2);
process.stdout.write(`${text}\n`);
process.stderr.write(`route behaviour: ${routes.length} routes / ${verbs.length} verbs, ${Object.keys(arms).length} dispatch arms, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 16)}\n`);