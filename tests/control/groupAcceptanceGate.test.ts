/**
 * Tester follow-up E §5 (#241): the gate the done pass, the integration pass and a dependent's prerequisite read
 * (groupAcceptanceRecord.ts acceptanceSatisfied), on raw rows (it reads the DB only). A recorded acceptance answers by its
 * result; with none recorded, only a group that needs none by definition (at most one landed task, a multi-directory or a
 * folder group) is accepted -- a group with two landings waits for the acceptance pass.
 */
import { describe, expect, it } from "vitest";
import { markGroupsDone } from "../../src/control/groupDone.js";
import { prerequisiteDone } from "../../src/control/groupEdges.js";
import { acceptanceSatisfied } from "../../src/control/groupAcceptanceRecord.js";
import * as acceptanceRecord from "../../src/control/groupAcceptanceRecord.js";
import { groupComplete } from "../../src/control/integrationPass.js";
import type { ControlStore } from "../../src/control/store.js";
import { openTestStore } from "./fixtures/store.js";

const SHA = "b".repeat(40);

/** A keep-delivery review group (done once its tasks are, before §5) with `landed` tasks landed, each by its own run. */
function group(store: ControlStore, landed: number, body: Record<string, unknown> = {}): void {
  store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g',1,1,?)").run(JSON.stringify({ groupId: "g", planHash: "p".repeat(64), status: "review", stopped: false, ...body }));
  for (let index = 0; index < 2; index += 1) {
    store.db.prepare("INSERT INTO work_items(group_id,id,target_version,body) VALUES ('g',?,1,?)")
      .run(`t${index}`, JSON.stringify({ workItemId: `t${index}`, taskId: `t${index}`, kind: "task", status: "done", dependsOn: [] }));
    if (index < landed) store.db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,'g',?,1,0,?)")
      .run(`run-${index}`, `t${index}`, JSON.stringify({ runId: `run-${index}`, groupId: "g", taskId: `t${index}`, state: "settled", drive: { landedCommit: SHA } }));
  }
}
const status = (store: ControlStore) => (JSON.parse(String(store.db.prepare("SELECT body FROM groups WHERE id='g'").get()!.body)) as { status: string }).status;
const record = (result: string) => ({ acceptance: { tip: SHA, result, commands: [], at: 1 } });

describe("suite count evidence projection", () => {
  it("distinguishes an attempted suite from one with no recorded attempt", () => {
    // Mutation: omit the exits-length guard, falsely claiming that a suite ran.
    const project = (acceptanceRecord as Record<string, unknown>).suiteCountEvidenceOf as ((body: unknown) => { tip: { state: string } }) | undefined;
    expect(project).toBeTypeOf("function");
    if (project === undefined) return;
    const base = { tip: SHA, result: "passed", commands: [], at: 1 };
    expect(project({ acceptance: { ...base, fullSuite: { command: "npm test", exits: [] } } }).tip.state).toBe("suite-not-run");
    expect(project({ acceptance: { ...base, fullSuite: { command: "npm test", exits: ["0"] } } }).tip.state).toBe("unverified");
  });

  it("rejects malformed attempt evidence rather than claiming a suite ran", () => {
    const project = (acceptanceRecord as Record<string, unknown>).suiteCountEvidenceOf as (body: unknown) => unknown;
    const base = { tip: SHA, result: "passed", commands: [], at: 1 };
    expect(() => project({ acceptance: "corrupt" })).toThrow("suite-count-evidence-invalid");
    expect(() => project({ acceptance: { ...base, fullSuite: { command: "npm test", exits: [null] } } })).toThrow("suite-count-evidence-invalid");
    expect(() => project({ acceptance: { ...base, fullSuite: { command: null, exits: ["0"] } } })).toThrow("suite-count-evidence-invalid");
  });

  it("keeps an absent suite, an unset suite and a null-tip not-run distinct", () => {
    const project = (acceptanceRecord as Record<string, unknown>).suiteCountEvidenceOf as (body: unknown) => { tip: { state: string } };
    const base = { tip: SHA, result: "passed", commands: [], at: 1 };
    expect(project({}).tip.state).toBe("not-recorded");
    expect(project({ acceptance: base }).tip.state).toBe("evidence-unknown");
    expect(project({ acceptance: { ...base, fullSuite: { command: null, exits: [] } } }).tip.state).toBe("suite-not-set");
    for (const why of ["dir", "multi-repo", "work-branch-missing"]) {
      expect(project({ acceptance: { ...base, tip: null, result: "not-run", why } }).tip).toEqual({ state: "not-run", tip: null, at: 1, why });
    }
  });

  it("uses tip evidence only for the matching same-tree delivery", () => {
    const project = (acceptanceRecord as Record<string, unknown>).suiteCountEvidenceOf as (body: unknown) => { delivered: { state: string; source?: { state: string } } };
    const commit = "c".repeat(40);
    const integration = { scheme: { delivery: "local" }, frozen: true, state: "idle", lastIntegrated: SHA, integratedFor: SHA, integratedCommit: commit };
    const deliveredAcceptance = { tip: SHA, commit, result: "not-needed", why: "same-tree", commands: [], at: 2 };
    const acceptance = { tip: SHA, result: "passed", commands: [], at: 1, fullSuite: { command: "npm test", exits: ["0"] } };
    expect(project({ integration, acceptance, deliveredAcceptance }).delivered).toMatchObject({ state: "same-tree", source: { state: "unverified", at: 1 } });
    expect(project({ integration, acceptance: { ...acceptance, tip: "d".repeat(40) }, deliveredAcceptance }).delivered).toMatchObject({ state: "same-tree", source: { state: "not-recorded" } });
    expect(project({ deliveredAcceptance }).delivered.state).toBe("no-target");
  });

  it("never attributes stale delivered evidence to the current delivery", () => {
    const project = (acceptanceRecord as Record<string, unknown>).suiteCountEvidenceOf as (body: unknown) => { delivered: { state: string } };
    const commit = "c".repeat(40);
    const integration = { scheme: { delivery: "local" }, frozen: true, state: "idle", lastIntegrated: SHA, integratedFor: SHA, integratedCommit: commit };
    const delivered = { tip: SHA, commit, result: "passed", commands: [], at: 1, evidence: { suiteTests: [null] } };
    expect(project({ integration, deliveredAcceptance: delivered }).delivered.state).toBe("unverified");
    expect(project({ integration, deliveredAcceptance: { ...delivered, tip: "d".repeat(40) } }).delivered.state).toBe("record-not-current");
    expect(project({ integration, deliveredAcceptance: { ...delivered, commit: "d".repeat(40) } }).delivered.state).toBe("record-not-current");
    expect(project({ integration, deliveredAcceptance: { ...delivered, evidence: { suiteTests: [] } } }).delivered.state).toBe("suite-not-run");
    expect(project({ integration, deliveredAcceptance: { ...delivered, evidence: {} } }).delivered.state).toBe("evidence-unknown");
    expect(() => project({ integration, deliveredAcceptance: { ...delivered, evidence: { suiteTests: ["bad"] } } })).toThrow("suite-count-evidence-invalid");
  });
});

