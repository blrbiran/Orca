// Tester #468: the panel measures <stateDir>/artifacts at most once per interval and leaves the answer for `orca status`.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ARTIFACTS_SIZE_FILE, createArtifactsSizer, readArtifactsSize } from "../../src/control/artifactsSizeCache.js";

const dirs: string[] = [];
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const stateDir = (): string => { const dir = mkdtempSync(join(tmpdir(), "artifacts-size-")); dirs.push(dir); return dir; };

describe("the panel's artifacts size cache (#468)", () => {
  it("measures at once, writes 0600, and measures again only after the interval", async () => {
    const dir = stateDir();
    mkdirSync(join(dir, "artifacts", "a"), { recursive: true });
    writeFileSync(join(dir, "artifacts", "a", "data"), "12345");
    let now = 1_000;
    const sizer = createArtifactsSizer(dir, { intervalMs: 60_000, now: () => now });
    expect(await readArtifactsSize(dir)).toBeNull();
    await sizer.maybeRun();
    expect(await readArtifactsSize(dir)).toEqual({ bytes: 5, truncated: false, at: 1_000 });
    expect(statSync(join(dir, ARTIFACTS_SIZE_FILE)).mode & 0o777).toBe(0o600);
    writeFileSync(join(dir, "artifacts", "a", "data"), "1234567890");
    now = 30_000;
    await sizer.maybeRun();
    // mutation: drop the interval test (measure on every pump) -> 10 bytes here, red.
    expect((await readArtifactsSize(dir))?.bytes).toBe(5);
    now = 61_000;
    await sizer.maybeRun();
    expect(await readArtifactsSize(dir)).toEqual({ bytes: 10, truncated: false, at: 61_000 });
  });

  // 2026-12-03: a measurement the panel's first pump started outlived the panel's close() and wrote into a state directory
  // the caller was already removing (ENOTEMPTY in test teardown). stop() is what close() waits on.
  it("stop() resolves only after the measurement in flight has written, and no measurement starts after it", async () => {
    const dir = stateDir();
    let now = 1_000;
    const sizer = createArtifactsSizer(dir, { intervalMs: 60_000, now: () => now });
    void sizer.maybeRun();
    await sizer.stop();
    // mutation: stop() returns Promise.resolve() instead of the run in flight -> the file is not written yet, red here.
    expect(await readArtifactsSize(dir)).toEqual({ bytes: 0, truncated: false, at: 1_000 });
    rmSync(join(dir, ARTIFACTS_SIZE_FILE));
    now = 120_000;
    await sizer.maybeRun();
    // mutation: drop the `stopped` check in maybeRun -> a fresh measurement is written after stop, red here.
    expect(await readArtifactsSize(dir)).toBeNull();
  });

  it("a failed measurement is written, not thrown, and leaves no answer", async () => {
    const lines: string[] = [];
    const missing = join(stateDir(), "gone");
    await createArtifactsSizer(missing, { log: (line) => lines.push(line) }).maybeRun();
    expect(lines.join("")).toContain("artifacts size not measured");
    expect(await readArtifactsSize(missing)).toBeNull();
  });
});
