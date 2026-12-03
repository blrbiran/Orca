import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";
import { loadSuiteCountBaselineOnce, outcomeReaderBuiltAt, readSuiteCountBaseline, recordSuiteCountBaseline } from "../../src/control/acceptanceSuiteBaseline.js";

const key = {
  repoId: "repo",
  base: "base-sha",
  command: "npm test",
  setupDigest: "setup-sha",
  reporter: "node-test-tap-v1" as const,
};

async function withStore(run: (store: Awaited<ReturnType<typeof openControlStore>>) => void | Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "orca-suite-baseline-"));
  const store = await openControlStore({ stateDir: root });
  try { await run(store); } finally { store.close(); await rm(root, { recursive: true, force: true }); }
}

function insertLegacyIdentity(store: Awaited<ReturnType<typeof openControlStore>>, identity: string, tests: number | null, exit: string | null, at: number): void {
  store.db.prepare(`INSERT INTO acceptance_failure_baselines
    (repo_id,base,command,setup_digest,reporter,identity,file,test_path_json,diagnostic_hash,source,group_id,run_id,first_seen_at,last_seen_at,tests,exit)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      key.repoId, key.base, key.command, key.setupDigest, key.reporter, identity, "test.js", "[]", "hash", "group-acceptance", "g", "r", at, at, tests, exit,
    );
}

describe("acceptance suite-count baseline", () => {
  it("stores and reads a count only for the exact repository, base, command, setup, and reporter", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    await withStore((store) => {
      baselineModule.recordSuiteCountBaseline(store, { ...key, state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 123 });
      baselineModule.recordSuiteCountBaseline(store, { ...key, state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 123 });
      expect(baselineModule.readSuiteCountBaseline(store, key)).toEqual({ state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 123 });
      expect(baselineModule.readSuiteCountBaseline(store, { ...key, repoId: "other-repo" })).toBeNull();
      expect(baselineModule.readSuiteCountBaseline(store, { ...key, base: "other-base" })).toBeNull();
      expect(baselineModule.readSuiteCountBaseline(store, { ...key, command: "npm run test:full" })).toBeNull();
      expect(baselineModule.readSuiteCountBaseline(store, { ...key, setupDigest: "other-setup" })).toBeNull();
    });
  });

  it("keeps a completed unavailable observation instead of inventing a test count", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    await withStore((store) => {
      baselineModule.recordSuiteCountBaseline(store, { ...key, state: "unavailable", tests: null, exit: "0", source: "base-suite", observedAt: 124 });
      expect(baselineModule.readSuiteCountBaseline(store, key)).toEqual({ state: "unavailable", tests: null, exit: "0", source: "base-suite", observedAt: 124 });
    });
  });

  it("does not replace a completed observation with a contradictory result", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    await withStore((store) => {
      baselineModule.recordSuiteCountBaseline(store, { ...key, state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 123 });
      expect(() => baselineModule.recordSuiteCountBaseline(store, { ...key, state: "counted", tests: 1, exit: "0", source: "base-suite", observedAt: 124 })).toThrow();
      expect(baselineModule.readSuiteCountBaseline(store, key)).toMatchObject({ state: "counted", tests: 552, observedAt: 123 });
    });
  });

  it("reuses legacy identity counts only when every exact-key row agrees", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    await withStore((store) => {
      insertLegacyIdentity(store, "a", 552, "0", 100);
      insertLegacyIdentity(store, "b", 552, "0", 120);
      expect(baselineModule.readSuiteCountBaseline(store, key)).toEqual({ state: "counted", tests: 552, exit: "0", source: "failure-baseline", observedAt: 120 });
    });
  });

  it("does not combine conflicting legacy identity counts into a suite baseline", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    await withStore((store) => {
      insertLegacyIdentity(store, "a", 552, "0", 100);
      insertLegacyIdentity(store, "b", 79, "0", 120);
      expect(baselineModule.readSuiteCountBaseline(store, key)).toBeNull();
    });
  });

  it("coalesces concurrent cache misses into one base-suite load", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    expect(typeof baselineModule.loadSuiteCountBaselineOnce).toBe("function");
    if (typeof baselineModule.loadSuiteCountBaselineOnce !== "function") return;
    await withStore(async (store) => {
      let loads = 0;
      const load = async () => {
        loads += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { state: "counted" as const, tests: 552, exit: "0", source: "base-suite" as const, observedAt: 125 };
      };
      const results = await Promise.all(Array.from({ length: 5 }, () => baselineModule.loadSuiteCountBaselineOnce(store, key, load)));
      expect(loads).toBe(1);
      expect(results.filter((result) => result.loaded)).toHaveLength(1);
      expect(results.map((result) => result.baseline?.tests)).toEqual([552, 552, 552, 552, 552]);
    });
  });

  it("does not cache a base load that failed before a completed observation", async () => {
    const baselineUrl = new URL("../../src/control/acceptanceSuiteBaseline.js", import.meta.url).href;
    const baselineModule = await import(baselineUrl).catch(() => null);
    expect(baselineModule).not.toBeNull();
    if (baselineModule === null) return;
    expect(typeof baselineModule.loadSuiteCountBaselineOnce).toBe("function");
    if (typeof baselineModule.loadSuiteCountBaselineOnce !== "function") return;
    await withStore(async (store) => {
      let loads = 0;
      const failed = await baselineModule.loadSuiteCountBaselineOnce(store, key, async () => { loads += 1; return null; });
      const succeeded = await baselineModule.loadSuiteCountBaselineOnce(store, key, async () => {
        loads += 1;
        return { state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 126 };
      });
      expect(failed).toMatchObject({ baseline: null, loaded: true });
      expect(succeeded.baseline).toMatchObject({ state: "counted", tests: 552 });
      expect(loads).toBe(2);
    });
  });
  // Session c9926f89 (2026-12-03): an `unavailable` count recorded before the reader could count that output (node:test's
  // spec reporter, before ccloop 7abc371) was kept forever, so #387's shortfall rule never fired for that base again.
  it("reads an unavailable count again, once, when it was observed before the installed reader was built", async () => {
    await withStore(async (store) => {
      recordSuiteCountBaseline(store, { ...key, state: "unavailable", tests: null, exit: "0", source: "base-suite", observedAt: 100 });
      let loads = 0;
      const load = async () => { loads += 1; return { state: "counted" as const, tests: 552, exit: "0", source: "base-suite" as const, observedAt: 300 }; };
      // mutation: drop the stale check in loadSuiteCountBaselineOnce -> the old unavailable is returned, loads 0, red
      expect(await loadSuiteCountBaselineOnce(store, key, load, 200)).toMatchObject({ loaded: true, baseline: { state: "counted", tests: 552 } });
      expect(readSuiteCountBaseline(store, key)).toEqual({ state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 300 });
      // Once: the new observation is newer than the reader, so it stands.
      expect(await loadSuiteCountBaselineOnce(store, key, load, 200)).toMatchObject({ loaded: false, baseline: { tests: 552 } });
      expect(loads).toBe(1);
    });
  });

  it("keeps an unavailable count observed after the reader was built, and never re-reads a counted one", async () => {
    await withStore(async (store) => {
      let loads = 0;
      const load = async () => { loads += 1; return { state: "counted" as const, tests: 1, exit: "0", source: "base-suite" as const, observedAt: 300 }; };
      recordSuiteCountBaseline(store, { ...key, state: "unavailable", tests: null, exit: "0", source: "base-suite", observedAt: 250 });
      // mutation: treat every unavailable as stale -> loads 1, red
      expect(await loadSuiteCountBaselineOnce(store, key, load, 200)).toMatchObject({ loaded: false, baseline: { state: "unavailable" } });
      const other = { ...key, base: "other-base" };
      recordSuiteCountBaseline(store, { ...other, state: "counted", tests: 552, exit: "0", source: "base-suite", observedAt: 100 });
      // mutation: drop the state test from stale() -> the counted 552 is replaced by 1, red
      expect(await loadSuiteCountBaselineOnce(store, other, load, 200)).toMatchObject({ loaded: false, baseline: { tests: 552 } });
      // An unknown reader build time changes nothing.
      expect(await loadSuiteCountBaselineOnce(store, key, load, null)).toMatchObject({ loaded: false, baseline: { state: "unavailable" } });
      expect(loads).toBe(0);
    });
  });

  it("knows when the installed reader was built (ccloop's dist/build-info.json)", () => {
    expect(outcomeReaderBuiltAt()).toEqual(expect.any(Number));
  });
});
