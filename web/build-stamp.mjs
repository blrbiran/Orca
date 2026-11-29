#!/usr/bin/env node
/**
 * Tester #523: `orca status` judged the Web bundle by mtime — any source file newer than `web/dist/index.html` was
 * "stale". Two things mtime gets wrong, both measured in the ledger:
 *
 *  1. `git checkout` / `git stash` reset a file's mtime to the checkout time, so a bundle built afterwards still looks
 *     stale (or, worse, a *rebuilt* tree whose checkout touched sources before the build looks fine while the served
 *     bundle is from an older commit).
 *  2. Nothing tied the bundle to what it was built FROM. A `build` that silently failed, or a bundle copied between
 *     trees, passed.
 *
 * This writes a digest of the build's inputs next to the bundle, and `orca status` compares that digest against the
 * sources it reads now. Content, not clock.
 *
 * Run from `web/` as part of `vite build` (web/package.json's build script): the file list is `web/`'s own sources plus
 * the workspace manifests, read in a stable order so two trees with the same content agree.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WEB_BUILD_STAMP = "build-stamp.json";
const here = dirname(fileURLToPath(import.meta.url));

/** The inputs a Web build reads, relative to the web root; `.git` and the output directory are never inputs. */
export function buildInputs(webRoot) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
      const full = join(dir, entry.name);
      const rel = relative(webRoot, full);
      if (rel === "dist" || rel === "node_modules") continue;
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.isFile()) continue;
      // Tool caches and test output are not build inputs.
      if (/(^|\/)(coverage|\.vitest|\.vite)(\/|$)/.test(rel)) continue;
      out.push(rel);
    }
  };
  walk(webRoot);
  // The root manifest decides React's version and the workspace layout; a bundle built against another one is stale.
  for (const sibling of ["package.json", "package-lock.json", "tsconfig.json", "tsconfig.build.json"]) {
    const path = join(webRoot, "..", sibling);
    if (existsSync(path)) out.push(`../${sibling}`);
  }
  return out.sort();
}

/** The digest of every input's content. Sizes and mtimes take no part: two trees with the same bytes agree. */
export function buildDigest(webRoot) {
  const hash = createHash("sha256");
  for (const rel of buildInputs(webRoot)) {
    const full = resolve(webRoot, rel);
    hash.update(rel);
    hash.update("\0");
    hash.update(readFileSync(full));
    hash.update("\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

if (process.argv[1] !== undefined && import.meta.url === `file://${resolve(process.argv[1])}`) {
  const webRoot = process.argv[2] ?? here;
  const stamp = { v: 1, digest: buildDigest(webRoot), writtenAt: new Date().toISOString() };
  writeFileSync(join(webRoot, "dist", WEB_BUILD_STAMP), `${JSON.stringify(stamp, null, 2)}\n`);
  console.log(`web-build-stamp: ${stamp.digest}`);
}