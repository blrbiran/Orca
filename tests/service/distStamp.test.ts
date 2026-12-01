// Tester #611: panel.json carries the checkout and dist fingerprint the panel loaded, so `orca status` can name a panel
// still running an earlier build. These pin the record's two ends: what the panel writes, and that the reader keeps it.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { distFingerprint } from "../../src/service/distStamp.js";
import { readPanelJson, writePanelJson } from "../../src/service/instance.js";
import { loadedCode } from "../../src/service/servicePanel.js";

const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const temp = (): string => { const root = mkdtempSync(join(tmpdir(), "ds-")); roots.push(root); return root; };

describe("dist fingerprint (#611)", () => {
  it("moves when any built file is rewritten, and is null without a dist", () => {
    const root = temp();
    expect(distFingerprint(root)).toBeNull();
    mkdirSync(join(root, "dist", "a"), { recursive: true });
    writeFileSync(join(root, "dist", "cli.js"), "x");
    writeFileSync(join(root, "dist", "a", "b.js"), "y");
    const first = distFingerprint(root);
    expect(first).toMatch(/^sha256:/);
    expect(distFingerprint(root)).toBe(first);
    // A nested file only: a fingerprint of dist/cli.js alone would miss it.
    writeFileSync(join(root, "dist", "a", "b.js"), "yy");
    const later = Date.now() / 1000 + 5;
    utimesSync(join(root, "dist", "a", "b.js"), later, later);
    expect(distFingerprint(root)).not.toBe(first);
  });

  it("the panel records its checkout and fingerprint, and panel.json reads them back", () => {
    const root = temp();
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist", "cli.js"), "x");
    expect(loadedCode(root)).toEqual({ checkout: root, dist: distFingerprint(root) });
    const file = join(root, "panel.json");
    writePanelJson(file, { pid: 7, startTime: "t", url: "http://127.0.0.1:1", socketPath: null, version: "0", ...loadedCode(root) });
    // mutation: the reader rebuilds the body without the two new fields -> undefined, red
    expect(readPanelJson(file)).toMatchObject({ kind: "valid", body: { checkout: root, dist: distFingerprint(root) } });
    // A panel.json from before #611 still reads.
    writeFileSync(file, JSON.stringify({ pid: 7, startTime: "t", url: "u", socketPath: null, version: "0" }));
    const old = readPanelJson(file);
    expect(old.kind).toBe("valid");
    if (old.kind === "valid") expect(old.body.dist).toBeUndefined();
  });
});
