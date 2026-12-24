// Tester follow-up G spec §2.5 (plan Part B, O5): a task that reached its pause line -- min(10x its expectation, half the
// group limit) -- waits for a person or an orchestrating agent. "continue" moves the line to the next multiple, never
// letting the task take more than half of what the group had left at the decision, and continues the task with its work
// and the decision's note; "stop" ends the task and the group goes on. A task with no expectation never pauses.
import { describe, expect, it } from "vitest";
import { readGroupActivity } from "../../src/control/activity.js";
import { readStartEnvelope } from "../../src/control/executionDriver.js";
import { pauseLineFor } from "../../src/control/expectationModel.js";
import { readGroup, readWork } from "../../src/control/queries.js";
import { readWebGroup } from "../../src/control/webService.js";
import { deliverScheduledStart } from "../../src/control/webDispatch.js";
import { VERB_ACCESS } from "../../src/panel/humanOnly.js";
import type { StartEnvelope } from "../../src/control/executionPort.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { withCommandContext } from "../../src/control/commandClient.js";
import { readControlGroup, readControlSummary, readGroupSummary } from "../../src/panel/controlViews.js";
import { formatWithUnestimated } from "../../src/commands/domains/verbs.js";
import { loadScaledMs } from "../helpers/loadScale.js";

type Harness = Awaited<ReturnType<typeof driverHarness>>;
const M = 1_000_000;
const NOTE = { text: "finish the parser; skip the docs", scope: "next-attempt" as const };

async function paused(tasks: string[], limit: number, usedTokens = 10 * M, dependsOn: Record<string, string[]> = {}): Promise<{ t: Harness; driver: ReturnType<Harness["driver"]>; first: string; knobs: { exhausted: boolean } }> {
  const knobs = { exhausted: true };
  const t = await driverHarness(tasks.map(taskId => ({ taskId, ...(dependsOn[taskId] ? { dependsOn: dependsOn[taskId] } : {}) })), {
    tokenPolicy: "optional-v1", modelVersion: "followup-g",
    behaviour: (id) => knobs.exhausted && id === "a" ? "exhausted" : "stoppable",
    workTokens: (id) => id === "a" && knobs.exhausted ? usedTokens : 10,
    liveCeilingStop: (id: string, envelope: StartEnvelope) => knobs.exhausted && id === "a" && envelope.liveCeiling !== undefined
      ? { revision: 1, tokens: envelope.liveCeiling.tokens, cause: "pause-line" as const, observedTokens: usedTokens, phase: "execute" as const, at: "mid-call" as const } : undefined,
  });
  const limitNow = readWebGroup(t.h.store, "g").ledger.groupLimit;
  t.service.setLimit(t.h.command("set-limit", { limit: { ...limitNow, tokens: limit } }));
  const work = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
  work.tokenIntent = { tokens: M, hard: false, provenance: "human", estimateId: null };
  t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(work));
  const driver = t.driver();
  let first = await t.claim();
  if (t.body(first).taskId !== "a") first = await t.claim();
  await t.until(driver, () => t.body(first).state === "settled-recoverable", 200);
  expect(readWork(t.h.store, "g", "a")).toMatchObject({ status: "blocked", usagePause: { multiple: 1 } });
  return { t, driver, first, knobs };
}
const decide = (t: Harness, payload: Record<string, unknown>, taskId = "a") => t.service.usagePauseDecide(t.h.taskCommand("usage-pause-decide", taskId, payload as never));

