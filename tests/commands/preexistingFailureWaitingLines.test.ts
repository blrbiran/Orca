// Tester #402: an unanswered pre-existing failure left a 5/5 group silently at `review` -- `group brief` showed no
// waiting item, and the answer command demanded the report's whole sentence. The brief now prints one line per
// unanswered row with the copyable answer command; a brief without the key prints nothing new.
import { describe, expect, it } from "vitest";
import { cli, fakePanel, useFakePanels } from "./fixtures/fakePanel.js";

useFakePanels();

const SUMMARY = { schema: "orca-control-summary-v1", epoch: "e", changeSeq: 1, resetRequired: false, groups: [{ groupId: "g-alpha", repoId: "repo-1", state: "review", commandRevision: 7 }] };
const BRIEF = { schema: "orca-group-brief-v1", groupId: "g-alpha", state: "review", commandRevision: 7 };
const WAITING = [
  { command: "`npm test` reports unrelated queue flakes", answerable: true, reportedBy: 1 },
  { command: "`npm run lint` fails on generated files", answerable: false, reportedBy: 2 },
  // Tester #504: on a finished group the row is recorded; only a review rerun would read an answer.
  { command: "`npm run build` failed at the base", answerable: false, onlyRerunUsesIt: true, reportedBy: 1 },
];
// Paid acceptance (session f2558b8e, 2026-12-03): #504 kept the answer command on every finished group "for a rerun", but
// review-rerun takes only a review that did not pass, so a done group whose review passed (or an archived one) printed a
// command whose answer nothing would ever read. This brief carries no not-passed review: the row is a fact, no command.
// (Criterion rewritten with that fix; #504's intent -- a finished row never says it waits -- is asserted unchanged below.)
const RECORDED = "A pre-existing failure is recorded (the group is finished; no review will read an answer): `npm run build` failed at the base";

