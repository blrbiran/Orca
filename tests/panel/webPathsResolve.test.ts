// #644 round eight, R8-1b (spine-remainder spec §4, review finding 12): every /api/control path the browser bundle names
// is a route the panel registers. The Web writes these paths by hand (a read has no descriptor, unlike a command, whose
// path comes from src/shared/controlCommandPaths.ts); a server-side rename used to surface only as a 404 in the page.
// Deterministic instead of "reopen on a real defect": the literals are read from web/src, the routes from the router
// stack of a booted fixture panel (the Web channel, so a socket-only route does not count).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHarness } from "./fixtures/controlPanel.js";

const WEB_SRC = join(import.meta.dirname, "..", "..", "web", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []);
}

/** `/api/control/groups/${segment(id)}/brief?x=${y}` -> `/api/control/groups/:p/brief`; a `${query}` glued to a word is a suffix. */
export function webControlPaths(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.matchAll(/["'`](\/api\/control\/[^"'`]*)["'`]/g)) {
    let path = match[1]!;
    if (path.includes("*")) continue; // prose in a comment (`/api/control/*`), not a request
    path = path.split("?")[0]!.replace(/\/\$\{[^}]*\}/g, "/:p").replace(/\$\{[^}]*\}$/, "");
    if (path.endsWith("/")) continue; // a prefix test (`startsWith("/api/control/")`), not a request
    out.add(path);
  }
  return [...out].sort();
}

/** Segment by segment: a server `:param` takes anything; a Web `:p` (a `${…}` segment, which may hold a fixed word such as
 * `${leaf}` = "locks") takes any one segment. */
function resolves(literal: string, route: string): boolean {
  const a = literal.split("/"), b = route.split("/");
  return a.length === b.length && a.every((segment, i) => segment === ":p" || b[i]!.startsWith(":") || segment === b[i]);
}

const h = createHarness();
afterAll(() => h.dispose());

describe("the Web's /api/control paths", () => {
  it("each resolves to a route the panel registers on the Web channel", async () => {
    const panel = await h.boot("paths-epoch", await h.workspace());
    const registered = (panel.app.router.stack as Array<{ route?: { path: unknown } }>)
      .flatMap((layer) => (typeof layer.route?.path === "string" ? [layer.route.path] : []))
      .filter((path) => path.startsWith("/api/control/"));
    const literals = sources(WEB_SRC).flatMap((file) => webControlPaths(readFileSync(file, "utf8")).map((path) => ({ file, path })));
    // Non-vacuous: both sides are read (measured at b7bf4100: 59 distinct Web literals, 66 server templates).
    expect(literals.length).toBeGreaterThan(40);
    expect(registered.length).toBeGreaterThan(60);
    const unresolved = literals
      .filter(({ path }) => !registered.some((route) => resolves(path, route)))
      .map(({ file, path }) => `${file.slice(WEB_SRC.length + 1)}: ${path}`);
    expect(unresolved).toEqual([]);
  });

  it("normalises a parameter, a glued query suffix and a query string", () => {
    expect(webControlPaths("`/api/control/groups/${segment(g)}/brief?x=${y}` `/api/control/summary${query}` '/api/control/*'"))
      .toEqual(["/api/control/groups/:p/brief", "/api/control/summary"]);
  });
});
