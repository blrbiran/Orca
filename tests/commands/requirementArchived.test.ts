// Session 3cfc2e73, issue #132: a requirement write the CLI cannot pin on an archived group answers group-archived.
import { describe, expect, it } from "vitest";
import { cli, useFakePanels } from "./fixtures/fakePanel.js";
import { H, world } from "./fixtures/world.js";

useFakePanels();

describe("requirement writes on an archived group (#132)", () => {
  const view = (archived: boolean, requirement: { roundNo: number | null; draftNo: number | null }, drafts: unknown[] = []) => ({
    "GET groups/g-alpha/requirement": { status: 200, body: { schema: "orca-requirement-view-v1", summary: { groupId: "g-alpha", commandRevision: 5, archived, requirement }, rounds: [], drafts } },
  });

  it("feedback, accept and answer answer group-archived (not requirement-no-draft/no-round) and send nothing", async () => {
    const w = await world({}, view(true, { roundNo: null, draftNo: null }));
    for (const argv of [["requirement", "feedback", "g-alpha", "--text", "t"], ["requirement", "accept", "g-alpha"], ["requirement", "answer", "g-alpha", "--answer", "q1"]]) {
      const out = await cli([...argv, "--json"], w.dir);
      expect([out.code, out.json().body.error.code], argv.join(" ")).toEqual([1, "group-archived"]);
    }
    expect(w.posts()).toEqual([]);
  });

  // #355 review (minor 8): on a closed group the panel's gate answers group-closed, so the CLI's own refusal names it too,
  // with unclose (unarchive is refused on a closed group).
  it("on a closed group the same writes answer group-closed and name unclose", async () => {
    const w = await world({}, { "GET groups/g-alpha/requirement": { status: 200, body: { schema: "orca-requirement-view-v1",
      summary: { groupId: "g-alpha", commandRevision: 5, state: "done", archived: true, archiveKind: "closed", requirement: { roundNo: null, draftNo: null } }, rounds: [], drafts: [] } } });
    const out = await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    // mutation: missing() answers group-archived for either kind -> red here
    expect([out.code, out.json().body.error.code]).toEqual([1, "group-closed"]);
    expect(JSON.stringify(out.json().body.error)).toContain("orca group unclose g-alpha");
    expect(w.posts()).toEqual([]);
  });

  it("accept on an archived group whose draft has no output yet answers group-archived", async () => {
    const w = await world({}, view(true, { roundNo: 1, draftNo: 1 }, [{ draftNo: 1, state: "drafting", draftHash: null }]));
    const out = await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "group-archived"]);
  });

  it("the same reads on a group that is not archived still answer requirement-no-draft", async () => {
    const w = await world({}, view(false, { roundNo: null, draftNo: null }));
    const out = await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "requirement-no-draft"]);
  });

  it("accept on the failed current draft points to group recovery", async () => {
    const w = await world({}, view(false, { roundNo: 1, draftNo: 3 }, [{ draftNo: 3, state: "failed", draftHash: null }]));
    const out = await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "requirement-no-draft"]);
    // Ruling (2026-12-01, tester #515 follow-up): the assertion is the copyable command, not a literal "next: " prefix.
    // "next:" is the CLI's stderr convention (output.ts prints `orca: next: <command>` for a CommandDef's `next`), and it
    // never appears in a JSON error body; the earlier form only passed because the message text itself embedded the
    // prefix, and 2f579e34's rewrite of `noDraftOutput` dropped it while keeping the exit. What must hold is that the
    // refusal names the command that recovers.
    expect(JSON.stringify(out.json().body.error)).toContain("orca recovery retry --group g-alpha");
    expect(w.posts()).toEqual([]);
  });

  // Tester #515 (2026-12-02): an exhausted split had two exits -- accept said `recovery retry`, brief and show said
  // `revise`; all three were made to name revise alone. Ruling (human, 2026-12-03, session c9926f89): a recovery retry
  // drafts a new split whose prompt names why the last ones were handed back (requirementSplitGraphFailure.test.ts pins
  // that), so it is offered FIRST, and revise second, for when the requirement itself must change -- in all three places.
  // Mutation (seen red): put revise before recovery retry in noDraftOutput -> red; drop the retry -> red.
  it("accept on an exhausted split names recovery retry, then revise, as brief and show do", async () => {
    const w = await world({}, view(false, { roundNo: 1, draftNo: 3 }, [{ draftNo: 3, state: "failed", reasonCode: "split-validation-exhausted", draftHash: null }]));
    const out = await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    expect([out.code, out.json().body.error.code]).toEqual([1, "requirement-no-draft"]);
    const error = JSON.stringify(out.json().body.error);
    const retry = error.indexOf("split it again with orca recovery retry --group g-alpha (the model sees why it was handed back)");
    const revise = error.indexOf("when the requirement itself must change, orca requirement revise g-alpha --round 1 --file <path>");
    expect(retry).toBeGreaterThan(-1);
    expect(revise).toBeGreaterThan(retry);
    expect(w.posts()).toEqual([]);
  });

  it("with a draft present the CLI still sends, so the panel's own archive gate answers", async () => {
    const w = await world({}, view(true, { roundNo: 1, draftNo: 1 }, [{ draftNo: 1, state: "awaiting-review", draftHash: H.draft }]));
    await cli(["requirement", "accept", "g-alpha", "--json"], w.dir);
    expect(w.posts().map((post) => post.path)).toEqual(["groups/g-alpha/requirement/accept"]);
  });
});
