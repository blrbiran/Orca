import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { closeSync, copyFileSync, existsSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openControlStore } from "../../src/control/store.js";
import { copyFileStreaming, manifestPathFor, planRestore, readChangeCounter, restoreStore, snapshotStore } from "../../src/control/storeSnapshot.js";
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
      expect(snap.manifest.sourceFileSha256).toBe(sha256File(live));
      expect(snap.manifest.sha256).not.toBe(snap.manifest.sourceFileSha256);
      // The live store matches only the frozen source digest.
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
  it("refuses a staged image that differs from the verified snapshot even if the manifest was replaced too", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      let original, replacement;
      try {
        original = snapshotStore(stateDir, back, { name: "original" });
        commitOne(store);
        replacement = snapshotStore(stateDir, back, { name: "replacement" });
      } finally { store.close(); }
      expect(original.manifest.sha256).not.toBe(replacement.manifest.sha256);
      const live = join(stateDir, "control.sqlite");
      const before = readFileSync(live);
      await withLock(stateDir, (heldUntil) => {
        expect(() => restoreStore(stateDir, original.path, {
          heldUntil, force: true,
          now: () => {
            copyFileSync(replacement.path, original.path);
            copyFileSync(manifestPathFor(replacement.path), manifestPathFor(original.path));
            return 100;
          },
        })).toThrow(expect.objectContaining({ code: "store-restore-manifest-mismatch" }));
      });
      expect(readFileSync(live)).toEqual(before);
      expect(existsSync(`${live}.restore-100`)).toBe(false);
    });
  });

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

const sha256File = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
const sidecarsUnder = (dir: string): string[] => readdirSync(dir).filter((name) => /-(wal|shm|journal)$/.test(name)).sort();
const liveStoreFile = (stateDir: string): string => join(stateDir, "control.sqlite");

