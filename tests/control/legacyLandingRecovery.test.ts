import { createHash } from "node:crypto";
import { lstat, mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readArtifact, writeArtifact } from "../../src/control/archive.js";
import { claimWork, readRun } from "../../src/control/budget.js";
import { hashPayload } from "../../src/control/commands.js";
import { startClaim } from "../../src/control/dispatch.js";
import { getGroup, readWork } from "../../src/control/queries.js";
import { collectControlled, disposeControlled } from "../../src/control/schedulerBridge.js";
import { ControlService } from "../../src/control/service.js";
import type { ControlStore } from "../../src/control/store.js";
import type { ArtifactRef } from "../../src/control/types.js";
import { assembleControlRuntime } from "../../src/panel/controlAssembly.js";
import { controlDisabled } from "../../src/panel/controlOptions.js";
import { acquireRepoLock } from "../../src/scheduler/repoLock.js";
import { git } from "./fixtures/archive.js";
import { roundPeer } from "./fixtures/roundPeer.js";
import { openTestStore, seedBudgetCase } from "./fixtures/store.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// Both the fixture and production recovery invoke Git. Do not inherit the checkout's
// gitdir/index from a hook, or run a user's Git hooks against the scratch repository.
beforeEach(() => {
  for (const key of Object.keys(process.env).filter((key) => key.startsWith("GIT_"))) vi.stubEnv(key, undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "core.hooksPath");
  vi.stubEnv("GIT_CONFIG_VALUE_0", "/dev/null");
});
afterEach(() => vi.unstubAllEnvs());

const outbox = (store: ControlStore, kind: string) => store.db.prepare(
  "SELECT id, body, delivered FROM outbox WHERE kind=? ORDER BY id",
).all(kind);
const artifactBytes = Buffer.from("a frozen landing artifact\n");
const artifact: ArtifactRef = {
  artifactId: "legacy-landing-artifact",
  hash: createHash("sha256").update(artifactBytes).digest("hex"),
};

