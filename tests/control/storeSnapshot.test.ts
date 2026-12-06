import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { closeSync, existsSync, openSync, readdirSync, statSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "../../src/control/store.js";
import { copyFileStreaming, planRestore, readChangeCounter, restoreStore, snapshotStore } from "../../src/control/storeSnapshot.js";
import { acquireServiceLock } from "../../src/service/serviceLock.js";

async function withStore(run: (stateDir: string) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-store-snap-")));
  try { await run(join(root, "state")); } finally { await rm(root, { recursive: true, force: true }); }
}

/** Restore takes the same ownership the opener takes (P0.4): acquire it, run, release. */
async function withLock<T>(stateDir: string, run: (heldUntil: string) => T | Promise<T>): Promise<T> {
  const lock = await acquireServiceLock(stateDir);
  try { return await run(lock.nonce); } finally { lock.release(); }
}

/** Advance the store one committed transaction, whether or not the caller's schema has a domain row handy. */
function commitOne(store: Awaited<ReturnType<typeof openControlStore>>): void {
  store.transaction(() => {
    const next = Number((store.db.prepare("SELECT change_seq FROM projection_state WHERE singleton=1").get() as { change_seq?: unknown } | undefined)?.change_seq ?? 0) + 1;
    store.db.prepare("UPDATE projection_state SET change_seq=? WHERE singleton=1").run(next);
  });
}

/**
 * P0.4: a snapshot must be a real point-in-time image (including WAL-committed pages a bare copy loses), and a restore
 * must not silently drop newer committed work. The drill is the published one from
 * docs/research/2026-12-05-wal-backup-and-effects.md, made executable.
 */
describe("control store backup and restore", () => {
  it("captures committed work a bare file copy would lose, and a restore brings it back", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      const back = join(stateDir, "..");
      try {
        commitOne(store);
        const snap = snapshotStore(stateDir, back, { name: "one" });
        expect(snap.manifest.changeSeq).toBeGreaterThan(0);
        expect(existsSync(snap.path)).toBe(true);
        // Commit more after the snapshot; the live store is ahead.
        commitOne(store);
        expect(numberAt(store, "changeSeq")).toBe(snap.manifest.changeSeq + 1);
      } finally { store.close(); }
      // Restoring the older snapshot would lose the second commit: refuse without --force.
      const plan = planRestore(stateDir, join(back, "one.snapshot"));
      expect(plan.losesWork).toBe(true);
      await withLock(stateDir, (heldUntil) => {
        expect(() => restoreStore(stateDir, join(back, "one.snapshot"), { heldUntil })).toThrow(/would lose work|store-restore-would-lose-work/);
        const restored = restoreStore(stateDir, join(back, "one.snapshot"), { heldUntil, force: true });
        expect(existsSync(restored.replaced)).toBe(true);
      });
      const reopened = await openControlStore({ stateDir });
      try { expect(numberAt(reopened, "changeSeq")).toBe(plan.snapshotMarkers.changeSeq); }
      finally { reopened.close(); }
    });
  });

  it("writes a sidecar manifest naming the bytes, schema and markers", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const snap = snapshotStore(stateDir, back, { name: "m" });
      const manifest = JSON.parse(await readFile(join(back, "m.manifest.json"), "utf8"));
      expect(manifest).toMatchObject({ schema: "orca-store-snapshot-v1", bytes: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
      expect(manifest.schemaVersion).toBeGreaterThan(0);
      expect(manifest.sha256).toBe(snap.manifest.sha256);
      // The lineage evidence a projection marker cannot carry: the store's own durable commit counter and identity.
      expect(manifest.sourceChangeCounter).toBeGreaterThan(0);
      expect(JSON.parse(manifest.identity)).toEqual({ host: expect.any(String), path: stateDir });
    });
  });

  it("refuses a second snapshot under a name already taken, rather than overwriting bytes", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { snapshotStore(stateDir, back, { name: "once" }); expect(() => snapshotStore(stateDir, back, { name: "once" })).toThrow(/store-snapshot-exists/); }
      finally { store.close(); }
    });
  });

  it("refuses a snapshot whose bytes were damaged after it was written", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const snap = snapshotStore(stateDir, back, { name: "d" });
      const bytes = await readFile(snap.path);
      // Flip bytes past the header so the file is still openable-looking but no longer a valid database.
      bytes.writeUInt8(bytes[bytes.length - 100]! ^ 0xff, bytes.length - 100);
      await writeFile(snap.path, bytes);
      expect(() => planRestore(stateDir, snap.path)).toThrow(/integrity|manifest/);
    });
  });

  it("refuses to replace a live store held by its owner even without a socket", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      try {
        const snap = snapshotStore(stateDir, join(stateDir, ".."), { name: "owned" });
        commitOne(store);
        const live = join(stateDir, "control.sqlite");
        const before = await readFile(live);
        // The real ownership test: taking the lock fails while the store's owner is alive, socket or no socket.
        await expect(acquireServiceLock(stateDir)).rejects.toMatchObject({ code: "control-writer-active" });
        // And a restore that merely claims an acquisition it does not hold cannot publish.
        await expect(Promise.resolve().then(() => restoreStore(stateDir, snap.path, { force: true, heldUntil: "not-this-acquisition" })))
          .rejects.toMatchObject({ code: "control-owner-changed" });
        expect(await readFile(live)).toEqual(before);
        store.assertOwner();
      } finally { store.close(); }
    });
  });

  it("refuses valid SQLite bytes whose snapshot manifest does not match them", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      const snap = snapshotStore(stateDir, join(stateDir, ".."), { name: "hash" });
      store.close();
      const path = join(stateDir, "..", "hash.manifest.json");
      await writeFile(path, JSON.stringify({ ...snap.manifest, sha256: "0".repeat(64) }));
      expect(() => planRestore(stateDir, snap.path)).toThrow(expect.objectContaining({ code: "store-restore-manifest-mismatch" }));
    });
  });

  it("refuses a snapshot with no manifest rather than trusting its bytes alone", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      const snap = snapshotStore(stateDir, join(stateDir, ".."), { name: "nomanifest" });
      store.close();
      await rm(join(stateDir, "..", "nomanifest.manifest.json"));
      expect(() => planRestore(stateDir, snap.path)).toThrow(expect.objectContaining({ code: "store-restore-manifest-missing" }));
    });
  });

  it("equal projection markers do not authorize replacing a different database", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      const snap = snapshotStore(stateDir, join(stateDir, ".."), { name: "same-sequence" });
      store.transaction(() => store.db.prepare("INSERT INTO meta VALUES (?,?)").run("local-decision", "acknowledged"));
      expect(numberAt(store, "changeSeq")).toBe(snap.manifest.changeSeq);
      store.close();
      expect(planRestore(stateDir, snap.path).losesWork).toBe(true);
      await withLock(stateDir, (heldUntil) => {
        expect(() => restoreStore(stateDir, snap.path, { heldUntil })).toThrow(expect.objectContaining({ code: "store-restore-would-lose-work" }));
      });
    });
  });

  it("snapshots a store with the panel's own file layout, leaving no restore temp behind on success", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { snapshotStore(stateDir, back, { name: "final" }); } finally { store.close(); }
      await withLock(stateDir, (heldUntil) => restoreStore(stateDir, join(back, "final.snapshot"), { heldUntil, force: true }));
      expect(readdirSync(stateDir).filter((name) => name.includes(".restore-"))).toEqual([]);
    });
  });

  it("keeps the replaced store's sidecars with it instead of deleting them", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { snapshotStore(stateDir, back, { name: "sidecars" }); } finally { store.close(); }
      // A foreign writer may leave a WAL/SHM pair beside the database. Deleting them would detach committed pages from
      // the image the restore keeps; they must move aside with the database. A rollback `-journal` belongs to the same
      // rule: a crashed DELETE-mode writer leaves one, and it must not be left beside the replacement database where
      // SQLite could roll the new file back with the old journal's pages.
      await writeFile(join(stateDir, "control.sqlite-wal"), "stale-wal-bytes");
      await writeFile(join(stateDir, "control.sqlite-shm"), "stale-shm-bytes");
      await writeFile(join(stateDir, "control.sqlite-journal"), "stale-journal-bytes");
      const replaced = await withLock(stateDir, (heldUntil) => restoreStore(stateDir, join(back, "sidecars.snapshot"), { heldUntil, force: true }));
      expect(await readFile(`${replaced.replaced}-wal`, "utf8")).toBe("stale-wal-bytes");
      expect(await readFile(`${replaced.replaced}-shm`, "utf8")).toBe("stale-shm-bytes");
      expect(await readFile(`${replaced.replaced}-journal`, "utf8")).toBe("stale-journal-bytes");
      expect(existsSync(join(stateDir, "control.sqlite-wal"))).toBe(false);
      expect(existsSync(join(stateDir, "control.sqlite-journal"))).toBe(false);
    });
  });
});

