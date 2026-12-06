import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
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

/**
 * The build identity a checkout's `dist/build-info.json` records (scripts/write-build-info.mjs writes it on every
 * `npm run build`): the commit, whether the tree was dirty, the version and a digest of the compiled bytes. Null when
 * the file is missing or is not the shape this build writes -- an older dist predates it, which is said, not guessed.
 */
export interface BuildInfo { schema: "orca-build-info-v1"; commit: string | null; dirty: boolean; version: string | null; treeSha256: string | null; files: number; builtAt: string; node: string }
export function readBuildInfo(checkout: string): BuildInfo | null {
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(join(checkout, "dist", "build-info.json"), "utf8")); }
  catch { return null; }
  const value = parsed as Partial<BuildInfo> | null;
  if (value === null || typeof value !== "object" || value.schema !== "orca-build-info-v1") return null;
  return {
    schema: "orca-build-info-v1", commit: typeof value.commit === "string" ? value.commit : null,
    dirty: value.dirty === true, version: typeof value.version === "string" ? value.version : null,
    treeSha256: typeof value.treeSha256 === "string" ? value.treeSha256 : null,
    files: Number.isSafeInteger(value.files) ? (value.files as number) : 0,
    builtAt: typeof value.builtAt === "string" ? value.builtAt : "", node: typeof value.node === "string" ? value.node : "",
  };
}