describe("the acceptance gate on done (tester follow-up E §5)", () => {
  it("a group with two landed tasks and no acceptance recorded is not done, nor a done prerequisite", async () => {
    const h = await openTestStore(); try {
      group(h.store, 2);
      expect(prerequisiteDone(h.store, "g")).toBe(false);
      expect(h.store.transaction(() => markGroupsDone(h.store))).toEqual([]);
      expect(status(h.store)).toBe("review");
    } finally { await h.dispose(); }
  });

  it("one landed task needs no acceptance: done with nothing recorded", async () => {
    const h = await openTestStore(); try {
      group(h.store, 1);
      expect(h.store.transaction(() => markGroupsDone(h.store))).toEqual(["g"]);
    } finally { await h.dispose(); }
  });

  it("a multi-directory or folder group with two landings needs no record (its acceptance is not-run)", async () => {
    for (const body of [{ multiDir: { project: "p", dirs: [], landing: { state: "landed" } } }, { dirWorkspace: { dir: "/nowhere", vaultId: "e".repeat(64) } }]) {
      const h = await openTestStore(); try {
        group(h.store, 2, body);
        // The multi landing / placement clauses decide done; the acceptance gate does not hold either back.
        expect(acceptanceSatisfied(h.store, "g", body)).toBe(true);
      } finally { await h.dispose(); }
    }
  });

  // §5: a complete group is not delivered (trigger group, a PR marked ready, a multi landing) before it is accepted.
  it("groupComplete, which gates delivery, answers false for a failed or missing acceptance and true for a passed one", async () => {
    for (const [extra, complete] of [[{}, false], [record("failed"), false], [record("passed"), true]] as const) {
      const h = await openTestStore(); try {
        group(h.store, 2, extra);
        expect(groupComplete(h.store, "g"), JSON.stringify(extra)).toBe(complete);
      } finally { await h.dispose(); }
    }
  });

  it("test-change-pending does not satisfy delivery or the done gate", async () => {
    const h = await openTestStore(); try {
      const pending = { ...record("test-change-pending"), testChanges: { paths: ["tests/a.test.ts"], weakeningSignals: [], digest: "d".repeat(64), pendingResult: "passed" } };
      group(h.store, 2, pending);
      expect(groupComplete(h.store, "g")).toBe(false);
      expect(prerequisiteDone(h.store, "g")).toBe(false);
      expect(h.store.transaction(() => markGroupsDone(h.store))).toEqual([]);
    } finally { await h.dispose(); }
  });

  it.each([["failed", false], ["passed", true], ["passed-relative", true], ["waived", true], ["not-needed", true], ["not-run", true]] as const)(
    "a recorded %s acceptance lets the group be done: %s", async (result, done) => {
      const h = await openTestStore(); try {
        group(h.store, 2, record(result));
        expect(prerequisiteDone(h.store, "g")).toBe(done);
        expect(h.store.transaction(() => markGroupsDone(h.store))).toEqual(done ? ["g"] : []);
      } finally { await h.dispose(); }
    });
});