/**
 * The change counter a manifest records must describe the SOURCE store. SQLite resets the counter on the copy that
 * `VACUUM INTO` produces (measured: a 20-transaction store has header counter 21, its snapshot 1), so a manifest that
 * recorded the copy's counter made every snapshot look older than a live store with any history, and restore demanded
 * `--force` forever.
 */
describe("snapshot lineage comes from the source store", () => {
  it("records the live store's own commit counter, so a snapshot of the current state does not lose work", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try {
        for (let i = 0; i < 20; i += 1) commitOne(store);
      } finally { store.close(); }
      const live = join(stateDir, "control.sqlite");
      const liveCounter = readChangeCounter(live);
      expect(liveCounter).toBeGreaterThan(20);
      const snap = snapshotStore(stateDir, back, { name: "lineage" });
      // The bug: the copy's counter is ~1. The fix: the manifest names the source's.
      expect(readChangeCounter(snap.path)).toBeLessThan(liveCounter);
      expect(snap.manifest.sourceChangeCounter).toBe(liveCounter);
      // A snapshot of the current state loses nothing, and needs no --force.
      const plan = planRestore(stateDir, snap.path);
      expect(plan.reasons).toEqual([]);
      expect(plan.losesWork).toBe(false);
    });
  });

  it("still refuses a snapshot taken before later commits", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try {
        commitOne(store);
        const snap = snapshotStore(stateDir, back, { name: "older" });
        commitOne(store);
        expect(planRestore(stateDir, snap.path).losesWork).toBe(true);
      } finally { store.close(); }
    });
  });
});

