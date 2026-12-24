/**
 * Tester #724 (spec docs/superpowers/specs/2026-12-19-artifact-row-repair-design.md, rev1 §5 as amended by §8 R2.3, R2.4,
 * R2.8): the panel removes, once a day and with no setting, the `artifacts` rows whose bytes are gone -- directory first,
 * through the one remover gc apply uses. Each criterion names the mutation it catches. Rule 17: every store is a temp
 * directory (openTestStore); nothing reads or writes the real ~/.orca.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARTIFACT_ROW_REPAIR_META_KEY, artifactRowRepairStep, dryRunArtifactReclaim, readArtifactRowRepair } from "../../src/control/artifactReclaim.js";
import { readArtifact, writeArtifact } from "../../src/control/archive.js";
import { createExecutionDriver } from "../../src/control/executionDriver.js";
import { createExecutionProfileRouter } from "../../src/control/profiles.js";
import { controlWorkspaceRoots } from "../../src/control/workspace.js";
import { settlementArtifact } from "../../src/control/usageSettlement.js";
import { artifactRowRepairFact } from "../../src/commands/status.js";
import type { ControlStore } from "../../src/control/store.js";
import { openTestStore } from "./fixtures/store.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 19, 12);
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

/** An artifact as the store holds one, without a publish (so nothing is pinned in this process). */
function seed(store: ControlStore, id: string, bytes = `bytes of ${id}`): { artifactId: string; hash: string } {
  const dir = join(store.stateDir, "artifacts", id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "data"), bytes, { mode: 0o600 });
  store.db.prepare("INSERT INTO artifacts(id,hash,body) VALUES (?,?,?)").run(id, sha(bytes), JSON.stringify({ path: `artifacts/${id}/data` }));
  return { artifactId: id, hash: sha(bytes) };
}
const dirOf = (store: ControlStore, id: string) => join(store.stateDir, "artifacts", id);
const rowOf = (store: ControlStore, id: string) => store.db.prepare("SELECT id FROM artifacts WHERE id=?").get(id);
const ids = (store: ControlStore) => (store.db.prepare("SELECT id FROM artifacts ORDER BY id").all() as Array<{ id: string }>).map((row) => String(row.id));
const NONE: ReadonlySet<string> = new Set();

