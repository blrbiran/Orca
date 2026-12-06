#!/usr/bin/env node
// The build identity of this checkout's backend: what `npm run build` just produced, so `orca version`, `orca status`
// and the release artifact can name the exact commit and bytes a running panel loaded. ccloop writes the same file for
// its own builds (`dist/build-info.json`); Orca did not have one, so a panel could only be compared by path/size/mtime.
//
// Written by `npm run build` after `tsc`, over `dist/**/*.js` only (the compiled backend; `web/dist` has its own stamp).
// A source checkout with no `.git`, or a git that cannot answer, records `commit: null` rather than guessing.
//
//   node scripts/write-build-info.mjs [--dist <dir>] [--checkout <dir>]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const args = process.argv.slice(2);
const argOf = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
const checkout = resolve(argOf("--checkout", join(dirname(fileURLToPath(import.meta.url)), "..")));
const dist = resolve(argOf("--dist", join(checkout, "dist")));

function git(...rest) {
  try { return execFileSync("/usr/bin/git", ["-C", checkout, ...rest], { encoding: "utf8" }).trim(); }
  catch { return null; }
}

/** Every compiled backend file by (path, size, mtime, sha256), sorted, hashed into one tree digest. */
function treeDigest() {
  if (!existsSync(dist)) return { treeSha256: null, files: 0 };
  const rows = [];
  for (const item of readdirSync(dist, { withFileTypes: true, recursive: true })) {
    if (!item.isFile() || !item.name.endsWith(".js")) continue;
    const file = join(item.parentPath, item.name);
    const bytes = readFileSync(file);
    rows.push(`${relative(dist, file)}\0${bytes.length}\0${createHash("sha256").update(bytes).digest("hex")}`);
  }
  rows.sort();
  if (rows.length === 0) return { treeSha256: null, files: 0 };
  return { treeSha256: `sha256:${createHash("sha256").update(rows.join("\n")).digest("hex")}`, files: rows.length };
}

const commit = git("rev-parse", "HEAD");
const dirty = git("status", "--porcelain") !== null && (git("status", "--porcelain") ?? "") !== "";
const version = (() => { try { return JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")).version ?? null; } catch { return null; } })();
const { treeSha256, files } = treeDigest();
const info = {
  schema: "orca-build-info-v1",
  commit, dirty, version, treeSha256, files,
  builtAt: new Date().toISOString(),
  node: process.version,
};
if (!existsSync(dist)) { console.error(`write-build-info: ${dist} does not exist; run tsc first`); process.exit(1); }
writeFileSync(join(dist, "build-info.json"), `${JSON.stringify(info, null, 2)}\n`, { mode: 0o644 });
console.log(`build-info: ${commit ?? "no-git"}${dirty ? " (dirty)" : ""} ${treeSha256 ?? ""} ${files} files`);