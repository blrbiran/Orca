import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquirePanelLock } from "../../src/service/instance.js";
import { processStartTime } from "../../src/service/processInfo.js";
import { appendReleaseHistory, pruneReleases, RELEASE_LOCK } from "../../src/service/releaseRetention.js";

// Owned-storage spec 2026-12-18 rev3 (#725). Each "kept" criterion is green on the base (which deletes nothing) and is
// guarded by the mutation named beside it; each "removed" criterion is red on the base.
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 18, 12);
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) { try { chmodSync(root, 0o700); } catch { /* gone */ } rmSync(root, { recursive: true, force: true }); } });
function root(): string { const r = realpathSync(mkdtempSync(join(tmpdir(), "orca-rel-"))); roots.push(r); return r; }
/** A release directory as Orca packages one; `daysAgo` is its packagedAt. */
function release(dir: string, commit: string, daysAgo: number, stampDay = 1): string {
  const name = `${commit}-2026-12-${String(stampDay).padStart(2, "0")}T00-00-00-000Z`;
  const path = join(dir, name);
  mkdirSync(join(path, "dist"), { recursive: true });
  writeFileSync(join(path, "manifest.json"), JSON.stringify({ schema: "x", packagedAt: new Date(NOW - daysAgo * DAY).toISOString() }));
  return path;
}
const left = (dir: string) => readdirSync(dir).filter((name) => !name.startsWith(".") && !["current", "previous", "activation.json", "activations.jsonl"].includes(name)).sort();
const none = { serviceEntry: null, panelCheckout: null };

describe("release retention (#725)", () => {
  // Red on the base: nothing was removed. Mutation: order by name -> commit hex "fff…" (oldest) is kept, red.
  it("keeps the newest three by packagedAt, whatever the commit prefix says", () => {
    const dir = root();
    const ages: Array<[string, number]> = [["aaaaaaaaaaaa", 1], ["111111111111", 2], ["222222222222", 3], ["ffffffffffff", 10], ["eeeeeeeeeeee", 11]];
    const paths = ages.map(([commit, days], i) => release(dir, commit, days, i + 1));
    writeFileSync(join(dir, "current"), `${paths[0]}\n`);
    const pruned = pruneReleases(dir, none, NOW);
    expect(left(dir)).toEqual(paths.slice(0, 3).map((p) => p.split("/").pop()).sort());
    expect(pruned.removed).toHaveLength(2);
  });

  // Mutations, one per member: drop previous / the service entry / the panel checkout / justWritten / the history /
  // the activation target from the protected set -> that release is removed, red.
  it("keeps everything that may still execute", () => {
    const dir = root();
    const recent = [1, 2, 3].map((d) => release(dir, `a${d}`.padEnd(12, "0"), d, d));
    const [prev, svc, panel, just, hist, act, gone] = [20, 21, 22, 23, 24, 25, 26].map((d, i) => release(dir, `b${i}`.padEnd(12, "0"), d, 10 + i));
    writeFileSync(join(dir, "current"), `${recent[0]}\n`);
    writeFileSync(join(dir, "previous"), `${prev}\n`);
    writeFileSync(join(dir, "activation.json"), JSON.stringify({ schema: "orca-release-activation-v1", phase: "activating", target: act, previous: null, at: "x" }));
    // hist was current two days ago, replaced one day ago: its interval ends inside the 3-day window.
    appendReleaseHistory(dir, hist!, NOW - 2 * DAY, NOW);
    appendReleaseHistory(dir, recent[0]!, NOW - DAY, NOW);
    const pruned = pruneReleases(dir, { serviceEntry: join(svc!, "dist", "cli.js"), panelCheckout: panel!, justWritten: just }, NOW);
    expect(existsSync(gone!)).toBe(false);
    for (const kept of [prev, svc, panel, just, hist, act]) expect(existsSync(kept!), kept).toBe(true);
    expect(pruned.protectedReleases.map((p) => p.why).sort()).toEqual(["activation in progress", "current within the last 3 days", "just written", "previous", "the installed service runs it", "the running panel runs it"].sort());
  });

  // Mutation: compare path strings instead of realpaths -> current reached through the link is not recognised, red.
  it("recognises current through a symlinked root", () => {
    const real = root(), linkParent = root();
    const link = join(linkParent, "releases");
    symlinkSync(real, link);
    const old = [10, 11, 12, 13].map((d, i) => release(real, `c${i}`.padEnd(12, "0"), d, i + 1));
    writeFileSync(join(real, "current"), `${join(link, old[3]!.split("/").pop()!)}\n`);
    pruneReleases(link, none, NOW);
    expect(existsSync(old[3]!)).toBe(true);
  });

  it("prunes nothing when current names a release that does not exist", () => {
    const dir = root();
    const all = [1, 2, 3, 4, 5].map((d, i) => release(dir, `d${i}`.padEnd(12, "0"), d, i + 1));
    writeFileSync(join(dir, "current"), `${join(dir, "missing")}\n`);
    expect(pruneReleases(dir, none, NOW).skipped).toBe("current-unresolvable");
    for (const path of all) expect(existsSync(path)).toBe(true);
  });

  // Mutation: residue age threshold 0 -> the fresh staging directory is removed, red.
  it("removes day-old staging and interrupted removals, keeps a fresh staging directory", () => {
    const dir = root();
    const old = join(dir, `${"e".repeat(12)}-2026-12-01T00-00-00-000Z.staging-${NOW - 2 * DAY}`);
    const fresh = join(dir, `${"e".repeat(12)}-2026-12-02T00-00-00-000Z.staging-${NOW - 60_000}`);
    const removing = join(dir, `.${"f".repeat(12)}-2026-12-01T00-00-00-000Z.removing-123`);
    for (const path of [old, fresh, removing]) mkdirSync(path);
    pruneReleases(dir, none, NOW);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(removing)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  // Mutation: prune without the lock -> it removes while another process holds the root, red.
  it("skips while another live process holds the release root", () => {
    const dir = root();
    const all = [1, 2, 3, 4].map((d, i) => release(dir, `g${i}`.padEnd(12, "0"), d, i + 1));
    const held = acquirePanelLock(join(dir, RELEASE_LOCK), { pid: process.ppid, startTime: processStartTime(process.ppid) ?? "x" }, { startTimeOf: processStartTime });
    expect(held.kind).toBe("acquired");
    try {
      expect(pruneReleases(dir, none, NOW).skipped).toBe("busy");
      for (const path of all) expect(existsSync(path)).toBe(true);
    } finally { if (held.kind === "acquired") held.release(); }
  });

  // Fail soft: a root whose directory entries cannot change reports the failure and throws nothing.
  it("reports a removal it cannot make and does not throw", () => {
    const dir = root();
    [1, 2, 3, 9].forEach((d, i) => release(dir, `h${i}`.padEnd(12, "0"), d, i + 1));
    chmodSync(dir, 0o500);
    try {
      const pruned = pruneReleases(dir, none, NOW);
      // The lock file cannot be created either, so the prune reports that instead of a removal. Mutation: let the
      // lock's error escape -> it throws, red (seen red before the catch was added).
      expect(pruned.removed).toEqual([]);
      expect(pruned.failed[0]?.error).toMatch(/EACCES/);
    } catch (error) {
      expect.fail(`threw: ${(error as Error).message}`);
    } finally { chmodSync(dir, 0o700); }
  });
});