describe("the daily artifact row repair (#724)", () => {
  // T1. Mutation: take every row as a candidate (drop the bytes test) -> the kept row's rmdir fails ENOTEMPTY and counts as
  // skipped, `{removed:1, skipped:0}` goes red (and with a recursive remover its directory would be gone).
  it("T1 removes a row whose directory is gone and keeps a row with its bytes, directory and all", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "gone-1"); seed(s, "kept-1");
      rmSync(dirOf(s, "gone-1"), { recursive: true });
      expect(artifactRowRepairStep(s, NOW, undefined, NONE)).toEqual({ at: NOW, removed: 1, skipped: 0 });
      expect(ids(s)).toEqual(["kept-1"]);
      expect(existsSync(join(dirOf(s, "kept-1"), "data"))).toBe(true);
      expect(readArtifactRowRepair(s.db)).toEqual({ at: NOW, removed: 1, skipped: 0 });
      expect(await artifactRowRepairFact(join(s.stateDir, "control.sqlite"))).toBe("1 at 2026-12-19T12:00:00.000Z");
    } finally { await h.dispose(); }
  });

  // T7 (R2.1/R2.8). Mutation: delete the row and leave the directory (skip the rmdir) -> existsSync(dir) is true: red. With
  // that assertion removed, the re-publish below is red on its own: artifact-id-conflict:<id>:data-missing (observed in a
  // mutation clone, session ce93dd9a).
  it("T7 a directory without `data` goes with its row, and a re-publish of that content succeeds", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      const bytes = Buffer.from("content published again later");
      const id = `sha256-${sha(bytes)}`;
      seed(s, id, bytes.toString()); seed(s, "kept-1");
      rmSync(join(dirOf(s, id), "data"));
      expect(artifactRowRepairStep(s, NOW, undefined, NONE)).toMatchObject({ removed: 1, skipped: 0 });
      expect(existsSync(dirOf(s, id))).toBe(false);
      expect(rowOf(s, id)).toBeUndefined();
      const ref = await writeArtifact(s, id, bytes);
      expect((await readArtifact(s, ref)).equals(bytes)).toBe(true);
    } finally { await h.dispose(); }
  });

  // A directory that still holds something is not removed by the repair's bare rmdir, so its row stays (R2.1, I1).
  it("a directory that holds anything but `data` keeps its row; nothing under it is removed", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "busy-1"); seed(s, "kept-1");
      rmSync(join(dirOf(s, "busy-1"), "data"));
      writeFileSync(join(dirOf(s, "busy-1"), "other"), "x");
      expect(artifactRowRepairStep(s, NOW, undefined, NONE)).toEqual({ at: NOW, removed: 0, skipped: 1 });
      expect(ids(s)).toEqual(["busy-1", "kept-1"]);
      expect(existsSync(join(dirOf(s, "busy-1"), "other"))).toBe(true);
    } finally { await h.dispose(); }
  });

  // T2. Mutation: drop the root check -> every row looks bytes-less and the step stops at the lost-volume guard instead, so
  // the recorded failure reads no-row-has-bytes: red.
  it("T2 with `<stateDir>/artifacts` absent nothing is deleted and artifacts-root-missing is recorded", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "a-1"); seed(s, "a-2");
      rmSync(join(s.stateDir, "artifacts"), { recursive: true });
      expect(artifactRowRepairStep(s, NOW, undefined, NONE)).toEqual({ at: NOW, removed: 0, skipped: 0, failure: "artifacts-root-missing" });
      expect(ids(s)).toEqual(["a-1", "a-2"]);
      expect(await artifactRowRepairFact(join(s.stateDir, "control.sqlite"))).toBe("failed: artifacts-root-missing at 2026-12-19T12:00:00.000Z");
    } finally { await h.dispose(); }
  });

  // T8 (R2.2). Mutation: drop the no-row-has-bytes guard -> both rows are deleted: red.
  it("T8 rows exist and none has its bytes: nothing deleted, no-row-has-bytes recorded", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "a-1"); seed(s, "a-2");
      rmSync(dirOf(s, "a-1"), { recursive: true }); rmSync(dirOf(s, "a-2"), { recursive: true });
      expect(existsSync(join(s.stateDir, "artifacts"))).toBe(true);
      expect(artifactRowRepairStep(s, NOW, undefined, NONE)).toEqual({ at: NOW, removed: 0, skipped: 0, failure: "no-row-has-bytes" });
      expect(ids(s)).toEqual(["a-1", "a-2"]);
    } finally { await h.dispose(); }
  });

  // T3 (I3). Mutation: ignore the pinned set (bytesGone without the pin) -> pinned-1 is deleted: red.
  it("T3 an id this process has published is kept even without bytes", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "pinned-1"); seed(s, "gone-1"); seed(s, "kept-1");
      rmSync(dirOf(s, "pinned-1"), { recursive: true }); rmSync(dirOf(s, "gone-1"), { recursive: true });
      expect(artifactRowRepairStep(s, NOW, undefined, new Set(["pinned-1"]))).toMatchObject({ removed: 1 });
      expect(ids(s)).toEqual(["kept-1", "pinned-1"]);
    } finally { await h.dispose(); }
  });

  // T4 (I4). Mutation: drop the day gate -> the second step within the day removes late-1: red.
  it("T4 a second step within a day does nothing; one a day later runs", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "late-1"); seed(s, "kept-1");
      expect(artifactRowRepairStep(s, NOW, undefined, NONE)).toEqual({ at: NOW, removed: 0, skipped: 0 });
      rmSync(dirOf(s, "late-1"), { recursive: true });
      expect(artifactRowRepairStep(s, NOW + DAY - 1, undefined, NONE)).toBeNull();
      expect(ids(s)).toEqual(["kept-1", "late-1"]);
      expect(artifactRowRepairStep(s, NOW + DAY, undefined, NONE)).toEqual({ at: NOW + DAY, removed: 1, skipped: 0 });
      expect(ids(s)).toEqual(["kept-1"]);
    } finally { await h.dispose(); }
  });

  // T6 (I5, R2.3). Mutation: the step uses its own missing test (e.g. only "artifacts/<id> is absent", or no pin) -> the
  // directory-without-data row or the pinned row disagrees between the two lists: red.
  it("T6 the gc planner's data-missing rows and the repair's removals are the same ids, a pinned one in neither", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      for (const id of ["dir-gone", "data-gone", "pinned-gone", "kept-1", "kept-2"]) seed(s, id);
      rmSync(dirOf(s, "dir-gone"), { recursive: true });
      rmSync(join(dirOf(s, "data-gone"), "data"));
      rmSync(dirOf(s, "pinned-gone"), { recursive: true });
      const pinned = new Set(["pinned-gone"]);
      const plan = dryRunArtifactReclaim({ db: s.db, stateDir: s.stateDir, now: NOW, pinned });
      const planned = plan.planned.filter((item) => item.dataMissing === true).map((item) => item.artifactId).sort();
      expect(plan.skipped.find((skip) => skip.artifactId === "pinned-gone")?.reason).toBe("published-since-panel-start");
      const before = ids(s);
      artifactRowRepairStep(s, NOW, undefined, pinned);
      const removed = before.filter((id) => !ids(s).includes(id)).sort();
      expect(removed).toEqual(["data-gone", "dir-gone"]);
      expect(planned).toEqual(removed);
    } finally { await h.dispose(); }
  });

  // R2.7: only counts and a code reach `meta` (a global holder); an error message never does.
  it("records a thrown error as a code, never its message, and does not throw into the caller", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "gone-1"); seed(s, "kept-1");
      rmSync(dirOf(s, "gone-1"), { recursive: true });
      let calls = 0;
      const failing = <T>(fn: () => T): T => { calls += 1; if (calls === 1) throw new Error("disk said no about gone-1"); return s.transaction(fn); };
      expect(artifactRowRepairStep(s, NOW, failing, NONE)).toEqual({ at: NOW, removed: 0, skipped: 0, failure: "error" });
      const raw = String((s.db.prepare("SELECT value FROM meta WHERE key=?").get(ARTIFACT_ROW_REPAIR_META_KEY) as { value: unknown }).value);
      expect(raw).not.toContain("gone-1");
      expect(ids(s)).toEqual(["gone-1", "kept-1"]);
    } finally { await h.dispose(); }
  });

  // T5 (D3). Mutation: gate the call behind deps.recordPrune (as the record prune is) -> no meta row after the round: red.
  it("T5 a driver round with the record prune unset runs the repair and writes its meta row", async () => {
    const h = await openTestStore(); try {
      const s = h.store;
      seed(s, "gone-1"); seed(s, "kept-1");
      rmSync(dirOf(s, "gone-1"), { recursive: true });
      const driver = createExecutionDriver({ store: s, router: createExecutionProfileRouter([]), roots: controlWorkspaceRoots(s.stateDir),
        resolveRepository: () => join(h.root, "no-repo"), ccloopBin: join(h.root, "no-ccloop"), agentsTablePath: join(h.root, "agents.json"), now: () => new Date(NOW) });
      await driver.round();
      expect(readArtifactRowRepair(s.db)).toEqual({ at: NOW, removed: 1, skipped: 0 });
      expect(ids(s)).toEqual(["kept-1"]);
    } finally { await h.dispose(); }
  });
});

