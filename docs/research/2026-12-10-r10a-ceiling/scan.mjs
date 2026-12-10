// R10-A ceiling: the share of the test suite that can ever be reused. Run from the repo root:
//   node docs/research/2026-12-10-r10a-ceiling/scan.mjs
// Sum of independent per-file verdicts, root + web; not a wall-clock figure. Measured 2026-12-10 at tree 24104a77.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { execSync } from "node:child_process";
const root = process.cwd();
const { closureOf, notCacheableReason, isComputedRead } = await import(join(root, "scripts/testResultsCache.mjs"));
const files = execSync("find tests web/tests -name '*.test.ts' -o -name '*.test.tsx'", { encoding: "utf8" }).trim().split("\n").filter(Boolean);
const readText = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return null; } };
const reasons = new Map();
let cacheable = 0;
for (const file of files) {
  const { texts } = closureOf(root, file, { readText });
  const text = readText(file) ?? "";
  const reason = notCacheableReason(text, texts, { computedRead: isComputedRead(text) });
  if (!reason) { cacheable++; continue; }
  const kind = reason.split(" (")[0];
  reasons.set(kind, (reasons.get(kind) ?? 0) + 1);
}
console.log(`test files: ${files.length}`);
console.log(`cacheable: ${cacheable} (${(100 * cacheable / files.length).toFixed(1)}%)`);
for (const [k, n] of [...reasons].sort((a, b) => b[1] - a[1])) console.log(`  blind: ${n}  ${k}`);
