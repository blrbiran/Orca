import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Tester #611: a fingerprint of the built backend a process loaded, so `orca status` can tell a panel still running an
 * earlier build from one running the dist on disk. It covers every `dist/**\/*.js` by (path, size, mtime): `tsc` rewrites
 * each output on a build, so any rebuild moves it, and reading stats is cheap enough for every status call. Content
 * hashing would also hold across a `touch`, but the build is the event that matters and it always writes the files.
 * Null when the checkout has no dist.
 */
export function distFingerprint(checkout: string): string | null {
  const dist = join(checkout, "dist");
  let items;
  try { items = readdirSync(dist, { withFileTypes: true, recursive: true }); }
  catch { return null; }
  const rows: string[] = [];
  for (const item of items) {
    if (!item.isFile() || !item.name.endsWith(".js")) continue;
    const file = join(item.parentPath, item.name);
    const stat = statSync(file);
    rows.push(`${relative(dist, file)}\0${stat.size}\0${Math.trunc(stat.mtimeMs)}`);
  }
  if (rows.length === 0) return null;
  rows.sort();
  return `sha256:${createHash("sha256").update(rows.join("\n")).digest("hex")}`;
}