// Historical writer shape, not a new producer: one Git landing can acknowledge both the
// originating run and its reconciliation. Boot must preserve an existing acceptance verbatim.
async function landingCase(arm: "lock" | "wrong-parent" | "missing-artifact" | "partial-acceptance") {
  const h = await openTestStore();
  try {
    const target = join(h.root, "target");
    await mkdir(target, { mode: 0o700 });
    git(target, "init", "-qb", "orca/w");
    git(target, "commit", "--allow-empty", "-qm", "base");
    const base = git(target, "rev-parse", "HEAD").toString().trim();
    const peer = roundPeer(join(h.root, "peer"));
    const service = new ControlService(h.store, peer);
    const seed = seedBudgetCase(h.store);
    const runIds: string[] = [];
    let incoming = "";
    for (const [input, work] of (arm === "partial-acceptance" ? [[seed.t1Claim, seed.w1], [seed.t2Claim, seed.w2]] : [[seed.t1Claim, seed.w1]]) as ReadonlyArray<readonly [typeof seed.t1Claim, typeof seed.w1]>) {
      const claim = claimWork(h.store, { ...input, commandId: `claim-${input.workItemId}`, expectedRevision: getGroup(h.store, "g1").revision });
      runIds.push(claim.runId);
      const sourceDir = join(h.root, "runs", claim.runId);
      await mkdir(join(h.root, "runs"), { recursive: true, mode: 0o700 });
      await startClaim(h.store, peer, { protocol: 3, claim, contractHash: hashPayload(work.contract), inputCheckpoint: null,
        work: { kind: "loop", contract: work.contract, targetRepo: target, base, sourceDir } });
      const { terminal } = await collectControlled(service, claim.runId);
      if (!terminal?.attemptSha || !terminal.repoDir) throw new Error("fixture needs a produced attempt");
      git(target, "fetch", "-q", terminal.repoDir, `${terminal.attemptSha}:refs/orca/${claim.runId}`);
      incoming = terminal.attemptSha;
      await disposeControlled(service, { runId: claim.runId, workdir: sourceDir, outcome: terminal.outcome, attemptSha: incoming }, { keepWorkdirs: true });
      expect(readRun(h.store, claim.runId).state).toBe("settled");
      expect(readWork(h.store, "g1", claim.taskId!).status).toBe("blocked");
    }
    const makeLanding = (sha: string) => git(target, "merge", "-q", "--no-ff", "-m", "historical landing", sha);
    if (arm === "partial-acceptance") {
      // A reconciled landing uses the rebuilt commit itself as incoming. Stage the
      // independent contributions and resolve their shared file in the scratch repo.
      const originalAttempt = `refs/orca/${runIds[0]}`;
      git(target, "checkout", originalAttempt, "--", "a.txt");
      git(target, "checkout", incoming, "--", "b.txt");
      await writeFile(join(target, "shared.txt"), "T1 and T2 changed\n", { mode: 0o600 });
      git(target, "add", "shared.txt");
      const tree = git(target, "write-tree").toString().trim();
      incoming = git(target, "commit-tree", tree, "-p", base, "-p", originalAttempt, "-m", "reconciled landing").toString().trim();
      git(target, "update-ref", "-m", "reconciled landing", "refs/heads/orca/w", incoming, base);
    } else makeLanding(incoming);
    const tip = git(target, "rev-parse", "HEAD").toString().trim();
    if (arm === "wrong-parent") {
      // A distinct, advanced first-parent chain that really merges the same incoming SHA.
      git(target, "update-ref", "refs/heads/orca/w", base, tip);
      git(target, "commit", "--allow-empty", "-qm", "unrelated parent");
      makeLanding(incoming);
    }
    const dataFile = join(h.store.stateDir, "artifacts", artifact.artifactId, "data");
    const withheldData = join(h.root, "withheld-landing-data");
    await writeArtifact(h.store, artifact.artifactId, artifactBytes);
    if (arm === "missing-artifact") await rename(dataFile, withheldData);
    const intentId = `landing-${hashPayload({ repo: target, branch: "orca/w", incoming, runIds })}`;
    const intent = { repo: target, branch: "orca/w", base, incoming, runIds, artifacts: [artifact] };
    h.store.db.prepare("INSERT INTO outbox VALUES (?, 'landing', ?, 0)").run(intentId, JSON.stringify(intent));
    const proof = (runId: string) => ({ runId, checksPassed: true, landing: "landed", commit: tip, intent: intentId });
    if (arm === "partial-acceptance") {
      const runId = runIds[0]!;
      const source = await writeArtifact(h.store, `acceptance-${runId}`, Buffer.from(JSON.stringify(proof(runId))));
      h.store.db.prepare("INSERT INTO outbox VALUES (?, 'acceptance', ?, 1)").run(`acceptance:${runId}`, JSON.stringify({ runId, accepted: true, source }));
    }
    h.store.close();
    const stateDir = join(h.root, "state");
    const agents = join(h.root, "agents.json");
    await writeFile(agents, "{}", { mode: 0o600 });
    const calls: string[] = [];
    const gitState = () => ({ head: git(target, "rev-parse", "HEAD").toString(), refs: git(target, "show-ref").toString(),
      reflog: git(target, "reflog", "show", "--format=%H %gs", "orca/w").toString() });
    let epoch = 0;
    const boot = async (observe: (store: ControlStore) => Promise<void>) => {
      const runtime = await assembleControlRuntime({ control: { ...controlDisabled(), enabled: true, stateDir, executionPort: "configured" },
        repos: [], epoch: `legacy-landing-${++epoch}`, env: { ORCA_CONTROL_DIR: stateDir, ORCA_CCLOOP_BIN: process.execPath, ORCA_AGENTS_TABLE: agents },
        wrapPort: () => ({ ...peer, accept: async (input) => { calls.push(input.claim.runId); return peer.accept(input); } }),
      });
      if (!runtime) throw new Error("fixture needs to acquire the store");
      try {
        expect(runtime.driver).not.toBeNull();
        await runtime.recover();
        await runtime.driver?.stop();
        await observe(runtime.store);
      } finally { await runtime.driver?.stop(); await runtime.close(); }
    };
    return { ...h, target, intent, intentId, runIds, tip, proof, boot, gitState, calls, dataFile, withheldData };
  } catch (error) { await h.dispose(); throw error; }
}