describe("a settlement proof whose row the repair removed still names the id (#724 R2.4)", { timeout: loadScaledMs(120_000) }, () => {
  const errorOf = (work: () => unknown): { code?: unknown; detail?: unknown } => {
    try { work(); } catch (error) { return error as { code?: unknown; detail?: unknown }; }
    throw new Error("expected a refusal");
  };
  // Mutation: settlementArtifact throws the old `artifact-identity` for an absent row -> the code is lost and the refusals
  // no longer carry artifact-data-missing:<id>: red.
  it("settlementArtifact and close-run refuse an absent stop-proof row as artifact-data-missing:<id>", async () => {
    const t = await driverHarness([{ taskId: "a", targetPaths: ["a"] }], { behaviour: () => "failed", sealedOwnerProof: true, tokenPolicy: "optional-v1" });
    try {
      const runId = await t.claim(), driver = t.driver();
      await t.until(driver, () => t.body(runId).state === "blocked");
      const closed = t.service.closeRun(t.h.command("close-run", { runId }));
      if ("error" in closed) throw new Error(JSON.stringify(closed));
      await t.until(driver, () => t.body(runId).drive.cleanedUp === true);
      const proof = t.body(runId).terminalClosure.stopProof as { artifactId: string; hash: string };
      rmSync(dirOf(t.h.store, proof.artifactId), { recursive: true });
      t.h.store.transaction(() => { t.h.store.db.prepare("DELETE FROM artifacts WHERE id=?").run(proof.artifactId); });
      expect(errorOf(() => settlementArtifact(t.h.store, proof))).toMatchObject({ code: "artifact-data-missing", detail: proof.artifactId });
      expect(t.service.closeRun(t.h.command("close-run", { runId }))).toMatchObject({ error: { code: "run-closure-invalid", message: `run-closure-invalid:artifact-data-missing:${proof.artifactId}` } });
    } finally { await t.h.dispose(); }
  });
});
