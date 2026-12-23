// Store-copies spec 2026-12-20 rev2 (#725; criteria rewrite authorised 2026-12-20). Every copy Orca takes of its control
// store is one kind: one classifier (`storeCopies`) and one retention rule (`pruneStoreCopies`) -- the newest three
// automatic copies (snapshots and the legacy bare copies Orca wrote before them), the last two release-switch snapshots,
// and what the caller protects. A control-layer pruner removes only migration, carry-over and legacy copies.
// (Replaces the tester #560 per-kind tests: `control.sqlite.bak.<ms>` and `control.sqlite.pre-v<N>-<ms>` each kept three.)
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fs from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { controlMay, pruneStoreCopies, storeCopies } from "../../src/control/ownedStorage.js";

vi.mock("node:fs", { spy: true });

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  roots.push(dir);
  return dir;
}
const stamp = (day: number) => `2026-12-${String(day).padStart(2, "0")}T10-00-00-000Z`;
const left = (dir: string) => readdirSync(dir).sort();
const epoch = (day: number) => Date.UTC(2026, 11, day, 10);
const sidecar = (dir: string, day: number) => join(dir, `control-${stamp(day)}.manifest.json`);
function snapshot(dir: string, day: number, reason?: string, changes: Record<string, unknown> = {}): string {
  const name = `control-${stamp(day)}.snapshot`;
  const image = "s".repeat(day);
  writeFileSync(join(dir, name), image);
  writeFileSync(sidecar(dir, day), JSON.stringify({
    schema: "orca-store-snapshot-v1", schemaVersion: 28, takenAt: new Date(epoch(day)).toISOString(),
    bytes: day, sha256: createHash("sha256").update(image).digest("hex"), reason, retention: "automatic", ...changes,
  }));
  return name;
}

describe("one classifier for every copy of the control store", () => {
  it("C8: automatic (ISO snapshots and Orca's legacy bare copies), named and other, newest first by one time key", () => {
    const dir = stateDir();
    snapshot(dir, 5, "release-switch");
    writeFileSync(join(dir, `control.sqlite.pre-v24-${epoch(6)}`), "pre");
    writeFileSync(join(dir, `control.sqlite.bak.${epoch(4)}-1`), "bak");
    writeFileSync(join(dir, "control.sqlite.bak.1794846678"), "a person's, seconds epoch");
    writeFileSync(join(dir, "mine.snapshot"), "named");
    writeFileSync(join(dir, "control.sqlite.replaced-1"), "r");
    writeFileSync(join(dir, "control.sqlite.replaced-1-wal"), "rw");
    writeFileSync(join(dir, "control.sqlite"), "live");
    writeFileSync(join(dir, `control-${stamp(9)}.manifest.json`), "{}"); // a lone manifest is no copy
    mkdirSync(join(dir, `control-${stamp(10)}.snapshot`)); // nor a directory
    const copies = storeCopies(dir);
    const automatic = copies.filter((copy) => copy.kind === "automatic");
    // mutation: drop the legacy patterns -> the pre-v and bak copies are "other", red
    expect(automatic.map((copy) => [copy.name, copy.reason, copy.legacy])).toEqual([
      [`control.sqlite.pre-v24-${epoch(6)}`, "migration", true],
      [`control-${stamp(5)}.snapshot`, "release-switch", false],
      [`control.sqlite.bak.${epoch(4)}-1`, "carry-over", true],
    ]);
    expect(copies.filter((copy) => copy.kind === "named").map((copy) => copy.name)).toEqual(["mine.snapshot"]);
    const others = copies.filter((copy) => copy.kind === "other");
    expect(others.map((copy) => [copy.name, copy.bytes]).sort()).toEqual([["control.sqlite.bak.1794846678", 25], ["control.sqlite.replaced-1", 3]]);
  });
});