describe("group brief (#402)", () => {
  it("removes terminal control sequences from reported explanations", async () => {
    const panel = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, preexistingFailuresWaiting: [{ command: "npm test", answerable: true, reportedBy: 1, explanations: [{ taskId: "a", runId: "run-a", said: "network\u001b[2J\u0007\u0008 failed" }] }] } } });
    const out = await cli(["group", "brief", "g-alpha"], panel.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout).toContain("Reported explanation for npm test by task a (run run-a): network failed");
    expect(out.stdout).not.toContain("\u001b");
    expect(out.stdout).not.toContain("\u0007");
  });

  it("bounds multiline explanations while retaining later text", async () => {
    const said = Array.from({ length: 200 }, (_, i) => `line${i}`).join("\n");
    const panel = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, preexistingFailuresWaiting: [{ command: "npm test", answerable: true, reportedBy: 1, explanations: [{ taskId: "a", runId: "run-a", said }] }] } } });
    const out = await cli(["group", "brief", "g-alpha"], panel.dir);
    const lines = out.stdout.split("\n").filter((line) => line.startsWith("Reported explanation"));
    expect(lines.length).toBeLessThanOrEqual(16);
    expect(lines.join("\n")).toContain("line199");
    expect(lines.join("\n")).toContain("\\n");
  });

  it("attributes each line of a multiline explanation", async () => {
    const panel = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, preexistingFailuresWaiting: [{ command: "npm test", answerable: true, reportedBy: 1, explanations: [{ taskId: "a", runId: "run-a", said: "first\nsecond" }] }] } } });
    const out = await cli(["group", "brief", "g-alpha"], panel.dir);
    expect(out.stdout.split("\n")).toEqual(expect.arrayContaining([
      "Reported explanation for npm test by task a (run run-a): first",
      "Reported explanation for npm test by task a (run run-a): second",
    ]));
  });

  it("prints attributed explanations on separate lines", async () => {
    const waiting = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, preexistingFailuresWaiting: [{ command: "npm test", answerable: true, reportedBy: 2, explanations: [{ taskId: "a", runId: "run-a", said: "npm test, first failure" }, { taskId: "b", runId: "run-b", said: "npm test, second failure" }] }] } } });
    const out = await cli(["group", "brief", "g-alpha"], waiting.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout.split("\n")).toEqual(expect.arrayContaining([
      "Reported explanation for npm test by task a (run run-a): npm test, first failure",
      "Reported explanation for npm test by task b (run run-b): npm test, second failure",
    ]));
  });

  it("prints one line per unanswered pre-existing failure, with the answer command only when it is answerable", async () => {
    const waiting = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, preexistingFailuresWaiting: WAITING } } });
    const out = await cli(["group", "brief", "g-alpha"], waiting.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: drop `...preexistingFailureWaitingLines(field(body, "preexistingFailuresWaiting"))` -> no line, red
    // #719: the answer is optional -- nothing waits on it; without one the review judges by the accepted requirement.
    // Tester #609: the line a person copies must carry --as-person; without it the socket refuses with
    // `control-person-token-required`. Ruling (2026-12-01): the assertion changes with the fix, not around it.
    expect(out.stdout.split("\n")).toEqual(expect.arrayContaining([
      // Tester #719 (remainder): the optional line offers allow-fix alone; relative restates the accepted requirement.
      "A pre-existing failure is reported; answering is optional (without an answer the requirement review judges it by the accepted requirement; answer allow-fix only to permit the change that repaired it): `npm test` reports unrelated queue flakes; orca group preexisting-failure g-alpha --command \"npm test\" --answer allow-fix --as-person",
      "A pre-existing failure is reported for information only (no requirement review to answer): `npm run lint` fails on generated files",
      RECORDED,
    ]));
    // #504: a finished group's row never offers the open answer; with no review to rerun it names no answer command either.
    expect(RECORDED).not.toContain("answering is optional");
    expect(RECORDED).not.toContain("orca group preexisting-failure");
    expect(out.stdout).not.toContain("edit-requirement>\"");
    const plain = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: BRIEF } });
    expect((await cli(["group", "brief", "g-alpha"], plain.dir)).stdout).not.toContain("pre-existing failure");
  });

  it("a done group's brief records its row instead of saying it waits (#504)", async () => {
    const done = { ...SUMMARY, groups: [{ ...SUMMARY.groups[0], state: "done" }] };
    const p = await fakePanel({ "GET summary": { status: 200, body: done },
      "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, state: "done", preexistingFailuresWaiting: [{ command: "npm test", answerable: false, onlyRerunUsesIt: true, reportedBy: 1 }] } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: print the open-answer line whenever the entry is unanswered -> "answering is optional", red
    expect(out.stdout).not.toContain("answering is optional");
    expect(out.stdout).toContain("A pre-existing failure is recorded");
  });

  // Paid acceptance (session f2558b8e, 2026-12-03): a done group whose review passed, and an archived one, printed
  // `orca group preexisting-failure ... --answer ...` beside `"answerable":false`; review-rerun refuses both, so that
  // answer would never be read. The fact stays (what was red, who reported it); the answer command is named only while a
  // review that did not pass can be rerun to read it, with the rerun step after it.
  const doneBrief = (extra: Record<string, unknown>) => fakePanel({ "GET summary": { status: 200, body: { ...SUMMARY, groups: [{ ...SUMMARY.groups[0], state: "done" }] } },
    "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF, state: "done", ...extra,
      preexistingFailuresWaiting: [{ command: "npm test", answerable: false, onlyRerunUsesIt: true, reportedBy: 1, explanations: [{ taskId: "T1", runId: "run-1", said: "flaky on the base" }] }] } } });
  it.each([
    ["review passed", { requirementReview: { state: "passed", rounds: [] }, archived: false }, "A pre-existing failure is recorded (the group is finished, its requirement review passed; no review will read an answer): npm test"],
    ["archived, review not passed", { requirementReview: { state: "not-passed", rounds: [] }, archived: true }, "A pre-existing failure is recorded (the group is finished and archived; no review will read an answer): npm test"],
  ])("a finished group with no review to rerun (%s) keeps the fact and names no answer command", async (_label, extra, line) => {
    const out = await cli(["group", "brief", "g-alpha"], (await doneBrief(extra)).dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: keep the answer command on every finished row (the #504 line) -> red
    expect(out.stdout).not.toContain("orca group preexisting-failure");
    expect(out.stdout.split("\n")).toContain(line);
    expect(out.stdout).toContain("Reported explanation for npm test by task T1 (run run-1): flaky on the base");
  });

  it("a finished group whose review did not pass keeps the answer command, then the rerun that reads it", async () => {
    const out = await cli(["group", "brief", "g-alpha"], (await doneBrief({ requirementReview: { state: "not-passed", rounds: [] }, archived: false })).dir);
    expect(out.code, out.stderr).toBe(0);
    // mutation: drop the answer command on every finished row -> red
    expect(out.stdout.split("\n")).toContain("A pre-existing failure is recorded; a review-rerun would use this answer: npm test; orca group preexisting-failure g-alpha --command \"npm test\" --answer <allow-fix|relative|edit-requirement> --as-person; then orca group review-rerun g-alpha --note '<after answering the pre-existing failure>'");
  });

  // Tester #599: after answering, the brief names the step that makes the answer count, from the group's own state --
  // recheck only when the acceptance failed (it refuses otherwise), review-rerun only when the review did not pass (it
  // refuses otherwise). Mutations (each seen red): drop the recheck step -> case 1 red; drop the rerun step -> cases 1 and
  // 2 red; name both unconditionally -> case 3 red.
  it.each([
    [{ result: "failed", tip: "abc", commands: [] }, { state: "not-passed", rounds: [] }, "; then orca group recheck g-alpha, then orca group review-rerun g-alpha --note '<after answering the pre-existing failure>'"],
    [undefined, { state: "not-passed", rounds: [] }, "; then orca group review-rerun g-alpha --note '<after answering the pre-existing failure>'"],
    [undefined, undefined, ""],
  ])("names what to run after answering (acceptance %j, review %j)", async (acceptance, requirementReview, after) => {
    const p = await fakePanel({ "GET summary": { status: 200, body: SUMMARY }, "GET groups/g-alpha/brief": { status: 200, body: { ...BRIEF,
      ...(acceptance === undefined ? {} : { acceptance }), ...(requirementReview === undefined ? {} : { requirementReview }),
      preexistingFailuresWaiting: [{ command: "npm test", answerable: true, reportedBy: 1 }] } } });
    const out = await cli(["group", "brief", "g-alpha"], p.dir);
    expect(out.code, out.stderr).toBe(0);
    expect(out.stdout.split("\n")).toContain(
      `A pre-existing failure is reported; answering is optional (without an answer the requirement review judges it by the accepted requirement; answer allow-fix only to permit the change that repaired it): npm test; orca group preexisting-failure g-alpha --command "npm test" --answer allow-fix --as-person${after}`);
  });
});
