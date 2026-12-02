// Paid acceptance run (session f2558b8e, 2026-12-03): `requirement open --limit '{"tokens":6000000}' --as-person` was
// refused with `control-non-json-payload ... payload.limit.activeMs: Required; ...` -- zod paths a person cannot act on --
// while `group set-limit` takes the same partial object (#386 b). A person who only cares about tokens should not have
// to know the other three axes: what they leave out is what an open without --limit gets (REQUIREMENT_LIMIT_DEFAULT),
// merged on this side of the socket so the panel's strict budgetAmountSchema is unchanged.
import { describe, expect, it } from "vitest";
import { REQUIREMENT_LIMIT_DEFAULT } from "../../src/control/requirementSchemas.js";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const open = (limit: string) => ["requirement", "open", "--idea", "build a thing", "--group", "g-new", "--limit", limit, "--json"];

describe("requirement open --limit takes a partial budget", () => {
  it.each([
    ["a partial object fills the rest from the open default", "{\"tokens\":6000000}", { ...REQUIREMENT_LIMIT_DEFAULT, tokens: 6000000 }],
    ["a bare number sets the tokens", "6000000", { ...REQUIREMENT_LIMIT_DEFAULT, tokens: 6000000 }],
    ["two named axes keep both", "{\"tokens\":6000000,\"attempts\":16}", { ...REQUIREMENT_LIMIT_DEFAULT, tokens: 6000000, attempts: 16 }],
    ["the whole object passes through", "{\"tokens\":9,\"activeMs\":1,\"attempts\":2,\"sessions\":3}", { tokens: 9, activeMs: 1, attempts: 2, sessions: 3 }],
  ])("%s", async (_label, limit, expected) => {
    const w = await world();
    const out = await cli(open(limit), w.dir);
    // mutation: send json(c, "limit") as given -> the partial object goes on the wire as {tokens} alone, red
    expect(out.code, out.stdout + out.stderr).toBe(0);
    expect(w.posts()).toHaveLength(1);
    expect(w.posts()[0]).toMatchObject({ path: "requirements", payload: { limit: expected } });
  });

  it("the defaults it fills are the ones an open without --limit gets", async () => {
    // The open default is not a second copy: an open without --limit sends no limit, and the panel fills
    // REQUIREMENT_LIMIT_DEFAULT (requirementCommands.ts); the partial merge reads that same constant.
    const w = await world();
    const out = await cli(["requirement", "open", "--idea", "build a thing", "--group", "g-new", "--json"], w.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(w.posts()[0]?.payload).not.toHaveProperty("limit");
  });

  it("an unknown or invalid axis is named in words and nothing is sent", async () => {
    const w = await world();
    const unknown = await cli(open("{\"tokens\":9,\"budget\":1}").slice(0, -1), w.dir);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("\"budget\"");
    expect(unknown.stderr).toContain("tokens, activeMs, attempts, sessions");
    expect(unknown.stderr).not.toContain("payload.limit");
    const bad = await cli(open("{\"attempts\":1.5}").slice(0, -1), w.dir);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("attempts");
    expect(bad.stderr).toContain("the requirement's default fills the rest");
    expect(w.posts()).toEqual([]);
  });

  it("help says a partial object is taken and what fills the rest", async () => {
    const w = await world();
    const out = await cli(["requirement", "open", "--help"], w.dir);
    expect(out.stdout).toMatch(/partial one.*default/);
  });
});
