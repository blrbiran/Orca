import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOrphanContentObserver, keysIn } from "../../src/control/artifactContentScan.js";

vi.mock("node:fs", { spy: true });

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "o-content-"));
  roots.push(root);
  const artifactRoot = join(root, "artifacts");
  const parent = join(artifactRoot, "reader");
  const leaf = join(parent, "data");
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const write = (text: string) => writeFileSync(leaf, text, { mode: 0o600 });
  const observer = createOrphanContentObserver(root);
  const rows = new Map([["reader", { hash: "registered-hash" }]]);
  const round = (artifactKeys: string[], groupKeys: string[] = []) => observer.round(rows, new Set(artifactKeys), new Set(groupKeys));
  return { artifactRoot, parent, leaf, round, write };
}

describe("orphan content observation", () => {
  it("widens coverage in scanner order and projects overlaps against each round", () => {
    const f = fixture();
    f.write("early-shared late-shared");
    expect(f.round(["late-shared"], ["shared"]).contentOf("reader")).toEqual({ keys: ["shared", "late-shared"] });
    expect(f.round(["late-shared", "shared"], ["early-shared", "shared"]).contentOf("reader"))
      .toEqual({ keys: ["early-shared", "shared", "late-shared"] });
    expect(f.round([], ["late-shared"]).contentOf("reader")).toEqual({ keys: ["late-shared"] });
  });

  it("matches legacy order and boundaries without enumerating all bounded substrings", () => {
    const f = fixture();
    const a264 = "z".repeat(264), a265 = `${a264}z`;
    const a263 = "y".repeat(263);
    const keys = ["a-b-c", "b-c", "b", "a-", "a", "A", "A/B", "B", "-a", a264, a265, a263, "z-", "a.", "_a"];
    const text = `a-b-c\0A/B\u00ff ${a264} ${a265} ${a263} z-.-.a.z x-a a-b-c`;
    writeFileSync(f.leaf, Buffer.from(text, "latin1"), { mode: 0o600 });
    const expected = new Set<string>();
    keysIn(text, new Set(keys), expected);
    expect([...expected]).toEqual(["a", "a-", "a-b-c", "b", "b-c", "A", "B", a264, a263, "z-", "a."]);
    const matchAll = String.prototype.matchAll;
    let enumerated = 0;
    const usesLegacyEnumerator = vi.spyOn(String.prototype, "matchAll").mockImplementation(function (this: string, pattern) {
      if (String(this) === text) enumerated++;
      return matchAll.call(this, pattern);
    });
    try {
      expect(f.round(keys.reverse()).contentOf("reader")).toEqual({ keys: [...expected] });
      expect(enumerated).toBe(0);
    } finally { usesLegacyEnumerator.mockRestore(); }
  });

  it("detects a same-size rewrite with restored mtime and the same registered hash", () => {
    const f = fixture();
    const time = new Date("2026-01-01T00:00:00Z");
    f.write("first-key");
    utimesSync(f.leaf, time, time);
    expect(f.round([], ["first-key", "other-key"]).contentOf("reader")).toEqual({ keys: ["first-key"] });
    const before = statSync(f.leaf);
    f.write("other-key");
    utimesSync(f.leaf, time, time);
    expect(statSync(f.leaf)).toMatchObject({ ino: before.ino, size: before.size, mtimeMs: before.mtimeMs });
    expect(f.round([], ["first-key", "other-key"]).contentOf("reader")).toEqual({ keys: ["other-key"] });
  });

  it("observes newly present bytes under the same row in the next round", () => {
    const f = fixture();
    const first = f.round([], ["restored-key"]);
    expect(first.contentOf("reader")).toEqual({ missing: true });
    f.write("restored-key");
    expect(f.round([], ["restored-key"]).contentOf("reader")).toEqual({ keys: ["restored-key"] });
  });

  it.each([
    ["artifactRoot", "root-symlink"], ["parent", "directory-symlink"], ["leaf", "data-symlink"],
  ] as const)("refuses a symlink at %s even if it leads to the same bytes", (path, reason) => {
    const f = fixture();
    f.write("protected-key");
    expect(f.round([], ["protected-key"]).contentOf("reader")).toEqual({ keys: ["protected-key"] });
    renameSync(f[path], `${f[path]}-old`);
    symlinkSync(`${f[path]}-old`, f[path]);
    expect(f.round([], ["protected-key"]).contentOf("reader")).toEqual({ unreadable: reason });
  });

  it("does not reuse an unreadable scan after read permission is restored", () => {
    const f = fixture();
    f.write("restored-key");
    chmodSync(f.leaf, 0o000);
    try {
      expect(f.round([], ["restored-key"]).contentOf("reader")).toEqual({ unreadable: "EACCES" });
    } finally { chmodSync(f.leaf, 0o600); }
    expect(f.round([], ["restored-key"]).contentOf("reader")).toEqual({ keys: ["restored-key"] });
  });

  it.each(["rewrite bytes", "relink parent"] as const)("refuses an observation when a read interleaves with %s", async change => {
    const f = fixture();
    f.write("first-key");
    const original = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(readFileSync).mockImplementationOnce(path => {
      const bytes = original.readFileSync(path);
      if (change === "rewrite bytes") f.write("other-key");
      else {
        renameSync(f.parent, `${f.parent}-old`);
        symlinkSync(`${f.parent}-old`, f.parent);
      }
      return bytes;
    });
    expect(f.round([], ["first-key", "other-key"]).contentOf("reader")).toEqual({ unreadable: "data-changed" });
  });

  it("accepts a regular hard-linked leaf", () => {
    const f = fixture();
    writeFileSync(join(f.parent, "original"), "hard-link-key", { mode: 0o600 });
    linkSync(join(f.parent, "original"), f.leaf);
    expect(f.round([], ["hard-link-key"]).contentOf("reader")).toEqual({ keys: ["hard-link-key"] });
  });
});
