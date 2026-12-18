import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  markersRemaining,
  materialiseConflict,
  synthesizeReconcileContract,
  synthesizeReconcileContractOf,
} from "../../src/scheduler/reconcile.js";
import type { PlanTask } from "../../src/scheduler/planFile.js";
import { landingCommit } from "../../src/control/landingMessage.js";
import { contractObject, git, makeSandbox, seedConflictingCopy } from "./sandbox.js";

const side = (taskId: string): PlanTask => ({ taskId, contract: `/outside/${taskId}.json`, dependsOn: [] });

describe("spec 5.2: materialising a conflict and synthesizing its reconciliation contract", () => {
  it("materialises the conflict as a commit, because a fresh worktree cannot show it", async () => {
    // ccloop opens a clean detached worktree, and conflict state lives in the
    // index, not in any commit -- so an agent spawned the ordinary way sees
    // nothing to reconcile. Committing the conflicted tree turns the markers
    // into ordinary text the agent can read.
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const c = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);

      // Read out of the commit, not off disk: a marker sitting in the working
      // tree is exactly the state ccloop's fresh worktree would NOT show, so
      // asserting on the file would pass for an implementation that never
      // committed anything.
      expect(await git(f.copyPath, ["show", `${c.conflictCommit}:${f.path}`])).toContain("<<<<<<<");
      expect(c.conflictedPaths).toEqual([f.path]);
    } finally {
      await s.cleanup();
    }
  });

  it("enumerates one block per conflicting region, with each side's lines kept apart", async () => {
    // spec 5.1 splits the work four ways and gives "enumerate the conflict
    // blocks" to code, because the model's job is to classify each block and
    // the human's is to take the semantic leftovers -- neither can act on a
    // blob of file text. One region cannot tell "enumerate them" apart from
    // "return the first one", so the fixture conflicts in two places.
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const c = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);

      expect(c.blocks.map((b) => b.path)).toEqual([f.path, f.path]);
      // "ours" is W's tip, which the merge checked out first; "theirs" is the
      // incoming attempt. Getting these the wrong way round would hand the
      // reconciler a contract that attributes each side's intent to the other.
      expect(c.blocks.map((b) => b.ours)).toEqual([["two-target"], ["nine-target"]]);
      expect(c.blocks.map((b) => b.theirs)).toEqual([["two-copy"], ["nine-copy"]]);
      expect(c.blocks[0].startLine).toBeLessThan(c.blocks[1].startLine);
    } finally {
      await s.cleanup();
    }
  });

  it("writes the synthesized contract into runsDir, outside the target repo", async () => {
    // Which is why it needs no exception to section 2.3's up-front rejection.
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const conflict = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);
      const contracts = new Map<string, unknown>([
        ["T1", await contractObject(s, "T1", { goal: "rename the helper", targetPaths: [f.path], requiredChecks: ["true"] })],
        ["T2", await contractObject(s, "T2", { goal: "inline the helper", targetPaths: [f.path], requiredChecks: ["false"] })],
      ]);

      const r = await synthesizeReconcileContract(side("T1"), side("T2"), contracts, s.runsDir, conflict);

      expect("path" in r && r.path.startsWith(s.runsDir)).toBe(true);
      const written = JSON.parse(await readFile((r as { path: string }).path, "utf8")) as {
        objective: { goal: string };
        context: { repoPath: string; targetPaths: string[] };
        verification: { requiredChecks: string[] };
      };
      // The reconciliation runs in the copy, never in the person's repository
      // (spec 4.2.1), and it runs against the two sides' checks together
      // (5.1's third row) -- both are facts about the file, so both are read
      // back out of the file.
      expect(written.context.repoPath).toBe(f.copyPath);
      expect(written.context.targetPaths).toEqual([f.path]);
      expect(written.verification.requiredChecks.sort()).toEqual(["false", "true"]);
      expect(written.objective.goal).toContain("rename the helper");
      expect(written.objective.goal).toContain("inline the helper");
    } finally {
      await s.cleanup();
    }
  });

  it("keeps the contract inside runsDir even when a taskId is shaped like a path escape", async () => {
    // The placement above is the whole reason 2.3 needs no exception for this
    // file, and taskId is a free string out of a plan file: a "../.." in it
    // would otherwise put a contract wherever the plan's author aimed it,
    // including back inside targetRepo.
    //
    // 🔴 Three levels of "..", measured rather than guessed. Two is not enough
    // and this criterion shipped decorative with it: the filename starts
    // "contract-reconcile-", so path.join's first ".." only pops that segment
    // back off and the result lands in runsDir either way. Mutation M-SLUG
    // (replace the sanitiser with the identity function) passed against the
    // two-level version and fails against this one.
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const conflict = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);
      const escape = "../../../escape";
      const contracts = new Map<string, unknown>([
        [escape, await contractObject(s, "T1", { goal: "one side", targetPaths: [f.path], requiredChecks: ["true"] })],
        ["T2", await contractObject(s, "T2", { goal: "other side", targetPaths: [f.path], requiredChecks: ["true"] })],
      ]);

      const r = await synthesizeReconcileContract(side(escape), side("T2"), contracts, s.runsDir, conflict);

      expect("path" in r && r.path.startsWith(s.runsDir)).toBe(true);
      expect((r as { path: string }).path).not.toContain("..");
    } finally {
      await s.cleanup();
    }
  });
});