describe("store snapshot source evidence", () => {
  it("refuses a snapshot after a run was committed onto its restored image", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const live = liveStoreFile(stateDir);
      const store = await openControlStore({ stateDir });
      try {
        store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES (?,?,?,?)").run("g", 0, 0, "{}");
        for (let i = 0; i < 5; i += 1) commitOne(store);
      } finally { store.close(); }
      const snap = snapshotStore(stateDir, back, { name: "original" });
      // Before any intervening write, the unchanged source is admissible without --force.
      expect(planRestore(stateDir, snap.path).losesWork).toBe(false);
      await withLock(stateDir, (heldUntil) => restoreStore(stateDir, snap.path, { heldUntil }));
      // The restored image is the exact published snapshot, so it too is admissible.
      expect(sha256File(live)).toBe(snap.manifest.sha256);
      expect(planRestore(stateDir, snap.path).losesWork).toBe(false);

      const reopened = await openControlStore({ stateDir });
      try {
        reopened.transaction(() => reopened.db.prepare("INSERT INTO runs VALUES (?,?,?,?,?,?)").run("post-restore-run", "g", "work", 1, 0, "{}"));
        expect(numberAt(reopened, "changeSeq")).toBe(snap.manifest.changeSeq);
      } finally { reopened.close(); }
      // The restored copy's counter is low; the original snapshot's source counter is not. That is the trap.
      expect(readChangeCounter(live)).toBeLessThan(snap.manifest.sourceChangeCounter);
      const bytesWithRun = readFileSync(live);
      const plan = planRestore(stateDir, snap.path);
      expect(plan.losesWork).toBe(true);
      expect(plan.reasons.join("\n")).toContain("match neither");
      await withLock(stateDir, (heldUntil) => {
        expect(() => restoreStore(stateDir, snap.path, { heldUntil }))
          .toThrow(expect.objectContaining({ code: "store-restore-would-lose-work" }));
      });
      expect(readFileSync(live)).toEqual(bytesWithRun);
      const checked = new DatabaseSync(live, { readOnly: true });
      try {
        expect(checked.prepare("SELECT id FROM runs").all()).toEqual([{ id: "post-restore-run" }]);
      } finally { checked.close(); }
    });
  });

  it("refuses a manifest whose optional source digest is not a canonical sha256", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const snap = snapshotStore(stateDir, back, { name: "malformed-proof" });
      const manifestFile = join(back, "malformed-proof.manifest.json");
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
      await writeFile(manifestFile, JSON.stringify({ ...manifest, sourceFileSha256: "A".repeat(64) }));
      expect(() => planRestore(stateDir, snap.path))
        .toThrow(expect.objectContaining({ code: "store-restore-manifest-mismatch" }));
      await writeFile(manifestFile, JSON.stringify({ ...manifest, sourceFileSha256: 42 }));
      expect(() => planRestore(stateDir, snap.path))
        .toThrow(expect.objectContaining({ code: "store-restore-manifest-mismatch" }));
    });
  });

  it("restores over a missing target without requiring force (there is no work to lose)", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const live = liveStoreFile(stateDir);
      const store = await openControlStore({ stateDir });
      let snap: ReturnType<typeof snapshotStore>;
      try { snap = snapshotStore(stateDir, back, { name: "missing-target" }); } finally { store.close(); }
      unlinkSync(live);
      const plan = planRestore(stateDir, snap.path);
      expect(plan.reasons).toEqual([]);
      expect(plan.losesWork).toBe(false);
      await withLock(stateDir, (heldUntil) => {
        expect(restoreStore(stateDir, snap.path, { heldUntil }).restoredTo).toBe(live);
      });
      const reopened = await openControlStore({ stateDir });
      reopened.close();
    });
  });

  it("keeps a legacy manifest usable only for an exact published copy, never for physically different bytes", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const live = liveStoreFile(stateDir);
      const store = await openControlStore({ stateDir });
      let snap: ReturnType<typeof snapshotStore>;
      try { for (let i = 0; i < 4; i += 1) commitOne(store); } finally { store.close(); }
      snap = snapshotStore(stateDir, back, { name: "legacy" });
      const manifestFile = join(back, "legacy.manifest.json");
      const { sourceFileSha256: _omitted, ...rest } = snap.manifest;
      expect(sha256File(live)).not.toBe(snap.manifest.sha256);
      await writeFile(manifestFile, JSON.stringify(rest));
      // The unchanged source is physically different from the `VACUUM INTO` snapshot; without the frozen digest the
      // snapshot cannot prove it, and the reason must say so rather than claim a write happened.
      const differing = planRestore(stateDir, snap.path);
      expect(differing.losesWork).toBe(true);
      expect(differing.reasons.join("; ")).toMatch(/has no unchanged-source evidence/);
      // An exact copy of the verified snapshot's bytes is still a positive proof.
      copyFileSync(snap.path, live);
      const exact = planRestore(stateDir, snap.path);
      expect(exact.reasons).toEqual([]);
      expect(exact.losesWork).toBe(false);
    });
  });

  it.each(["header", "body"])("treats a corrupt live %s conservatively and keeps its bytes on an explicit force", async (damage) => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const live = liveStoreFile(stateDir);
      const store = await openControlStore({ stateDir });
      let snap: ReturnType<typeof snapshotStore>;
      try { commitOne(store); } finally { store.close(); }
      snap = snapshotStore(stateDir, back, { name: "corrupt-live" });
      const garbage = readFileSync(live);
      garbage.fill(0, damage === "header" ? 0 : 100);
      await writeFile(live, garbage);
      const plan = planRestore(stateDir, snap.path);
      expect(plan.losesWork).toBe(true);
      expect(plan.reasons.join("\n")).toContain(damage === "header" ? "rollback-journal header" : "could not be inspected");
      await withLock(stateDir, (heldUntil) => {
        expect(() => restoreStore(stateDir, snap.path, { heldUntil }))
          .toThrow(expect.objectContaining({ code: "store-restore-would-lose-work" }));
        const restored = restoreStore(stateDir, snap.path, { heldUntil, force: true });
        // The corrupt image is preserved, not deleted: a mistaken recovery is itself reversible.
        expect(readFileSync(restored.replaced)).toEqual(garbage);
      });
      expect(sha256File(live)).toBe(snap.manifest.sha256);
      const reopened = await openControlStore({ stateDir });
      reopened.close();
    });
  });

  it.each(["wal", "shm", "journal"])("refuses an exact copy with a %s sidecar", async (suffix) => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      store.close();
      const live = liveStoreFile(stateDir);
      const snap = snapshotStore(stateDir, join(stateDir, ".."));
      copyFileSync(snap.path, live);
      const sidecar = `${live}-${suffix}`;
      await writeFile(sidecar, "unexamined");
      const plan = planRestore(stateDir, snap.path);
      expect(plan.losesWork).toBe(true);
      expect(plan.liveMarkers.schemaVersion).toBe(0);
      expect(plan.reasons.join("\n")).toContain(`-${suffix} sidecar`);
      expect(await readFile(sidecar, "utf8")).toBe("unexamined");
    });
  });

  it("checks identity even when the manifest's source digest matches the live file", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      store.close();
      const live = liveStoreFile(stateDir);
      const back = join(stateDir, "..");
      const snap = snapshotStore(stateDir, back, { name: "identity" });
      const db = new DatabaseSync(live);
      try { db.exec("UPDATE meta SET value='another store' WHERE key='identity'"); } finally { db.close(); }
      await writeFile(join(back, "identity.manifest.json"), JSON.stringify({ ...snap.manifest, sourceFileSha256: sha256File(live) }));
      const plan = planRestore(stateDir, snap.path);
      expect(plan.losesWork).toBe(true);
      expect(plan.reasons).toEqual([expect.stringContaining("the live store is another store")]);
    });
  });

  it("inspects a header-only WAL store without opening it or creating sidecars", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const live = liveStoreFile(stateDir);
      const store = await openControlStore({ stateDir });
      let snap: ReturnType<typeof snapshotStore>;
      try { commitOne(store); } finally { store.close(); }
      snap = snapshotStore(stateDir, back, { name: "wal-header" });
      // A clean WAL-mode store: 2/2 header, no sidecars. Opening it through SQLite would create `-shm`/`-wal`.
      const writer = new DatabaseSync(live);
      try { writer.exec("PRAGMA journal_mode=WAL"); } finally { writer.close(); }
      const header = readFileSync(live).subarray(0, 100);
      expect([header[18], header[19]]).toEqual([2, 2]);
      expect(sidecarsUnder(stateDir)).toEqual([]);
      const before = readdirSync(stateDir).sort();
      const plan = planRestore(stateDir, snap.path);
      expect(plan.losesWork).toBe(true);
      expect(plan.reasons.join("; ")).toMatch(/WAL|rollback-journal/);
      expect(readdirSync(stateDir).sort()).toEqual(before);
      expect(sidecarsUnder(stateDir)).toEqual([]);
    });
  });

  it("does not claim a source digest for a WAL-backed source", async () => {
    await withStore(async (stateDir) => {
      const back = join(stateDir, "..");
      const live = liveStoreFile(stateDir);
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const writer = new DatabaseSync(live);
      try { writer.exec("PRAGMA journal_mode=WAL"); } finally { writer.close(); }
      const snap = snapshotStore(stateDir, back, { name: "wal-source" });
      const manifest = JSON.parse(readFileSync(join(back, "wal-source.manifest.json"), "utf8")) as Record<string, unknown>;
      // The supported SQLite backup path still runs, but raw source bytes are not a proof for a WAL image.
      expect(manifest.sourceFileSha256).toBeUndefined();
      expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(statSync(snap.path).size).toBeGreaterThan(0);
      const probe = new DatabaseSync(snap.path, { readOnly: true });
      try { expect((probe.prepare("PRAGMA integrity_check").get() as { integrity_check?: unknown }).integrity_check).toBe("ok"); }
      finally { probe.close(); }
    });
  });
});