describe("the pause line formula (spec §2.5, plan O5)", () => {
  it("each continue moves to the next multiple of 10x, never more than half of what the group had left", () => {
    expect(pauseLineFor({ expectationTokens: M, multiple: 1, groupLimitTokens: 20 * M, taskUsedAtDecision: 0, groupUsedAtDecision: 0 })).toBe(10 * M);
    expect(pauseLineFor({ expectationTokens: M, multiple: 1, groupLimitTokens: 8 * M, taskUsedAtDecision: 0, groupUsedAtDecision: 0 })).toBe(4 * M);
    // Ruling (2026-11-13, tester follow-up J, #300): 「无限制组不要暂停线」 with 「这一轮允许改写必要判据」 -- a group with no
    // token limit has no pause line (was 10kE).
    expect(pauseLineFor({ expectationTokens: M, multiple: 3, groupLimitTokens: null, taskUsedAtDecision: 0, groupUsedAtDecision: 0 })).toBeNull();
    expect(pauseLineFor({ expectationTokens: M, multiple: 2, groupLimitTokens: 20 * M, taskUsedAtDecision: 10 * M, groupUsedAtDecision: 14 * M })).toBe(13 * M);
  });
  it("an orchestrating agent may decide, as it may continue a task", () => {
    expect(VERB_ACCESS["usage-pause-decide"]).toBe("any");
  });
});