// Task setup spec 2026-11-04 §4.6 (controller addendum): a reconciliation runs the sides' required checks in a fresh copy,
// so its contract carries the sides' setup -- their union, first-seen, each command once -- and omits the key when no
// side has any (spec §4.2: absent, never []). Both builders: the two-sided one and the N-ary one.
describe("task setup spec §4.6: a reconciliation contract carries the sides' setup", () => {
  async function written(build: "two" | "many", setups: Array<string[] | undefined>): Promise<Record<string, unknown>> {
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const conflict = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);
      const ids = setups.map((_setup, index) => `T${index + 1}`);
      const contracts = new Map<string, unknown>();
      for (const [index, taskId] of ids.entries()) {
        const object = await contractObject(s, taskId, { goal: `side ${taskId}`, targetPaths: [f.path], requiredChecks: ["true"] }) as { context: Record<string, unknown> };
        const setup = setups[index];
        contracts.set(taskId, setup === undefined ? object : { ...object, context: { ...object.context, setupCommands: setup } });
      }
      const r = build === "two"
        ? await synthesizeReconcileContract(side(ids[0]!), side(ids[1]!), contracts, s.runsDir, conflict)
        : await synthesizeReconcileContractOf(side(ids[0]!), ids.slice(1).map(side), contracts, s.runsDir, conflict);
      if (!("path" in r)) throw new Error(r.escalate);
      return (JSON.parse(await readFile(r.path, "utf8")) as { context: Record<string, unknown> }).context;
    } finally {
      await s.cleanup();
    }
  }

  it("two sides: carries the union, first-seen, de-duplicated", async () => {
    // Mutation "drop the copy in synthesizeReconcileContract" -> undefined, red.
    expect((await written("two", [["npm ci", "make gen"], ["npm ci", "pip install -e ."]])).setupCommands).toEqual(["npm ci", "make gen", "pip install -e ."]);
  });

  it("two sides: omits it when no task has setup", async () => {
    expect(Object.hasOwn(await written("two", [undefined, undefined]), "setupCommands")).toBe(false);
  });

  it("N sides: carries the union, first-seen, de-duplicated", async () => {
    // Mutation "drop the copy in synthesizeReconcileContractOf" -> undefined, red.
    expect((await written("many", [undefined, ["npm ci"], ["make gen", "npm ci"]])).setupCommands).toEqual(["npm ci", "make gen"]);
  });

  it("N sides: omits it when no task has setup", async () => {
    expect(Object.hasOwn(await written("many", [undefined, undefined, undefined]), "setupCommands")).toBe(false);
  });
});

describe("spec 5.2 step 4: the reconciled tree's landing commit (#720: one commit, not a merge)", () => {
  it("lands the reconciled tree as one commit whose only parent is the W tip", async () => {
    // Hand-constructing git history is the most fragile step in this design, so
    // the criterion measures the object that comes out rather than the sequence
    // of commands that made it.
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const conflict = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);
      // Any tree in the copy would do; the conflict commit's is the one a real
      // reconciliation starts from, and using a tree that is NOT the tree of
      // either parent is what makes the third assertion able to fail.
      const tree = (await git(f.copyPath, ["rev-parse", `${conflict.conflictCommit}^{tree}`])).trim();

      const sha = await landingCommit(f.copyPath, tree, f.wTip, "a: goal\n\nOrca-Run: run-1");

      const parents = (await git(f.copyPath, ["rev-list", "--parents", "-n", "1", sha]))
        .trim()
        .split(" ")
        .slice(1);
      // #720 (squash landing spec §4): the task is the unit of history; the attempt is named by a trailer, never a parent.
      // mutation: commit-tree with `-p <incoming>` as well -> two parents, red
      expect(parents).toEqual([f.wTip]);
      expect((await git(f.copyPath, ["log", "-1", "--format=%B", sha])).trim()).toBe("a: goal\n\nOrca-Run: run-1");
      expect((await git(f.copyPath, ["rev-parse", `${sha}^{tree}`])).trim()).toBe(tree);
    } finally {
      await s.cleanup();
    }
  });
});

describe("spec 5.1 third row: the one condition neither side's checks express", () => {
  it("names the files a reconciled commit still has conflict markers in", async () => {
    // Verification is code's job, and this is the check ccloop cannot make:
    // neither task's requiredChecks was written to notice a conflict marker,
    // so an agent that "resolves" a conflict by committing the markers
    // verbatim passes all of them. Without this the markers reach W.
    const s = await makeSandbox();
    try {
      const f = await seedConflictingCopy(s);
      const c = await materialiseConflict(f.copyPath, f.wTip, f.incomingRef);

      expect(await markersRemaining(f.copyPath, c.conflictCommit, c.conflictedPaths)).toEqual([f.path]);
      // A function that returned its argument would pass the line above and
      // would also refuse every reconciliation there is, so the clean case is
      // measured too -- against W's own tip, which by construction has none.
      expect(await markersRemaining(f.copyPath, f.wTip, c.conflictedPaths)).toEqual([]);
      // Deleting a conflicted file is a legitimate resolution, and a deleted
      // file certainly contains no markers. Reported as an error, this branch
      // would turn a correct reconciliation into an escalation.
      expect(await markersRemaining(f.copyPath, f.wTip, ["does/not/exist.ts"])).toEqual([]);
    } finally {
      await s.cleanup();
    }
  });
});