function runGuardProbe(mode: "snapshot" | "sidecar" | "inode" | "unavailable", stateDir: string) {
  const probe = resolve("tests/control/fixtures/storeGuardProbe.mjs");
  const result = spawnSync(process.execPath, ["--import", "tsx", probe, mode, stateDir, join(stateDir, "..")], {
    encoding: "utf8", timeout: 10000,
  });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
  return JSON.parse(result.stdout) as { snap: ReturnType<typeof snapshotStore>; writer?: { wrote: boolean; errcode?: number } };
}

describe("source descriptor guard boundary", () => {
  it("blocks a competing SQLite commit at the VACUUM boundary", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const live = liveStoreFile(stateDir);
      const { snap, writer } = runGuardProbe("snapshot", stateDir);
      expect(writer).toEqual({ wrote: false, errcode: 5 });
      for (const file of [live, snap.path]) {
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          expect(db.prepare("SELECT value FROM meta WHERE key='guard-probe'").get()).toBeUndefined();
          expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
        } finally { db.close(); }
      }
      expect(snap.manifest.sourceFileSha256).toBe(sha256File(live));
    });
  });

  it.each(["sidecar", "inode", "unavailable"] as const)("preserves backup without source proof when the capture sees %s", async (mode) => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      try { commitOne(store); } finally { store.close(); }
      const { snap } = runGuardProbe(mode, stateDir);
      expect(snap.manifest).not.toHaveProperty("sourceFileSha256");
      expect(snap.manifest.sha256).toBe(sha256File(snap.path));
      expect(snap.manifest.changeSeq).toBe(1);
    });
  });
});
/** Store-copies spec 2026-12-20 R3 (#725): a snapshot path is reserved exclusively at 0600; an automatic name is always free. */
describe("snapshot names and modes", () => {
  // C4. Mutations: drop the 1 ms advance -> the second automatic snapshot is refused, red; drop the stem check -> the
  // manifest's exclusive write meets the lone manifest, red.
  it("C4: two automatic snapshots under one clock reading get two names; a lone manifest at the stamp is skipped; a named one still refuses", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      store.close();
      const at = new Date(Date.UTC(2026, 11, 20, 1, 2, 3, 4));
      const stem = (ms: number) => join(stateDir, `control-${new Date(ms).toISOString().replace(/[:.]/g, "-")}`);
      const first = snapshotStore(stateDir, stateDir, { now: () => at });
      const second = snapshotStore(stateDir, stateDir, { now: () => at });
      expect([first.path, second.path]).toEqual([`${stem(at.getTime())}.snapshot`, `${stem(at.getTime() + 1)}.snapshot`]);
      await writeFile(`${stem(at.getTime() + 2)}.manifest.json`, "{}");
      expect(snapshotStore(stateDir, stateDir, { now: () => at, reason: "manual" }).path).toBe(`${stem(at.getTime() + 3)}.snapshot`);
      expect(readFileSync(`${stem(at.getTime() + 2)}.manifest.json`, "utf8")).toBe("{}");
      snapshotStore(stateDir, stateDir, { name: "once" });
      expect(() => snapshotStore(stateDir, stateDir, { name: "once" })).toThrow(/store-snapshot-exists/);
    });
  });

  // C5. Mutation: drop the explicit 0o600 on the reservation -> the umask's 0644, red.
  it("C5: a snapshot is 0600 under a permissive umask, and a failed one leaves no file", async () => {
    await withStore(async (stateDir) => {
      const store = await openControlStore({ stateDir });
      store.close();
      const previous = process.umask(0o022);
      let path: string;
      try { path = snapshotStore(stateDir, stateDir, { reason: "manual" }).path; } finally { process.umask(previous); }
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(manifestPathFor(path)).mode & 0o777).toBe(0o600);
      const before = readdirSync(stateDir).sort();
      // A clock that cannot name a file fails before the reservation; a VACUUM into a missing directory fails after it.
      expect(() => snapshotStore(stateDir, join(stateDir, "missing-dir"), {})).toThrow();
      expect(readdirSync(stateDir).sort()).toEqual(before);
    });
  });
});