describe("one retention rule", () => {
  it.each([
    ["explicit named", { retention: "named" }],
    ["legacy manual", { retention: undefined, reason: "manual" }],
    ["legacy without a reason", { retention: undefined, reason: undefined }],
    ["unknown retention", { retention: "future" }],
    ["null retention", { retention: null }],
    ["unknown reason", { reason: "future" }],
    ["unknown schema", { schema: "orca-store-snapshot-v2" }],
    ["invalid schema version", { schemaVersion: -1 }],
    ["invalid time", { takenAt: "not a time" }],
    ["invalid digest", { sha256: "bad digest" }],
    ["invalid size", { bytes: -1 }],
    ["mismatched size", { bytes: 42 }],
  ])("keeps a generated-shaped copy with %s", (_label, changes) => {
    const dir = stateDir();
    const name = snapshot(dir, 1, "migration", changes);
    for (const day of [14, 15, 16]) snapshot(dir, day, "manual");
    expect(pruneStoreCopies(dir)).toEqual({ removed: [], failed: [] });
    expect(existsSync(join(dir, name))).toBe(true);
    expect(existsSync(sidecar(dir, 1))).toBe(true);
    expect(storeCopies(dir).find((copy) => copy.name === name)?.kind).toBe("named");
  });

  it.each(["missing", "corrupt", "symlink"])("keeps a generated-shaped copy with a %s sidecar", (condition) => {
    const dir = stateDir();
    const name = snapshot(dir, 1, "migration");
    const manifest = sidecar(dir, 1);
    if (condition === "missing") unlinkSync(manifest);
    if (condition === "corrupt") writeFileSync(manifest, "{");
    if (condition === "symlink") {
      const target = join(dir, "metadata");
      renameSync(manifest, target);
      symlinkSync(target, manifest);
    }
    for (const day of [14, 15, 16]) snapshot(dir, day, "manual");
    expect(pruneStoreCopies(dir)).toEqual({ removed: [], failed: [] });
    expect(existsSync(join(dir, name))).toBe(true);
    expect(storeCopies(dir).find((copy) => copy.name === name)?.kind).toBe("named");
  });

  it.each(["migration", "carry-over", "release-switch"])("recognizes an old v1 %s copy without a retention marker", (reason) => {
    const dir = stateDir();
    const name = snapshot(dir, 1, reason, { retention: undefined });
    for (const day of [14, 15, 16]) snapshot(dir, day, "release-switch");
    expect(pruneStoreCopies(dir)).toEqual({ removed: [join(dir, name), sidecar(dir, 1)], failed: [] });
    expect(existsSync(join(dir, name))).toBe(false);
    expect(existsSync(sidecar(dir, 1))).toBe(false);
  });

  it("keeps a valid automatic marker outside the generated namespace", () => {
    const dir = stateDir();
    const name = snapshot(dir, 1, "migration");
    const path = join(dir, "mine.snapshot"), manifest = join(dir, "mine.manifest.json");
    renameSync(join(dir, name), path);
    renameSync(sidecar(dir, 1), manifest);
    for (const day of [14, 15, 16]) snapshot(dir, day, "manual");
    expect(pruneStoreCopies(dir)).toEqual({ removed: [], failed: [] });
    expect(existsSync(path)).toBe(true);
    expect(existsSync(manifest)).toBe(true);
  });

  it.each(["snapshot replaced", "sidecar edited within one file timestamp tick"])("leaves a stale candidate with %s intact", async (condition) => {
    const dir = stateDir();
    const name = snapshot(dir, 1, "migration");
    const path = join(dir, name), manifest = sidecar(dir, 1);
    for (const day of [14, 15, 16]) snapshot(dir, day, "manual");
    // Emulate a volume whose timestamp resolution cannot distinguish the in-place edit. Keep all other FS observations real.
    const original = fs.lstatSync(manifest, { bigint: true });
    const sameTick = <T extends fs.Stats | fs.BigIntStats | undefined>(info: T): T => {
      if (condition === "sidecar edited within one file timestamp tick" && typeof info?.ino === "bigint" && info.ino === original.ino && info.dev === original.dev) {
        Object.assign(info, { mtimeNs: original.mtimeNs, ctimeNs: original.ctimeNs });
      }
      return info;
    };
    const { lstatSync: lstat, fstatSync: fstat } = await vi.importActual<typeof fs>("node:fs");
    const spies = [
      vi.spyOn(fs, "lstatSync").mockImplementation(((file, options) => sameTick(lstat(file, options))) as typeof lstat),
      vi.spyOn(fs, "fstatSync").mockImplementation(((fd, options) => sameTick(fstat(fd, options))) as typeof fstat),
    ];
    try {
      const result = pruneStoreCopies(dir, { may: (copy) => {
        if (copy.name !== name) throw new Error(`unexpected candidate: ${copy.name}`);
        if (condition === "snapshot replaced") {
          const replacement = join(dir, "replacement");
          writeFileSync(replacement, "s");
          renameSync(replacement, path);
        } else {
          // Keep the same byte count and inode as well as the coarse timestamps.
          const text = JSON.stringify({ retention: "named" }).padEnd(statSync(manifest).size);
          writeFileSync(manifest, text);
        }
        return true;
      } });
      expect(result).toEqual({ removed: [], failed: [] });
      expect(existsSync(path)).toBe(true);
      expect(existsSync(manifest)).toBe(true);
    } finally { for (const spy of spies) spy.mockRestore(); }
  });

  it("C6: the command layer keeps the newest three and the protected; touches nothing else", () => {
    const dir = stateDir();
    for (const [day, reason] of [[20, "manual"], [19, "migration"], [18, "manual"], [17, "carry-over"]] as const) snapshot(dir, day, reason);
    for (const name of [`control.sqlite.pre-v24-${epoch(3)}`, `control.sqlite.pre-v25-${epoch(4)}`, `control.sqlite.bak.${epoch(2)}`, `control.sqlite.bak.${epoch(2)}-1`]) writeFileSync(join(dir, name), "old");
    writeFileSync(join(dir, "control.sqlite.bak.1794846678"), "a person's");
    writeFileSync(join(dir, "mine.snapshot"), "named");
    writeFileSync(join(dir, "control.sqlite.replaced-1"), "r");
    const protectedOne = snapshot(dir, 1); // explicit automatic, kept only because protected
    symlinkSync(join(dir, "mine.snapshot"), join(dir, `control-${stamp(25)}.snapshot`)); // a link with an automatic name
    const result = pruneStoreCopies(dir, { protect: [join(dir, protectedOne)] });
    expect(result.failed).toEqual([]);
    // mutation: drop `protect` -> the day-1 snapshot is removed, red; drop the legacy patterns -> legacy copies stay, red
    expect(left(dir)).toEqual([
      `control-${stamp(1)}.manifest.json`, `control-${stamp(1)}.snapshot`,
      `control-${stamp(18)}.manifest.json`, `control-${stamp(18)}.snapshot`,
      `control-${stamp(19)}.manifest.json`, `control-${stamp(19)}.snapshot`,
      `control-${stamp(20)}.manifest.json`, `control-${stamp(20)}.snapshot`,
      `control-${stamp(25)}.snapshot`,
      "control.sqlite.bak.1794846678", "control.sqlite.replaced-1", "mine.snapshot",
    ].sort());
  });

  it("C12: the last two release switches survive past the newest three; a control-layer prune removes only migration, carry-over and legacy copies", () => {
    const build = () => {
      const dir = stateDir();
      for (const [day, reason] of [[20, "manual"], [19, "release-switch"], [18, "manual"], [17, "migration"], [16, "release-switch"], [15, "release-switch"], [14, "carry-over"]] as const) snapshot(dir, day, reason);
      snapshot(dir, 13, undefined, { retention: undefined }); // ambiguous v1, retained by either pruner
      writeFileSync(join(dir, `control.sqlite.pre-v24-${epoch(12)}`), "old");
      return dir;
    };
    const snaps = (dir: string) => left(dir).filter((name) => name.endsWith(".snapshot") || name.startsWith("control.sqlite.pre-"));
    const control = build();
    // mutation: `may` that ignores reason (every automatic copy) -> the day-15 switch goes, red
    pruneStoreCopies(control, { may: controlMay });
    expect(snaps(control)).toEqual([13, 15, 16, 18, 19, 20].map((day) => `control-${stamp(day)}.snapshot`).sort());
    const command = build();
    pruneStoreCopies(command);
    // newest three: 20, 19, 18; last two switches: 19, 16 -- the day-15 switch is the third and goes.
    expect(snaps(command)).toEqual([13, 16, 18, 19, 20].map((day) => `control-${stamp(day)}.snapshot`).sort());
  });

  it("C7: a control-layer prune right after its own copy keeps that copy and never a switch's or a person's", () => {
    const dir = stateDir();
    for (const [day, reason] of [[10, "release-switch"], [11, "manual"], [12, "release-switch"], [13, "manual"], [14, "manual"]] as const) snapshot(dir, day, reason);
    snapshot(dir, 9);
    snapshot(dir, 20, "migration");
    pruneStoreCopies(dir, { may: controlMay });
    expect(left(dir).filter((name) => name.endsWith(".snapshot"))).toEqual([9, 10, 11, 12, 13, 14, 20].map((day) => `control-${stamp(day)}.snapshot`));
  });
});
