/**
 * Tester #560 §2.4: reachability as code. Every source file that names the canonical-record store (a strict read, a start
 * envelope read, or the table by name) is listed and classified in RECORD_READ_SITES. A new reader fails here until someone
 * reads it and says why a pruned prompt cannot reach it (or that it fails closed by name if it does).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { RECORD_READ_SITES } from "../../src/control/recordPrune.js";

const ROOT = join(import.meta.dirname, "..", "..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  });
}
const count = (text: string, token: string) => text.split(token).length - 1;

describe("the record read-site registry", () => {
  it("lists exactly the files that name the store, with their counts", () => {
    const found: Record<string, { readCanonicalRecord: number; readStartEnvelope: number; table: number }> = {};
    for (const path of sources(join(ROOT, "src"))) {
      const text = readFileSync(path, "utf8");
      const entry = { readCanonicalRecord: count(text, "readCanonicalRecord("), readStartEnvelope: count(text, "readStartEnvelope("), table: count(text, "execution_snapshots") };
      if (entry.readCanonicalRecord + entry.readStartEnvelope + entry.table > 0) found[relative(ROOT, path)] = entry;
    }
    const listed = Object.fromEntries(Object.entries(RECORD_READ_SITES).map(([file, site]) => [file, { readCanonicalRecord: site.readCanonicalRecord, readStartEnvelope: site.readStartEnvelope, table: site.table }]));
    expect(found).toEqual(listed);
  });

  it("counts webService's direct record reads exactly (estimate-contract path retired by 9c314f011)", () => {
    const source = readFileSync(join(ROOT, "src/control/webService.ts"), "utf8");
    expect(count(source, "readCanonicalRecord(")).toBe(2); // 3 until 2026-12-25: the amendment writer moved to contractAmendment.ts
    expect(Object.keys(RECORD_READ_SITES)).toContain("src/control/webService.ts");
  });

  it("gives every site a class and a reason", () => {
    for (const [file, site] of Object.entries(RECORD_READ_SITES)) {
      expect(site.classes.length, file).toBeGreaterThan(0);
      expect(site.why.length, file).toBeGreaterThan(0);
    }
  });
});
