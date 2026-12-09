// Tester follow-up F §1 (#195, human ruling 「要改」) made the context hand-off threshold optional for confirm.
// Rewritten for #644 round eight (spec docs/superpowers/specs/2026-12-09-context-observation-and-handoff-delivery-design.md
// §2.3 O5, §4 finding 10): #195's premise changed -- the person ruled 2026-12-09 to activate rather than retire the context
// protocol (grant 「批准改写所有必要的判据」). These criteria used to pin "not active (no installed agent reports context
// usage)"; they now pin that a threshold is active under a worker profile that observes context in realtime, and that no
// threshold means off. `group confirm` and `proposal show` say so in their human output; their JSON is unchanged.
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { world } from "./fixtures/world.js";

useFakePanels();

const OFF = "context hand-off: off (no threshold is set; --handoff-at-context-tokens is optional)";
const active = (threshold: number): string =>
  `context hand-off: active at ${threshold} context tokens under a worker profile that observes context in realtime; the task then continues from its hand-off (at most 3 times in a row); under any other profile nothing acts on it`;

describe("the CLI says when the context hand-off acts (#195, #644 round eight)", () => {
  it("proposal show says the hand-off is off with no threshold, and its JSON is unchanged", async () => {
    const w = await world();
    const shown = await cli(["proposal", "show", "g-alpha"], w.dir);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain(OFF);
    expect(shown.stdout).not.toContain("not active");
    const json = await cli(["proposal", "show", "g-alpha", "--json"], w.dir);
    expect(JSON.parse(json.stdout)).toMatchObject({ status: 200, body: { schema: "orca-proposal-view-v1", proposal: { contextPolicy: { handoffAtContextTokens: null } } } });
    expect(json.stdout).not.toContain("context hand-off");
  });

  it("group confirm with no threshold sends null and says the hand-off is off", async () => {
    const w = await world();
    const confirmed = await cli(["group", "confirm", "g-alpha"], w.dir);
    expect(confirmed.code).toBe(0);
    expect(confirmed.stdout).toContain(OFF);
    expect(w.posts().at(-1)!.payload).toMatchObject({ contextPolicy: { handoffAtContextTokens: null } });
  });

  // O-C7: a threshold is "active" under a realtime worker profile, no longer "recorded, but nothing acts on it".
  it("group confirm with a threshold says it is active under a realtime worker profile", async () => {
    const w = await world();
    const confirmed = await cli(["group", "confirm", "g-alpha", "--handoff-at-context-tokens", "90000"], w.dir);
    expect(confirmed.code).toBe(0);
    expect(confirmed.stdout).toContain(active(90000));
    expect(confirmed.stdout).not.toContain("not active");
  });

  it("the flag's help calls it optional and names when it acts", async () => {
    const help = await cli(["group", "confirm", "--help"], (await world()).dir);
    expect(help.stdout).toContain("--handoff-at-context-tokens");
    expect(help.stdout).toContain("optional: hand off at this many context tokens (acts under a worker profile that observes context in realtime)");
  });
});
