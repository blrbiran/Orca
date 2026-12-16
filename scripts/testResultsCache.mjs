// R10-A (spec 2026-12-10-content-addressed-test-results-design.md §4–§6): one hash per test file over everything it
// reads, a per-worktree store of greens at that hash, and a conservative static "cannot be cached" verdict. The gate
// (scripts/test-affected.mjs) owns when to reuse and when to record; this module owns the facts.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

/** Bump when the set of inputs in this module changes; every stored result becomes unusable, which is the intent. */
export const KEY_VERSION = 1;
const RECORD_VERSION = 1;
const KEEP_PER_FILE = 3;
const CODE = /\.[cm]?[jt]sx?$/;
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'`](\.{1,2}\/[^"'`]+)["'`]/g;
// A dynamic import or require whose argument is not a single complete string literal (a computed or concatenated
// path): the walk cannot see what it loads.
const DYNAMIC_LOAD = /\b(?:import|require)\s*\(\s*([^)]*)/g;
const WHOLE_STRING = /^["'`][^"'`]*["'`]$/;
/** True when `text` loads a module whose path the walk cannot read. Exported for its criterion. */
export function hasNonLiteralLoad(text) {
  for (const [, arg] of text.matchAll(DYNAMIC_LOAD)) if (!WHOLE_STRING.test(arg.trim())) return true;
  return false;
}
const CHILD_PROCESS = /\bfrom\s*["'](?:node:)?child_process["']|require\s*\(\s*["'](?:node:)?child_process["']\s*\)/;
// Repository roots whose files a test may read by path rather than import.
const DATA_ROOTS = ["tests/", "web/tests/", "flows/", "skills/", ".decisions/"];
// A string literal that could name a data file: any quoted string; candidates are filtered by resolution below.
const PATH_LITERAL = /["'`]([^"'`\n]{1,400})["'`]/g;
// A read whose path argument is computed: the scan cannot add the file, so such a test is not cacheable.
const COMPUTED_READ = /\breadFileSync\s*\(\s*(?:join|resolve)\s*\(/;
export const isComputedRead = (text) => COMPUTED_READ.test(text);
const STABLE_ENV = /^(TZ|LANG|LC_[A-Z_]+|CI|NODE_ENV|NODE_OPTIONS)$/;
const PRESENCE_ENV = /^(PATH|HOME|TMPDIR|GIT_DIR|GIT_INDEX_FILE|ORCA_[A-Z0-9_]+)$/;

/** Resolved repo-relative paths (with `.ts`/`.tsx` variants) named by `text`, a file at repo path `file`. */
export function literalImports(root, file, text) {
  const out = [];
  for (const [, spec] of text.matchAll(RELATIVE_IMPORT)) {
    const target = relative(root, join(root, file, "..", spec));
    out.push(target, ...[".ts", ".tsx"].map((ext) => target.replace(/\.[cm]?js$/, ext)));
  }
  return out;
}

/** The transitive set of repo files `entry` reaches through literal imports, plus the entry. Cycle-safe. */
export function closureOf(root, entry, { readText, exists = (p) => existsSync(join(root, p)) }) {
  const seen = new Set([entry]);
  const queue = [entry];
  const texts = new Map();
  while (queue.length) {
    const file = queue.pop();
    const text = readText(file);
    if (text === null) continue;
    texts.set(file, text);
    for (const target of literalImports(root, file, text)) {
      if (!CODE.test(target) || seen.has(target) || target.startsWith("..") || !exists(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return { files: seen, texts };
}

/**
 * Data files the test names by path, either repository-relative (`tests/…`) or relative to the file that names it
 * (`../fixtures/x.json` from `tests/a.test.ts`). A named directory is expanded. `texts` is file -> text. Returns
 * `{ files, unresolved }`; `unresolved` counts path-like literals with no existing target (built at runtime or a URL).
 */
export function namedDataFiles(root, texts, exists = (p) => existsSync(join(root, p))) {
  const files = new Set();
  let unresolved = 0;
  const consider = (p) => {
    const clean = normalize(p);
    if (clean.startsWith("..") || !DATA_ROOTS.some((r) => clean === r.slice(0, -1) || clean.startsWith(r))) return false;
    // An imported code file is already a `dep` row; counting it as data would double-key it under another kind.
    if (CODE.test(clean)) return false;
    if (!exists(clean)) return false;
    if (statSync(join(root, clean)).isDirectory()) {
      for (const f of readdirSync(join(root, clean), { recursive: true })) files.add(`${clean}/${String(f)}`.split(sep).join("/"));
    } else files.add(clean);
    return true;
  };
  for (const [file, text] of texts) {
    for (const [, raw] of text.matchAll(PATH_LITERAL)) {
      const direct = consider(raw.replace(/^\.\//, ""));
      const fromFile = /^\.\.?\//.test(raw) ? consider(relative(root, join(root, file, "..", raw))) : false;
      if (!direct && !fromFile) unresolved += 1;
    }
  }
  return { files, unresolved };
}
const normalize = (p) => p.split(sep).join("/").replace(/\/+/g, "/").replace(/^\.\//, "");

/**
 * Why this file cannot be cached, or null. Deliberately conservative: anything the walk cannot see makes the file run
 * every time, because a wrong green is the failure this design must not have.
 */
export function notCacheableReason(fileText, closureTexts, { computedRead = false, knownFlake = false } = {}) {
  if (knownFlake) return "listed in known-load-flakes.md";
  for (const [file, text] of closureTexts) {
    if (hasNonLiteralLoad(text)) return `non-literal dynamic import (${file})`;
    if (CHILD_PROCESS.test(text)) return `spawns a process (${file})`;
  }
  if (hasNonLiteralLoad(fileText)) return "non-literal dynamic import";
  if (computedRead) return "reads a file whose path is computed";
  return null;
}

/** Stable env values plus presence-only names, expanded. */
export function environmentFacts(env = process.env) {
  const rows = [];
  for (const name of Object.keys(env).sort()) {
    if (STABLE_ENV.test(name)) rows.push([name, env[name] ?? ""]);
    else if (PRESENCE_ENV.test(name)) rows.push([name, env[name] === undefined ? "absent" : "present"]);
  }
  return rows;
}

/** The key: every row sorted and hashed, so callers only supply facts. `files` already holds the test file's bytes
 *  as its `["file", path, hash]` row (spec §4), so no separate fileHash is needed. */
export function resultKey({ suite, files, identity, env }) {
  const lines = [JSON.stringify(["key-version", KEY_VERSION]), JSON.stringify(["suite", suite])];
  // `files` is [[kind, path, hash]]; kind is file|dep|config|setup|data|web.
  for (const [kind, name, hash] of [...files].sort(([a, b], [c, d]) => (a === c ? (b < d ? -1 : 1) : a < c ? -1 : 1))) {
    lines.push(JSON.stringify([kind, name, hash]));
  }
  for (const [name, value] of [...identity].sort(([a], [b]) => (a < b ? -1 : 1))) lines.push(JSON.stringify(["identity", name, String(value)]));
  for (const [name, value] of env) lines.push(JSON.stringify(["env", name, value]));
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** A per-gate hasher: each file is read and hashed once, however many keys name it. */
export function makeHasher(root) {
  const hashes = new Map();
  const texts = new Map();
  return {
    hash(rel) {
      if (!hashes.has(rel)) {
        try { hashes.set(rel, createHash("sha256").update(readFileSync(join(root, rel))).digest("hex")); }
        catch { hashes.set(rel, "missing"); }
      }
      return hashes.get(rel);
    },
    text(rel) {
      if (!texts.has(rel)) {
        try { texts.set(rel, readFileSync(join(root, rel), "utf8")); } catch { texts.set(rel, null); }
      }
      return texts.get(rel);
    },
  };
}

/** Hash of every file under a repo-relative path (file or directory), order-independent. */
export function treeHash(root, rel, hashFile) {
  const abs = join(root, rel);
  if (!existsSync(abs)) return "absent";
  if (!statSync(abs).isDirectory()) return hashFile(rel);
  const lines = [];
  const walk = (sub) => {
    for (const entry of readdirSync(join(abs, sub), { withFileTypes: true })) {
      const p = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) lines.push(`${p}:${hashFile(`${rel}/${p}`)}`);
    }
  };
  walk("");
  return createHash("sha256").update(lines.sort().join("\n")).digest("hex");
}

// --- the store (per worktree: the caller passes the absolute git dir) --------------------------------------------

const sanitize = (s) => s.replace(/[^A-Za-z0-9._-]+/g, "_");
export const resultsDir = (gitDir) => join(gitDir, "orca-gate", "results");
export const recordPath = (gitDir, suite, file, key) => join(resultsDir(gitDir), suite, sanitize(file), `${key}.json`);

/** The recorded green for this exact key, or null. A parse error or version mismatch is a miss. */
export function loadRecord(gitDir, suite, file, key) {
  const p = recordPath(gitDir, suite, file, key);
  if (!existsSync(p)) return null;
  try {
    const record = JSON.parse(readFileSync(p, "utf8"));
    if (record.version !== RECORD_VERSION || record.key !== key || record.file !== file || record.status !== "green") return null;
    return record;
  } catch {
    return null;
  }
}

/** Record a green, atomically (temp + rename); prune to the newest three keys for the file. */
export function storeRecord(gitDir, { suite, file, key, durationMs, skippedTests, skipCountKind, head, at = new Date().toISOString() }) {
  const dir = join(resultsDir(gitDir), suite, sanitize(file));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const record = { version: RECORD_VERSION, suite, file, key, status: "green", head, at, durationMs, skippedTests, skipCountKind };
  const target = recordPath(gitDir, suite, file, key);
  const temp = join(dirname(target), `.${key}.tmp`);
  writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(temp, target);
  prune(gitDir, suite, file, key);
  return record;
}

/** Keep the newest KEEP_PER_FILE records for a file, never dropping `current`. */
export function prune(gitDir, suite, file, current) {
  const dir = join(resultsDir(gitDir), suite, sanitize(file));
  let entries;
  try { entries = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return; }
  if (entries.length <= KEEP_PER_FILE) return;
  const withTime = entries.map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs })).sort((a, b) => b.mtime - a.mtime);
  for (const { name } of withTime.slice(KEEP_PER_FILE)) {
    if (name === `${current}.json`) continue;
    try { unlinkSync(join(dir, name)); } catch { /* another gate pruned it first */ }
  }
}
