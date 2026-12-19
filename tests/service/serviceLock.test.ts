import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { acquireServiceLock, assertServiceLock } from "../../src/service/serviceLock.js";

/**
 * P0.4 of the 2026-12-06 refactor plan: ownership of the control state directory must be obtainable without opening
 * SQLite, so a restore can take it before it replaces the store. The semantics are the ones `openControlStore` already
 * relies on: one owner at a time, a nonce that identifies which acquisition it is, recovery only for a dead owner, and
 * `release` that never removes another owner's lock.
 */
describe("service lock ownership", () => {
  const withDir = async (run: (stateDir: string) => Promise<void>): Promise<void> => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "orca-service-lock-")));
    try { await run(join(root, "state")); } finally { await rm(root, { recursive: true, force: true }); }
  };

  it("refuses a second owner while the first holds the lock, and admits it after release", async () => {
    await withDir(async (stateDir) => {
      const first = await acquireServiceLock(stateDir);
      try {
        await expect(acquireServiceLock(stateDir)).rejects.toMatchObject({ code: "control-writer-active" });
      } finally { first.release(); }
      const second = await acquireServiceLock(stateDir);
      second.release();
    });
  });

  it("writes the owner privately and names the acquiring pid", async () => {
    await withDir(async (stateDir) => {
      const lock = await acquireServiceLock(stateDir);
      try {
        const file = join(stateDir, "service-lock", "owner.json");
        const owner = JSON.parse(await readFile(file, "utf8")) as { nonce: string; pid: number; path: string };
        expect(owner.nonce).toBe(lock.nonce);
        expect(owner.pid).toBe(process.pid);
        expect(owner.path).toBe(stateDir);
        expect((await stat(file)).mode & 0o777).toBe(0o600);
        expect((await stat(join(stateDir, "service-lock"))).mode & 0o777).toBe(0o700);
      } finally { lock.release(); }
    });
  });

  it("asserts the acquisition by nonce and refuses a different one", async () => {
    await withDir(async (stateDir) => {
      const lock = await acquireServiceLock(stateDir);
      try {
        expect(() => assertServiceLock(stateDir, lock.nonce)).not.toThrow();
        expect(() => assertServiceLock(stateDir, "not-this-acquisition")).toThrow(expect.objectContaining({ code: "control-owner-changed" }));
      } finally { lock.release(); }
      // After release there is no owner: an assertion can no longer name this acquisition.
      expect(() => assertServiceLock(stateDir, lock.nonce)).toThrow(expect.objectContaining({ code: "control-owner-changed" }));
    });
  });

  it("recovers a lock whose owner is dead only when recovery is asked for", async () => {
    await withDir(async (stateDir) => {
      const lock = await acquireServiceLock(stateDir);
      const nonce = lock.nonce;
      // Simulate a crash: rewrite the owner as a dead pid and leave the lock directory in place.
      const { writeFile } = await import("node:fs/promises");
      const file = join(stateDir, "service-lock", "owner.json");
      const owner = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      await writeFile(file, JSON.stringify({ ...owner, pid: 999_999_999, started: "Thu Jan  1 00:00:00 1970" }));
      await expect(acquireServiceLock(stateDir)).rejects.toMatchObject({ code: "control-writer-active" });
      const recovered = await acquireServiceLock(stateDir, { recovery: true });
      try {
        expect(recovered.nonce).not.toBe(nonce);
        expect(recovered.recovered).toBe(true);
        expect(() => assertServiceLock(stateDir, recovered.nonce)).not.toThrow();
      } finally { recovered.release(); }
    });
  });

  it("removes the lock it retired and earlier retired locks of the same shape, and nothing else (#658)", async () => {
    await withDir(async (stateDir) => {
      const { mkdir, readdir, symlink, writeFile } = await import("node:fs/promises");
      await acquireServiceLock(stateDir); // Never released: the owner is made dead below, as a crash leaves it.
      const file = join(stateDir, "service-lock", "owner.json");
      const owner = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      await writeFile(file, JSON.stringify({ ...owner, pid: 999_999_999 }));
      const earlier = join(stateDir, "retired-lock-00000000-0000-4000-8000-000000000001");
      await mkdir(earlier);
      await writeFile(join(earlier, "owner.json"), "{}");
      // Not this module's shape: an extra file, a name that is not a UUID, a symlink to a lock-shaped directory.
      const extra = join(stateDir, "retired-lock-00000000-0000-4000-8000-000000000002");
      await mkdir(extra);
      await writeFile(join(extra, "owner.json"), "{}");
      await writeFile(join(extra, "notes"), "keep");
      const oddName = join(stateDir, "retired-lock-x");
      await mkdir(oddName);
      await writeFile(join(oddName, "owner.json"), "{}");
      const target = join(stateDir, "elsewhere");
      await mkdir(target);
      await writeFile(join(target, "owner.json"), "{}");
      await symlink(target, join(stateDir, "retired-lock-00000000-0000-4000-8000-000000000003"));

      const recovered = await acquireServiceLock(stateDir, { recovery: true });
      try {
        expect(recovered.recovered).toBe(true);
        expect((await readdir(stateDir)).filter((n) => n.startsWith("retired-lock-")).sort()).toEqual([
          "retired-lock-00000000-0000-4000-8000-000000000002",
          "retired-lock-00000000-0000-4000-8000-000000000003",
          "retired-lock-x",
        ]);
        expect((await readdir(extra)).sort()).toEqual(["notes", "owner.json"]);
        expect(await readdir(target)).toEqual(["owner.json"]);
        expect(() => assertServiceLock(stateDir, recovered.nonce)).not.toThrow();
      } finally { recovered.release(); }
    });
  });

  // #658: most starts take the lock normally, so a retired lock an earlier recovery left behind is swept by the next
  // acquisition of any kind. Mutation M658.1: sweep only when `recovered` -> the retired directory stays, red.
  it("a normal acquisition also removes retired locks of this module's shape (#658)", async () => {
    await withDir(async (stateDir) => {
      const { mkdir, readdir, writeFile } = await import("node:fs/promises");
      await mkdir(stateDir, { mode: 0o700 });
      const retired = join(stateDir, "retired-lock-00000000-0000-4000-8000-000000000004");
      await mkdir(retired);
      await writeFile(join(retired, "owner.json"), "{}");
      const extra = join(stateDir, "retired-lock-00000000-0000-4000-8000-000000000005");
      await mkdir(extra);
      await writeFile(join(extra, "owner.json"), "{}");
      await writeFile(join(extra, "notes"), "keep");
      const lock = await acquireServiceLock(stateDir);
      try {
        expect(lock.recovered).toBe(false);
        expect((await readdir(stateDir)).filter((n) => n.startsWith("retired-lock-"))).toEqual([
          "retired-lock-00000000-0000-4000-8000-000000000005",
        ]);
      } finally { lock.release(); }
    });
  });

  it("refuses recovery of a lock whose owner is still alive", async () => {
    await withDir(async (stateDir) => {
      const lock = await acquireServiceLock(stateDir);
      try { await expect(acquireServiceLock(stateDir, { recovery: true })).rejects.toMatchObject({ code: "control-writer-active" }); }
      finally { lock.release(); }
    });
  });

  it("release does not remove a lock that a different acquisition now owns", async () => {
    await withDir(async (stateDir) => {
      const first = await acquireServiceLock(stateDir);
      const { writeFile } = await import("node:fs/promises");
      const file = join(stateDir, "service-lock", "owner.json");
      const owner = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      // Another acquisition took over after this one was considered dead (the recovery path).
      await writeFile(file, JSON.stringify({ ...owner, nonce: "someone-else", pid: 999_999_999 }));
      first.release();
      expect(JSON.parse(await readFile(file, "utf8")).nonce).toBe("someone-else");
    });
  });
});