// Store-copies spec 2026-12-20 rev2 (#725; criteria rewrite authorised 2026-12-20). Every copy Orca takes of its control
// store is one kind: one classifier (`storeCopies`) and one retention rule (`pruneStoreCopies`) -- the newest three
// automatic copies (snapshots and the legacy bare copies Orca wrote before them), the last two release-switch snapshots,
// and what the caller protects. A control-layer pruner removes only migration, carry-over and legacy copies.
// (Replaces the tester #560 per-kind tests: `control.sqlite.bak.<ms>` and `control.sqlite.pre-v<N>-<ms>` each kept three.)
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { controlMay, pruneStoreCopies, storeCopies } from "../../src/control/ownedStorage.js";

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  roots.push(dir);
  return dir;
}
const stamp = (day: number) => `2026-12-${String(day).padStart(2, "0")}T10-00-00-000Z`;
function snapshot(dir: string, day: number, reason?: string): string {
  const name = `control-${stamp(day)}.snapshot`;
  writeFileSync(join(dir, name), "s".repeat(day));
  writeFileSync(join(dir, `control-${stamp(day)}.manifest.json`), JSON.stringify(reason === undefined ? { takenAt: "x" } : { reason }));
  return name;
}
const left = (dir: string) => readdirSync(dir).sort();
const epoch = (day: number) => Date.UTC(2026, 11, day, 10);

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
  it("C6: the command layer keeps the newest three, the last two release switches and the protected; touches nothing else", () => {
    const dir = stateDir();
    for (const [day, reason] of [[20, "manual"], [19, "migration"], [18, "manual"], [17, "carry-over"]] as const) snapshot(dir, day, reason);
    for (const name of [`control.sqlite.pre-v24-${epoch(3)}`, `control.sqlite.pre-v25-${epoch(4)}`, `control.sqlite.bak.${epoch(2)}`, `control.sqlite.bak.${epoch(2)}-1`]) writeFileSync(join(dir, name), "old");
    writeFileSync(join(dir, "control.sqlite.bak.1794846678"), "a person's");
    writeFileSync(join(dir, "mine.snapshot"), "named");
    writeFileSync(join(dir, "control.sqlite.replaced-1"), "r");
    const protectedOne = snapshot(dir, 1); // old, reason-less: kept only because protected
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
      snapshot(dir, 13); // reason-less, from before 2026-12-20
      writeFileSync(join(dir, `control.sqlite.pre-v24-${epoch(12)}`), "old");
      return dir;
    };
    const snaps = (dir: string) => left(dir).filter((name) => name.endsWith(".snapshot") || name.startsWith("control.sqlite.pre-"));
    const control = build();
    // mutation: `may` that ignores reason (every automatic copy) -> the day-15 switch and day-13 reason-less go, red
    pruneStoreCopies(control, { may: controlMay });
    expect(snaps(control)).toEqual([13, 15, 16, 18, 19, 20].map((day) => `control-${stamp(day)}.snapshot`).sort());
    const command = build();
    pruneStoreCopies(command);
    // newest three: 20, 19, 18; last two switches: 19, 16 -- the day-15 switch is the third and goes.
    expect(snaps(command)).toEqual([16, 18, 19, 20].map((day) => `control-${stamp(day)}.snapshot`).sort());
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
