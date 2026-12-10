import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// scripts/*.mjs has no type declarations; the repo's convention is a vite-ignored dynamic import (failureBuckets.test.ts).
const {
  closureOf, environmentFacts, isComputedRead, loadRecord, makeHasher, namedDataFiles,
  notCacheableReason, resultKey, storeRecord, treeHash,
} = await import(/* @vite-ignore */ new URL("../../scripts/testResultsCache.mjs", import.meta.url).href);

/**
 * R10-A (spec 2026-12-10-content-addressed-test-results-design.md): the key, the static "cannot be cached" verdict,
 * and the store. The gate's own partition behaviour is proved in testResultsCacheGate.test.ts.
 */
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "r10-key-"));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
const readIn = (root: string) => (rel: string) => { try { return readFileSync(join(root, rel), "utf8"); } catch { return null; } };
const cleanup: string[] = [];
afterEach(() => { for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tempDir(prefix: string): string { const d = mkdtempSync(join(tmpdir(), prefix)); cleanup.push(d); return d; }

it("keeps the graph-only criterion eligible without reaching the plan reader's process inputs", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const file = "tests/scheduler/graph.test.ts";
  const text = readFileSync(join(root, file), "utf8");
  const flakes = readFileSync(join(root, "docs/handoff/known-load-flakes.md"), "utf8");
  const knownFlake = [...flakes.matchAll(/tests\/[\w./-]+\.test\.tsx?/g)].some(([name]) => name === file);
  const { texts } = closureOf(root, file, { readText: readIn(root) });
  expect(texts.has("src/scheduler/graph.ts")).toBe(true);
  expect(notCacheableReason(text, texts, { computedRead: isComputedRead(text), knownFlake })).toBeNull();
});

describe("closureOf", () => {
  it("follows a transitive literal import", () => {
    const root = repo({ "tests/a.test.ts": 'import "../src/a.js";', "src/a.ts": 'import "./b.js";', "src/b.ts": "export const b = 1;" });
    cleanup.push(root);
    const { files } = closureOf(root, "tests/a.test.ts", { readText: readIn(root) });
    expect([...files].sort()).toEqual(["src/a.ts", "src/b.ts", "tests/a.test.ts"]);
  });
  it("does not follow a non-literal dynamic import", () => {
    const root = repo({ "tests/a.test.ts": 'const m = await import("./x/" + name);' });
    cleanup.push(root);
    const { files } = closureOf(root, "tests/a.test.ts", { readText: readIn(root) });
    expect([...files]).toEqual(["tests/a.test.ts"]);
  });
});

describe("namedDataFiles", () => {
  it("adds a fixture the test names by path", () => {
    const root = repo({ "tests/a.test.ts": 'readFileSync("tests/fixtures/x.json")', "tests/fixtures/x.json": "{}" });
    cleanup.push(root);
    const { files } = namedDataFiles(root, new Map([["tests/a.test.ts", readFileSync(join(root, "tests/a.test.ts"), "utf8")]]));
    expect([...files]).toContain("tests/fixtures/x.json");
  });
});

describe("notCacheableReason", () => {
  it("flags child_process in the closure", () => {
    const root = repo({ "tests/a.test.ts": 'import "../h.js";', "h.ts": 'import { spawn } from "node:child_process";' });
    cleanup.push(root);
    const { texts } = closureOf(root, "tests/a.test.ts", { readText: readIn(root) });
    expect(notCacheableReason(texts.get("tests/a.test.ts")!, texts)).toMatch(/spawns a process/);
  });
  it("flags a non-literal dynamic import in the file itself", () => {
    expect(notCacheableReason('await import("./" + name);', new Map())).toMatch(/non-literal/);
  });
  it("flags a computed read", () => {
    expect(notCacheableReason("readFileSync(join(dir, name))", new Map(), { computedRead: true })).toMatch(/computed/);
  });
  it("flags a known flake", () => {
    expect(notCacheableReason('import "./x.js";', new Map(), { knownFlake: true })).toMatch(/known-load-flakes/);
  });
  it("is null for a plain file", () => {
    expect(notCacheableReason('import "./x.js";', new Map([["a.ts", 'import "./x.js";']]))).toBeNull();
  });
});

describe("isComputedRead", () => {
  it("sees readFileSync(join(...)) and not readFileSync('./literal')", () => {
    expect(isComputedRead("readFileSync(join(dir, name))")).toBe(true);
    expect(isComputedRead("readFileSync('./fixtures/x.json')")).toBe(false);
  });
});

describe("resultKey", () => {
  const base = { suite: "root", files: [["file", "tests/a.test.ts", "f"], ["dep", "src/a.ts", "a"], ["config", "vitest.config.ts", "c"]], identity: [["node", "v22.23.4"]], env: [["TZ", "UTC"]] };
  it("is stable", () => expect(resultKey(base)).toBe(resultKey({ ...base })));
  it("changes when a dependency hash changes", () => {
    expect(resultKey(base)).not.toBe(resultKey({ ...base, files: [["file", "tests/a.test.ts", "f"], ["dep", "src/a.ts", "DIFFERENT"], ["config", "vitest.config.ts", "c"]] }));
  });
  it("changes when a config hash changes", () => {
    expect(resultKey(base)).not.toBe(resultKey({ ...base, files: [["file", "tests/a.test.ts", "f"], ["dep", "src/a.ts", "a"], ["config", "vitest.config.ts", "DIFFERENT"]] }));
  });
  it("changes when an identity fact changes", () => {
    expect(resultKey(base)).not.toBe(resultKey({ ...base, identity: [["node", "v24.22.3"]] }));
  });
  it("changes when an env value changes", () => {
    expect(resultKey(base)).not.toBe(resultKey({ ...base, env: [["TZ", "Asia/Tokyo"]] }));
  });
});

describe("environmentFacts", () => {
  it("keeps stable values and presence-only names", () => {
    const facts = environmentFacts({ TZ: "UTC", PATH: "/x", LANG: "en", ORCA_CONTROL_DIR: "/tmp/y", RANDOM_THING: "1" } as any);
    expect(facts).toEqual([["LANG", "en"], ["ORCA_CONTROL_DIR", "present"], ["PATH", "present"], ["TZ", "UTC"]]);
  });
});

describe("treeHash", () => {
  it("changes when a file under the directory changes", () => {
    const root = repo({ "tests/fixtures/a.json": "1", "tests/fixtures/b.json": "2" });
    cleanup.push(root);
    const before = treeHash(root, "tests/fixtures", (p: string) => makeHasher(root).hash(p));
    writeFileSync(join(root, "tests/fixtures/a.json"), "CHANGED");
    // A fresh hasher: makeHasher caches per gate, which is what stops one run from paying twice; a test that writes
    // between calls must not reuse the cache.
    expect(treeHash(root, "tests/fixtures", (p: string) => makeHasher(root).hash(p))).not.toBe(before);
  });
});

describe("the store", () => {
  it("records a green and reads it back for the same key", () => {
    const gitDir = tempDir("r10-git-");
    expect(loadRecord(gitDir, "root", "tests/a.test.ts", "k1")).toBeNull();
    storeRecord(gitDir, { suite: "root", file: "tests/a.test.ts", key: "k1", durationMs: 10, skippedTests: 0, head: "h" });
    expect(loadRecord(gitDir, "root", "tests/a.test.ts", "k1")!.skippedTests).toBe(0);
  });
  it("a different key is a separate record", () => {
    const gitDir = tempDir("r10-git-");
    storeRecord(gitDir, { suite: "root", file: "tests/a.test.ts", key: "k1", durationMs: 1, skippedTests: 0, head: "h" });
    expect(loadRecord(gitDir, "root", "tests/a.test.ts", "k2")).toBeNull();
  });
  it("a corrupt record is a miss", () => {
    const gitDir = tempDir("r10-git-");
    storeRecord(gitDir, { suite: "root", file: "tests/a.test.ts", key: "k1", durationMs: 1, skippedTests: 0, head: "h" });
    const dir = join(gitDir, "orca-gate", "results", "root", "tests_a.test.ts");
    writeFileSync(join(dir, "k1.json"), "{not json");
    expect(loadRecord(gitDir, "root", "tests/a.test.ts", "k1")).toBeNull();
  });
  it("keeps at most three records per file", () => {
    const gitDir = tempDir("r10-git-");
    for (const k of ["k1", "k2", "k3", "k4", "k5"]) storeRecord(gitDir, { suite: "root", file: "tests/a.test.ts", key: k, durationMs: 1, skippedTests: 0, head: "h" });
    expect(readdirSync(join(gitDir, "orca-gate", "results", "root", "tests_a.test.ts")).length).toBeLessThanOrEqual(3);
  });
});