describe("deciding on a paused task (spec §2.5)", { timeout: loadScaledMs(300_000) }, () => {
  it("continue moves the line and continues the task with its work and the note", async () => {
    const { t, driver, first, knobs } = await paused(["a"], 20 * M);
    try {
      const answer = decide(t, { decision: "continue", note: NOTE });
      // used 10M, the group had 10M left: min(20M, 10M + 5M).
      expect(answer).toMatchObject({ result: { kind: "usage-pause-decided", taskId: "a", decision: "continue", nextLine: 15 * M } });
      expect(readWork(t.h.store, "g", "a")).toMatchObject({ status: "ready", pauseLine: { multiple: 2, taskUsedAtDecision: 10 * M } });
      expect(readWork(t.h.store, "g", "a")).not.toHaveProperty("usagePause");
      expect(readGroupActivity(t.h.store, "g", 50).find(e => e.kind === "usage-pause-decided")?.body).toMatchObject({ decision: "continue", nextLine: 15 * M });
      knobs.exhausted = false;
      await driver.round();
      const claimed = await deliverScheduledStart(t.dispatch, "g");
      if (claimed.kind !== "claimed") throw new Error(JSON.stringify(claimed));
      const second = claimed.runId;
      expect(t.body(second).liveCeiling).toMatchObject({ cause: "pause-line", tokens: 5 * M });
      for (let i = 0; i < 400 && t.body(second).drive?.prepared !== true; i++) await driver.round();
      const envelope = readStartEnvelope(t.h.store, t.body(second));
      expect(envelope.work.kind === "loop" ? envelope.work.operatorNote : null).toEqual(NOTE);
      expect(envelope.inputCheckpoint).not.toBeNull();
      expect(first).not.toBe(second);
      expect(readWork(t.h.store, "g", "a")).not.toHaveProperty("pendingOperatorNote");
      // Tester #294 (follow-up J): the continued run carries the note on its top level; its group and the summary still read.
      // mutation: drop operatorNote from persistedRunSchema (controlViews.ts) -> run-invalid:<run>, red
      expect(readControlGroup(t.h.store, "epoch", "g").summary.groupId).toBe("g");
      expect(readControlSummary(t.h.store, "epoch", null)).not.toHaveProperty("unreadable");
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("continue with no room left is refused by name and changes nothing", async () => {
    const { t, driver } = await paused(["a"], 20 * M);
    try {
      const group = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body));
      group.used.tokens = group.limit.tokens;
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify(group));
      const before = JSON.stringify(readWork(t.h.store, "g", "a"));
      // Ruling (2026-11-13, tester follow-up J, #305): 「这一轮允许改写必要判据」 -- the refusal for a group with too little left is
      // its own code now, and names the command that answers it; usage-pause-no-headroom is left for a task with no expectation.
      // mutation: refuse with usage-pause-no-headroom again -> red
      const refused = decide(t, { decision: "continue" }) as { error: { code: string; message: string } };
      expect(refused).toMatchObject({ error: { code: "usage-pause-group-headroom", message: expect.stringContaining("orca group set-limit g") } });
      expect(JSON.stringify(readWork(t.h.store, "g", "a"))).toBe(before);
      // Session c9926f89: the refusal names a number to copy, not `<a higher limit>`, and that number is enough: with the
      // limit raised to it, continue moves the line to the whole next multiple (10M used of a 1M expectation: 20M).
      // mutation: print `<a higher limit>` again -> no number, red; print the current limit -> continue refused again, red
      const raise = /orca group set-limit g --limit (\d+) --as-person$/.exec(refused.error.message)?.[1];
      expect(raise, refused.error.message).toBeDefined();
      // Raised in the body, as the used tokens above were set (the group reads as blocked to the set-limit service).
      t.h.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...group, limit: { ...group.limit, tokens: Number(raise) } }));
      expect(decide(t, { decision: "continue" })).toMatchObject({ result: { decision: "continue", nextLine: 20 * M } });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Tester #305 (follow-up J): the run overshot its 10M line to 34.7M (ccloop stops at a boundary), past the next multiple
  // (20M) too; that line was refused (20M <= 34.7M) for good, with the group 165M from its limit. The next line is now the
  // first multiple above what the task used, still capped by half the group's remainder.
  it("continue after an overshoot past the next multiple moves the line above what the task used", async () => {
    const used = 34_756_045;
    const { t, driver } = await paused(["a"], 200 * M, used);
    try {
      // mutation: drop floor(used / 10E) + 1 from the multiple -> 20M <= used, refused, red
      expect(decide(t, { decision: "continue" })).toMatchObject({ result: { decision: "continue", nextLine: 40 * M } });
      expect(readWork(t.h.store, "g", "a")).toMatchObject({ status: "ready", pauseLine: { multiple: 4, taskUsedAtDecision: used } });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Tester #432 (human 2026-11-24: 「按你的建议做」): a stopped task had no way out -- group show advertised
  // `orca task retry <g> <t> --as-person`, and retry refused it (task-not-retryable run-state:settled-recoverable). A
  // person's retry now takes it back, as a continue would: the line moves past what it used and its work is kept. An
  // agent's retry is refused by name: the stop was a person's or an agent's decision to spend no more, and only a person
  // reverses spending.
  it("a stopped task is retried by a person, with its line moved past what it used; an agent's retry is refused by name", async () => {
    const { t, driver, first, knobs } = await paused(["a", "b"], 40 * M);
    try {
      expect(decide(t, { decision: "stop" })).toMatchObject({ result: { decision: "stop" } });
      const before = JSON.stringify(readWork(t.h.store, "g", "a"));
      // mutation: drop the person check -> the agent's retry succeeds, red
      expect(t.service.retryTask(t.h.command("retry-task", { taskId: "a", runId: first }))).toMatchObject({ error: { code: "task-not-retryable", message: expect.stringContaining("usage-stopped-needs-person") } });
      expect(JSON.stringify(readWork(t.h.store, "g", "a"))).toBe(before);
      const command = t.h.command("retry-task", { taskId: "a", runId: first });
      // mutation: drop the usage-stopped branch -> task-not-retryable run-state:settled-recoverable, red
      const answer = withCommandContext(command.commandId, { client: "web", principal: "user:owner", personAuthority: true }, () => t.service.retryTask(command));
      expect(answer).toMatchObject({ result: { kind: "task-retried", taskId: "a", fromRunId: first } });
      // used 10M of a 40M group: the next line is min(20M, 10M + 15M) = 20M, as continue would set it.
      // mutation: leave the pause line where it was -> the next claim's ceiling is 10M <= used, red below
      expect(readWork(t.h.store, "g", "a")).toMatchObject({ status: "ready", pauseLine: { multiple: 2, taskUsedAtDecision: 10 * M } });
      expect(readWork(t.h.store, "g", "a")).not.toHaveProperty("usageStopped");
      expect(readGroupActivity(t.h.store, "g", 50).find(e => e.kind === "task-retried")?.body).toMatchObject({ fromRunId: first, reason: "usage-stopped" });
      knobs.exhausted = false;
      let second: string | null = null;
      for (let i = 0; i < 4 && second === null; i++) {
        await driver.round();
        const claimed = await deliverScheduledStart(t.dispatch, "g");
        if (claimed.kind === "claimed" && t.body(claimed.runId).taskId === "a") second = claimed.runId;
      }
      expect(second).not.toBeNull();
      expect(t.body(second!).liveCeiling).toMatchObject({ cause: "pause-line", tokens: 10 * M });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  it("stop ends the task and the group goes on", async () => {
    const { t, driver } = await paused(["a", "b"], 40 * M);
    try {
      expect(decide(t, { decision: "stop" })).toMatchObject({ result: { decision: "stop", nextLine: null } });
      expect(readWork(t.h.store, "g", "a")).toMatchObject({ status: "blocked", usageStopped: { principal: expect.any(String) } });
      expect(readWork(t.h.store, "g", "a")).not.toHaveProperty("usagePause");
      expect(readGroup(t.h.store, "g").stopped).toBe(false);
      expect(readWork(t.h.store, "g", "b").status).not.toBe("blocked");
      // The stopped task is never claimed again; the group's other work is.
      for (let i = 0; i < 3; i++) {
        await driver.round();
        const claimed = await deliverScheduledStart(t.dispatch, "g");
        if (claimed.kind === "claimed") expect(t.body(claimed.runId).taskId).toBe("b");
      }
      expect(t.h.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE work_item_id='a'").get()!.n).toBe(1);
      // A second decision finds nothing waiting.
      expect(decide(t, { decision: "continue" })).toMatchObject({ error: { code: "usage-pause-not-waiting" } });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Tester #432: after `decide-usage --decision stop` the group brief (the card's firstFailure; the brief is the summary)
  // said only `task-blocked`, with no way out, while the group read `running` with 0 runs. It names the stop and the retry
  // that gives the task a fresh claim, the same command `group show` prints (verbs.ts budgetStateLines).
  it("a stopped task's card names the stop and the retry group show names", async () => {
    const { t, driver, first } = await paused(["a", "b"], 40 * M);
    try {
      expect(decide(t, { decision: "stop" })).toMatchObject({ result: { decision: "stop" } });
      const next = "orca task retry g a --as-person";
      // mutation: treat predecessor alone as proof that a task is still paused -> the task view offers decide-usage.
      const budget = readControlGroup(t.h.store, "epoch", "g").workItems.find(item => item.taskId === "a")?.budgetState;
      expect.soft(JSON.stringify(budget)).not.toContain("decide-usage");
      expect(budget?.next).toEqual([next]);
      expect(readGroupSummary(t.h.store, "g").card!.firstFailure).toEqual({ taskId: "a", cause: "usage-stopped", next });
      const recovery = await t.service.recoveryRetry(t.h.runCommand("recovery-retry", first, { scope: "run", runId: first }));
      expect(recovery).toMatchObject({ error: { message: expect.stringContaining(next) } });
      await driver.stop();
    } finally { await t.h.dispose(); }
  });

  // Tester #432 (follow-up): `group show`'s next line offered "continue the group's ready tasks" while every other task
  // waited on the stopped one (nothing claimable). The view now says whether a task is claimable (the driver's own test,
  // nextClaimableTask), and the line names that exit only when one is.
  it("a stop's next line offers the group's ready tasks only when one is claimable", async () => {
    const show = (t: Harness) => formatWithUnestimated(readControlGroup(t.h.store, "epoch-test", "g")).split("\n");
    const waiting = await paused(["a", "b"], 40 * M, 10 * M, { b: ["a"] });
    try {
      expect(decide(waiting.t, { decision: "stop" })).toMatchObject({ result: { decision: "stop" } });
      // mutation: always answer true in budgetStateView -> the "or continue" line, red
      expect(readControlGroup(waiting.t.h.store, "epoch-test", "g").workItems.find(w => w.taskId === "a")!.budgetState!.groupHasClaimableTask).toBe(false);
      // Ruling: human approved rewriting necessary assertions (2026-12-18, #668): the retry is the server's
      // budgetState.next, rendered as sent; the ready-tasks exit is a note beside it.
      expect(show(waiting.t)).toContain("  next: orca task retry g a --as-person");
      expect(show(waiting.t)).not.toContain("  note: the group's other ready tasks can continue meanwhile");
      await waiting.driver.stop();
    } finally { await waiting.t.h.dispose(); }
    const free = await paused(["a", "b"], 40 * M);
    try {
      expect(readWork(free.t.h.store, "g", "b").status).toBe("ready");
      expect(decide(free.t, { decision: "stop" })).toMatchObject({ result: { decision: "stop" } });
      // mutation: always answer false in budgetStateView (or drop the clause in budgetStateLines) -> the exit is missing, red
      expect(show(free.t)).toEqual(expect.arrayContaining(["  note: the group's other ready tasks can continue meanwhile", "  next: orca task retry g a --as-person"]));
      await free.driver.stop();
    } finally { await free.t.h.dispose(); }
  });

  // Tester #300 (follow-up J), human: 「无限制组不要暂停线」. A task with an expectation in a group with no token limit got a
  // 10x pause-line ceiling at every claim, a hidden per-task limit in a group created as unlimited. It has none now.
  it("a task with an expectation in an unlimited group has no pause line: its claim carries no pause-line ceiling", async () => {
    const t = await driverHarness([{ taskId: "a" }], { tokenPolicy: "optional-v1", modelVersion: "followup-g", behaviour: () => "stoppable" });
    try {
      expect(readWebGroup(t.h.store, "g").ledger.groupLimit.tokens).toBeNull();
      const work = JSON.parse(String(t.h.store.db.prepare("SELECT body FROM work_items WHERE group_id='g' AND id='a'").get()!.body));
      work.tokenIntent = { tokens: M, hard: false, provenance: "human", estimateId: null };
      t.h.store.db.prepare("UPDATE work_items SET body=? WHERE group_id='g' AND id='a'").run(JSON.stringify(work));
      const runId = await t.claim();
      // mutation: drop `if (l === null) return null` from pauseLineFor -> liveCeiling { cause: "pause-line", tokens: 10M }, red
      // Ruling: human 2026-11-17 (tester #344) -- every run with no token number now carries a watch-only ceiling so `run
      // abandon` can stop it (stuck-runs spec S2); it bounds nothing, so "no pause-line ceiling" reads as "only that one".
      expect(t.body(runId).liveCeiling).toEqual({ revision: 1, tokens: Number.MAX_SAFE_INTEGER, cause: "group", deliveredRevision: 0, watchOnly: true });
      expect(t.body(runId).grant.work.tokens).toBeNull();
    } finally { await t.h.dispose(); }
  });

  it("a task with no expectation never pauses: its ceiling is the group's only", async () => {
    const t = await driverHarness([{ taskId: "a" }], { tokenPolicy: "optional-v1", modelVersion: "followup-g", behaviour: () => "stoppable" });
    try {
      const limit = readWebGroup(t.h.store, "g").ledger.groupLimit;
      t.service.setLimit(t.h.command("set-limit", { limit: { ...limit, tokens: 100 * M } }));
      const runId = await t.claim();
      expect(t.body(runId).liveCeiling.cause).toBe("group");
      expect(decide(t, { decision: "continue" })).toMatchObject({ error: { code: "usage-pause-not-waiting" } });
    } finally { await t.h.dispose(); }
  });
});