it.each(["lock", "wrong-parent", "missing-artifact", "partial-acceptance"] as const)(
  "assembled boot recovers an old landing only from confirmed evidence: %s", async (arm) => {
    const h = await landingCase(arm);
    const pending = { id: h.intentId, body: JSON.stringify(h.intent), delivered: 0 };
    const originalGit = h.gitState();
    // The fixture already settled each run's observed usage (disposeControlled). Recovery must
    // not charge again or relaunch; the reserve left after settlement is the review reserve.
    const assertNoRelaunchOrCharge = (store: ControlStore) => {
      expect(store.db.prepare("SELECT id FROM runs ORDER BY rowid").all().map(row => row.id)).toEqual(h.runIds);
      expect(outbox(store, "start").map(row => row.id).sort()).toEqual(h.runIds.map(id => `start:${id}`).sort());
      expect(h.calls).toEqual([]);
      expect(getGroup(store, "g1").used.tokens).toBe(h.runIds.length);
      // seedBudgetCase's review reserve is amount(10,100,1,1); settlement released the work remainder.
      expect(getGroup(store, "g1").reserved).toEqual({ tokens: 10, activeMs: 100, attempts: 1, sessions: 1 });
    };
    try {
      if (arm === "partial-acceptance") {
        const landingFiles = git(h.target, "ls-tree", "--name-only", h.tip).toString().trim().split("\n");
        expect(landingFiles).toEqual(["a.txt", "b.txt", "shared.txt"]);
        expect(git(h.target, "rev-parse", `${h.tip}^1`).toString().trim()).toBe(h.intent.base);
        expect(h.intent.incoming).toBe(h.tip);
      } else {
        const lock = arm === "lock" ? await acquireRepoLock(h.target) : undefined;
        try {
          await h.boot(async (store) => {
            expect(store.dispatchBlocked).toBe(true);
            expect(outbox(store, "landing")).toEqual([pending]);
            expect(outbox(store, "acceptance")).toEqual([]);
            expect(h.gitState()).toEqual(originalGit);
            assertNoRelaunchOrCharge(store);
            if (arm === "missing-artifact") {
              expect(store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(artifact.artifactId)).toEqual({ hash: artifact.hash });
              await expect(lstat(h.dataFile)).rejects.toMatchObject({ code: "ENOENT" });
              await expect(readArtifact(store, artifact)).rejects.toMatchObject({ code: "artifact-data-missing" });
              await rename(h.withheldData, h.dataFile);
            }
          });
        } finally { await lock?.release(); }
        if (arm === "wrong-parent") git(h.target, "update-ref", "refs/heads/orca/w", h.tip, originalGit.head.trim());
      }
      const correctGit = h.gitState();
      const finalizeAndObserve = async (store: ControlStore) => {
        expect(store.dispatchBlocked).toBe(false);
        expect(outbox(store, "landing")).toEqual([{ ...pending, body: JSON.stringify({ ...h.intent, landed: h.tip }), delivered: 1 }]);
        const acceptance = outbox(store, "acceptance");
        expect(acceptance.map(row => row.id)).toEqual(h.runIds.map(id => `acceptance:${id}`).sort());
        for (const row of acceptance) {
          const id = String(row.id).slice("acceptance:".length);
          const bytes = Buffer.from(JSON.stringify(h.proof(id)));
          const source = { artifactId: `acceptance-${id}`, hash: createHash("sha256").update(bytes).digest("hex") };
          expect(row).toEqual({ id: `acceptance:${id}`, body: JSON.stringify({ runId: id, accepted: true, source }), delivered: 1 });
          expect(await readArtifact(store, source)).toEqual(bytes);
          expect(readWork(store, "g1", readRun(store, id).workItemId).status).toBe("done");
        }
        expect(h.gitState()).toEqual(correctGit);
        assertNoRelaunchOrCharge(store);
      };
      await h.boot(finalizeAndObserve);
      await h.boot(finalizeAndObserve);
    } finally { await h.dispose(); }
  }, loadScaledMs(30_000),
);
