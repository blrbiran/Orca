/**
 * Tester #725 (2026-12-20): `status --disk` counted Orca's own kinds, but ~/.orca held gigabytes it never named -- hand
 * backups (`backups/pre-schema18-…`, `control-bak-<date>`), an earlier state directory (`control/orca-<id>.runs`),
 * the panel's logs -- so the total a person saw in Finder did not add up. The line now ends with what else is under the
 * Orca root, its total and the largest entries, without claiming or removing any of it.
 * Rule 17: HOME is a temp directory; nothing reads or writes the real ~/.orca.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { diskCheck } from "../../src/commands/status.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function file(path: string, bytes: number): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, Buffer.alloc(bytes));
}

describe("status --disk names what else is under the Orca root (#725)", () => {
  it("sums the uncounted entries one level into the root, control/ and panel/, and names the three largest", async () => {
    const home = mkdtempSync(join(tmpdir(), "orca-disk-other-"));
    roots.push(home);
    const orca = join(home, ".orca");
    const stateDir = join(orca, "control", "panel");
    mkdirSync(stateDir, { recursive: true });
    // Counted elsewhere on the line: the state directory, its runs and workspaces, the releases.
    file(join(stateDir, "artifacts", "a"), 7000);
    file(join(`${stateDir}.runs`, "run-1", "x"), 7000);
    file(join(`${stateDir}.workspaces`, "w"), 7000);
    file(join(orca, "panel", "releases", "r1", "f"), 7000);
    // Not counted anywhere else.
    file(join(orca, "backups", "pre-schema18", "control.sqlite"), 2000);
    file(join(orca, "control-bak-20261020", "control.sqlite"), 1000);
    file(join(orca, "control", "orca-e0c92460.runs", "r"), 500);
    file(join(orca, "panel", "logs", "panel.err.log"), 100);
    file(join(orca, "agents.json"), 10);

    const fact = (await diskCheck({ env: { HOME: home }, stateDirFlag: stateDir, checkout: stateDir })).fact;
    // mutation: count the releases or the state directory again as "other" -> 3.6K becomes 10.4K or more, red
    // mutation: list only the root's own entries (no control/, no panel/) -> orca-e0c92460.runs and logs vanish, red
    expect(fact).toContain(`other under ${orca} 3.5K (largest: backups 2.0K, control-bak-20261020 1000B, control/orca-e0c92460.runs 500B; listed, never removed by status or gc)`);
  });

  it("says nothing more when the root holds only what the line already counts", async () => {
    const home = mkdtempSync(join(tmpdir(), "orca-disk-other-"));
    roots.push(home);
    const stateDir = join(home, ".orca", "control", "panel");
    mkdirSync(stateDir, { recursive: true });
    const fact = (await diskCheck({ env: { HOME: home }, stateDirFlag: stateDir, checkout: stateDir })).fact;
    expect(fact).not.toContain("other under");
  });
});
