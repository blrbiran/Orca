// Tester #560, backup half (human ruling 2026-12-01: 「这轮允许清理」). Orca's whole-database copies -- the profile carry-over
// `control.sqlite.bak.<ms>` and the pre-migration `control.sqlite.pre-v<N>-<ms>` -- accumulated forever (11 + 9 on the
// tester's machine). Orca now keeps the newest three of each kind it wrote, and never touches a copy a person made.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BACKUPS_KEPT, pruneOwnBackups } from "../../src/control/ownedStorage.js";

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
function stateDir(names: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  roots.push(dir);
  for (const name of names) writeFileSync(join(dir, name), name);
  return dir;
}
const left = (dir: string) => readdirSync(dir).sort();

describe("Orca keeps the newest copies of each backup kind it wrote (#560)", () => {
  it("keeps three carry-over copies, newest by epoch then by collision suffix, and leaves everything else", () => {
    const dir = stateDir([
      "control.sqlite",
      "control.sqlite.bak.1795063010214",
      "control.sqlite.bak.1795188802000",
      "control.sqlite.bak.1795188802000-1",
      "control.sqlite.bak.1795900000000",
      "control.sqlite.bak.1794000000000",
      // A person's own copies (a seconds epoch, a date) and the other kind: never candidates here.
      "control.sqlite.bak.1794846678",
      "control.sqlite.bak.20261017",
      "control.sqlite.pre-v24-1794982913850",
    ]);
    expect(BACKUPS_KEPT).toBe(3);
    const pruned = pruneOwnBackups(dir, "carry-over");
    expect(pruned.failed).toEqual([]);
    // mutation: sort oldest first -> the newest are removed, red
    expect(pruned.removed.map((path) => path.slice(dir.length + 1)).sort()).toEqual(["control.sqlite.bak.1794000000000", "control.sqlite.bak.1795063010214"]);
    expect(left(dir)).toEqual([
      "control.sqlite",
      "control.sqlite.bak.1794846678",
      "control.sqlite.bak.1795188802000",
      "control.sqlite.bak.1795188802000-1",
      "control.sqlite.bak.1795900000000",
      "control.sqlite.bak.20261017",
      "control.sqlite.pre-v24-1794982913850",
    ]);
  });

  it("migration copies are pruned on their own count, across schema versions", () => {
    const names = [17, 18, 19, 20, 21].map((v, i) => `control.sqlite.pre-v${v}-179276783915${i}`);
    const dir = stateDir([...names, "control.sqlite.bak.1795900000000"]);
    pruneOwnBackups(dir, "migration");
    expect(left(dir)).toEqual(["control.sqlite.bak.1795900000000", ...names.slice(2)].sort());
  });

  it("never removes what is not a regular file, and three or fewer copies are left alone", () => {
    const dir = stateDir(["control.sqlite.bak.1795000000001", "control.sqlite.bak.1795000000002"]);
    mkdirSync(join(dir, "control.sqlite.bak.1795000000003"));
    symlinkSync(join(dir, "control.sqlite.bak.1795000000001"), join(dir, "control.sqlite.bak.1795000000004"));
    expect(pruneOwnBackups(dir, "carry-over").removed).toEqual([]);
    expect(left(dir)).toHaveLength(4);
  });
});

describe("automatic store snapshots keep the newest five pairs (#725)", () => {
  const stamp = (i: number) => `2026-12-${String(i).padStart(2, "0")}T10-00-00-000Z`;
  // Red on the base: nothing was pruned. Mutation: keep 8 -> nothing removed, red.
  it("removes older auto pairs, never a named one, a lone manifest or a link", async () => {
    const { mkdtempSync, writeFileSync, symlinkSync, readdirSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { pruneOwnSnapshots } = await import("../../src/control/ownedStorage.js");
    const dir = mkdtempSync(join(tmpdir(), "orca-snap-"));
    try {
      for (let i = 1; i <= 8; i += 1) { writeFileSync(join(dir, `control-${stamp(i)}.snapshot`), "s"); writeFileSync(join(dir, `control-${stamp(i)}.manifest.json`), "{}"); }
      writeFileSync(join(dir, "keep-me.snapshot"), "s"); writeFileSync(join(dir, "keep-me.manifest.json"), "{}");
      writeFileSync(join(dir, `control-${stamp(20)}.manifest.json`), "{}"); // a lone manifest
      symlinkSync(join(dir, "keep-me.snapshot"), join(dir, `control-${stamp(21)}.snapshot`)); // a link with an auto name
      const result = pruneOwnSnapshots(dir);
      expect(result.failed).toEqual([]);
      const left = readdirSync(dir).sort();
      for (let i = 1; i <= 3; i += 1) expect(left).not.toContain(`control-${stamp(i)}.snapshot`);
      for (let i = 4; i <= 8; i += 1) expect(left).toEqual(expect.arrayContaining([`control-${stamp(i)}.snapshot`, `control-${stamp(i)}.manifest.json`]));
      expect(left).toEqual(expect.arrayContaining(["keep-me.snapshot", "keep-me.manifest.json", `control-${stamp(20)}.manifest.json`, `control-${stamp(21)}.snapshot`]));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
