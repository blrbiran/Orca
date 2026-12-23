import { describe, expect, it } from "vitest";
import { WebControlService } from "../../src/control/webService.js";
import { readControlGroup } from "../../src/panel/controlViews.js";
import { workAllocation, type Fixture } from "./fixtures/taskLoop.js";
import { webFixture } from "./fixtures/web.js";

/**
 * Final review C1 (2026-10-01): a loop task whose plan its labels chose (a plan file task with labels and no `plan`) is the
 * default kind of loop task. A set-task-loop that keeps its plan and inputs (W7's kept version) is a budget change, not a
 * plan change: it must keep the recipe's `chosenBy`. If it rewrote it to "explicit", the effective plan's bytes would
 * change and a budget-only change would retitle the task "chosen by hand". (The estimate-staleness half of this left with
 * the estimate step, spec 2026-12-21-retire-estimate-history-forecast-design.md D1.)
 */
const labelsLoop = { goal: "write a", successCondition: "a exists", targetPaths: ["a"], checks: ["true"] };
const fixture = () => webFixture(undefined, [{ taskId: "a", loop: labelsLoop, labels: ["bug"] }, { taskId: "c" }]);

const view = (h: Fixture) => readControlGroup(h.store, "epoch", "g");
const loopPlanOf = (h: Fixture) => view(h).workItems.find((w) => w.taskId === "a")!.loopPlan!;
/** A set-task-loop on task a keeping its plan; `goal` changes its inputs. */
function setLoop(h: Fixture, tokens: number, options: { goal?: string } = {}) {
  const current = loopPlanOf(h), work = workAllocation(h, "a").amount;
  return h.taskCommand("set-task-loop", "a", {
    baseLoopVersion: current.loopVersion, plan: current.planId,
    inputs: options.goal === undefined ? current.inputs : { ...current.inputs, goal: options.goal },
    work: { tokens, activeMs: work.activeMs, attempts: work.attempts },
  });
}

describe("set-task-loop on a loop task its labels chose (final review C1)", () => {
  it("a budget-only change leaves the title chosen by the label, not by hand", async () => {
    const h = await fixture();
    try {
      const service = new WebControlService(h.deps);
      expect(loopPlanOf(h)).toMatchObject({ planId: "bugfix", chosenBy: "labels", chosenByLabel: "bug" });
      expect(await service.setTaskLoop(setLoop(h, workAllocation(h, "a").amount.tokens! + 1))).toMatchObject({ result: { kind: "task-loop-set", loopVersion: 1 } });
      expect(loopPlanOf(h)).toMatchObject({ chosenBy: "labels", chosenByLabel: "bug", amended: false });
    } finally { await h.dispose(); }
  });

  it("a change of inputs is a person's choice: the recipe records it as explicit", async () => {
    const h = await fixture();
    try {
      const service = new WebControlService(h.deps);
      expect(await service.setTaskLoop(setLoop(h, workAllocation(h, "a").amount.tokens!, { goal: "write a, changed" })))
        .toMatchObject({ result: { kind: "task-loop-set", loopVersion: 1 } });
      expect(loopPlanOf(h)).toMatchObject({ chosenBy: "explicit", chosenByLabel: null, amended: true });
    } finally { await h.dispose(); }
  });
});
