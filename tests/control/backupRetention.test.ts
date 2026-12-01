// Tester #560, backup half (human ruling 2026-12-01: 「这轮允许清理」). Orca's whole-database copies -- the profile carry-over
// `control.sqlite.bak.<ms>` and the pre-migration `control.sqlite.pre-v<N>-<ms>` -- accumulated forever (11 + 9 on the
// tester's machine). Orca now keeps the newest three of each kind it wrote, and never touches a copy a person made.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BACKUPS_KEPT, pruneOwnBackups } from "../../src/control/backupRetention.js";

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
