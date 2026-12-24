import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { machineIdentity } from "../../src/service/serviceLock.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "../../src/control/store.js";
import { snapshotStore } from "../../src/control/storeSnapshot.js";
import { runStoreRestore } from "../../src/commands/local/store.js";
import { acquireServiceLock } from "../../src/service/serviceLock.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";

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
        await expect(printed(runStoreRestore, args(stateDir, { from: snap.path, "panel-stopped": true, force: true }), out))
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
      expect(await printed(runStoreRestore, args(stateDir, { from: snap.path, force: true }), out)).toBe(0);
      expect(out.out.join("")).toContain("previous store kept at");
      expect(out.out.join("")).toContain("0 records verified");
      // The lock the restore took was released: the store opens again in this process.
      const reopened = await openControlStore({ stateDir });
      reopened.close();
    });
  });

  // Refactor spec 2026-12-07 C7. mutation: the scrub not run after the restore, or its problems not in the exit -> red
  it("verifies the restored records: a damaged one is named, the exit is 1, and the restore stands", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const store = await openControlStore({ stateDir });
      store.db.exec("PRAGMA foreign_keys=OFF");
      store.db.prepare("INSERT INTO execution_snapshots (hash,group_id,body) VALUES (?,?,?)").run("f".repeat(64), "g", '{"a":1}');
      const snap = snapshotStore(stateDir, root, { name: "cli-damaged" });
      store.close();
      const out = io({ HOME: root });
      expect(await printed(runStoreRestore, args(stateDir, { from: snap.path, force: true }), out)).toBe(1);
      expect(out.out.join("")).toMatch(/^restored [\s\S]*1 record checked, 1 problem:\n {2}f{64}: bytes do not hash to the id/);
      expect(existsSync(join(stateDir, "control.sqlite"))).toBe(true);
    });
  });

  /**
   * The case this command exists for: a panel crashed and left the lock behind. `recovery: true` admits an owner proven
   * dead (ESRCH); without it, restore was permanently refused `control-writer-active` until a person deleted the lock by
   * hand. A live owner must still refuse — the admission is about provenance, not about asking nicely.
   */
  it("keeps the dead owner's lock after refusing a missing snapshot, then restores with a valid one", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const store = await openControlStore({ stateDir });
      const snap = snapshotStore(stateDir, root, { name: "crashed" });
      store.close();
      // A lock left by a process that no longer exists: the shape a crashed panel leaves.
      const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
      const deadPid = dead.pid ?? 0;
      expect(deadPid).toBeGreaterThan(0);
      mkdirSync(join(stateDir, "service-lock"), { recursive: true, mode: 0o700 });
      // The owner record must name the real machine and the canonical store path, exactly as acquireServiceLock writes it;
      // anything else is refused as another host's lock long before liveness is asked.
      const ownerFile = join(stateDir, "service-lock", "owner.json");
      const owner = JSON.stringify({ nonce: "crashed-acquisition", pid: deadPid, started: null, host: machineIdentity(), path: realpathSync(stateDir) });
      writeFileSync(ownerFile, owner);
      const out = io({ HOME: root });
      await expect(printed(runStoreRestore, args(stateDir, { from: join(root, "missing.snapshot"), force: true }), out))
        .rejects.toMatchObject({ code: "store-restore-snapshot-missing" });
      expect(existsSync(ownerFile)).toBe(true);
      expect(readFileSync(ownerFile, "utf8")).toBe(owner);
      expect(readdirSync(stateDir).some((name) => name.startsWith("retired-lock-"))).toBe(false);

      expect(await printed(runStoreRestore, args(stateDir, { from: snap.path, force: true }), out)).toBe(0);
      expect(out.out.join("")).toContain("previous store kept at");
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
      await expect(printed(runStoreRestore, args(stateDir, { from: join(root, "missing.snapshot") }), io({ HOME: root })))
        .rejects.toBeTruthy();
      const lock = await acquireServiceLock(stateDir);
      lock.release();
      expect(existsSync(snap.path)).toBe(true);
    });
  });

  it("prints a refusing plan for a dry-run and still refuses the real restore without force", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const live = join(stateDir, "control.sqlite");
      const store = await openControlStore({ stateDir });
      const snap = (() => {
        try {
          store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run("g", 0, 0, "{}");
          return snapshotStore(stateDir, root, { name: "cli-dry-run" });
        } finally { store.close(); }
      })();
      expect(await printed(runStoreRestore, args(stateDir, { from: snap.path }), io({ HOME: root }))).toBe(0);
      const reopened = await openControlStore({ stateDir });
      try {
        reopened.transaction(() => reopened.db.prepare("INSERT INTO runs VALUES (?,?,?,?,?,?)").run("post-run", "g", "work", 1, 0, "{}"));
      } finally { reopened.close(); }
      const bytesWithRun = readFileSync(live);

      const dry = io({ HOME: root });
      const dryArgs = args(stateDir, { from: snap.path, "dry-run": true });
      dryArgs.global.json = true;
      expect(await printed(runStoreRestore, dryArgs, dry)).toBe(0);
      const body = (JSON.parse(dry.out.join("")) as { body: { losesWork: boolean } }).body;
      expect(body.losesWork).toBe(true);

      await expect(printed(runStoreRestore, args(stateDir, { from: snap.path }), io({ HOME: root })))
        .rejects.toMatchObject({ code: "store-restore-would-lose-work" });
      expect(readFileSync(live)).toEqual(bytesWithRun);
    });
  });
});