describe("restore ownership at publish", () => {
  it("refuses when another acquisition took the lock after preflight, and leaves the live store untouched", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const snap = snapshotStore(stateDir, back, { name: "takeover" });
      const lock = await acquireServiceLock(stateDir);
      try {
        const live = join(stateDir, "control.sqlite");
        const before = await readFile(live);
        // Another process takes the lock between the caller's acquisition and the publish (a second panel starting).
        const file = join(stateDir, "service-lock", "owner.json");
        const owner = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
        await writeFile(file, JSON.stringify({ ...owner, nonce: "other-acquisition", pid: process.pid }));
        expect(() => restoreStore(stateDir, snap.path, { heldUntil: lock.nonce, force: true }))
          .toThrow(expect.objectContaining({ code: "control-owner-changed" }));
        expect(await readFile(live)).toEqual(before);
      } finally { lock.release(); }
    });
  });
});

describe("bounded restore copy", () => {
  it("copies a large file in bounded chunks and reports its digest", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "orca-stream-copy-")));
    try {
      const source = join(root, "big.bin");
      const target = join(root, "big.copy");
      const chunk = Buffer.alloc(1 << 20, 0x5a);
      const fd = openSync(source, "wx", 0o600);
      try { for (let i = 0; i < 64; i++) writeSync(fd, chunk); } finally { closeSync(fd); }
      const expected = createHash("sha256").update(Buffer.concat(Array.from({ length: 64 }, () => chunk))).digest("hex");
      const before = process.memoryUsage().arrayBuffers;
      const result = copyFileStreaming(source, target);
      const growth = process.memoryUsage().arrayBuffers - before;
      expect(result.bytes).toBe(64 * (1 << 20));
      expect(result.sha256).toBe(expected);
      expect(statSync(target).size).toBe(64 * (1 << 20));
      // A whole-file read would hold >= 64 MiB; the streaming copy holds one chunk at a time.
      expect(growth).toBeLessThan(24 * (1 << 20));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

function numberAt(store: Awaited<ReturnType<typeof openControlStore>>, _key: string): number {
  return Number((store.db.prepare("SELECT change_seq FROM projection_state WHERE singleton=1").get() as { change_seq?: unknown } | undefined)?.change_seq ?? 0);
}