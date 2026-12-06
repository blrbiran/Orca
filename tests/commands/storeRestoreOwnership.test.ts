import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "../../src/control/store.js";
import { snapshotStore } from "../../src/control/storeSnapshot.js";
import { runStoreRestore } from "../../src/commands/local/store.js";
import { acquireServiceLock } from "../../src/service/serviceLock.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";

/**
 * P0.4: `orca store restore` must take the store's ownership, not infer it from a socket (spec 2026-12-06 §2 P0.4).
 * A socket check misses a live owner with no socket, and `--panel-stopped` only asserts what the caller believes.
 */
const io = (env: NodeJS.ProcessEnv): CommandIo & { out: string[] } => {
  const out: string[] = [];
  return { out, stdout: (text) => { out.push(text); }, stderr: () => {}, env, cwd: env.HOME ?? "/", stdinIsTTY: false };
};

function args(stateDir: string, flags: Record<string, unknown>): ParsedArgs {
  return { global: { controlStateDir: stateDir, json: false }, flags } as unknown as ParsedArgs;
}

describe("orca store restore ownership (#644 P0.4)", () => {
  const withRoot = async (run: (root: string) => Promise<void>): Promise<void> => {
    const root = mkdtempSync(join(tmpdir(), "orca-store-cli-"));
    try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
  };

  it("refuses a live store even when there is no socket and --panel-stopped is passed", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const store = await openControlStore({ stateDir });
      try {
        const snap = snapshotStore(stateDir, root, { name: "cli-one" });
        const out = io({ HOME: root });
        // `--panel-stopped` no longer substitutes for ownership: taking the lock is the assertion.
        await expect(runStoreRestore(args(stateDir, { from: snap.path, "panel-stopped": true, force: true }), out))
          .rejects.toMatchObject({ code: "control-writer-active" });
        expect(existsSync(snap.path)).toBe(true);
        store.assertOwner();
      } finally { store.close(); }
    });
  });

  it("restores after the panel released the store, and reports the kept previous database", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const store = await openControlStore({ stateDir });
      const snap = snapshotStore(stateDir, root, { name: "cli-two" });
      store.close();
      const out = io({ HOME: root });
      expect(await runStoreRestore(args(stateDir, { from: snap.path, force: true }), out)).toBe(0);
      expect(out.out.join("")).toContain("previous store kept at");
      // The lock the restore took was released: the store opens again in this process.
      const reopened = await openControlStore({ stateDir });
      reopened.close();
    });
  });

  it("does not hold the lock after refusing", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const store = await openControlStore({ stateDir });
      const snap = snapshotStore(stateDir, root, { name: "cli-three" });
      store.close();
      await expect(runStoreRestore(args(stateDir, { from: join(root, "missing.snapshot") }), io({ HOME: root })))
        .rejects.toBeTruthy();
      const lock = await acquireServiceLock(stateDir);
      lock.release();
      expect(existsSync(snap.path)).toBe(true);
    });
  });
});