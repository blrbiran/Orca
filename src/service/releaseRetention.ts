import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { acquirePanelLock } from "./instance.js";
import { processStartTime } from "./processInfo.js";
import { ServiceRejection } from "./rejection.js";

/**
 * Owned-storage spec 2026-12-18 rev3 (#725): the release root keeps the newest RELEASES_KEPT artifacts plus every one
 * that may still execute, and nothing else Orca wrote. Every writer of the root (`release use`, the recovery of an
 * interrupted activation, the build's final rename, and this prune) holds RELEASE_LOCK.
 */
export const RELEASES_KEPT = 3;
/** A release that was `current` within this window stays: a detached ccloop child can outlive the panel restart. */
export const RELEASE_RECENT_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
const RESIDUE_AGE_MS = 24 * 60 * 60 * 1000;
export const RELEASE_LOCK = "release.lock";
export const RELEASE_HISTORY = "activations.jsonl";
const RELEASE_NAME = /^(?:[0-9a-f]{1,12}|no-commit)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const STAGING = /^(?:[0-9a-f]{1,12}|no-commit)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.staging-(\d{13,})$/;
const REMOVING = /^\..+\.removing-\d+$/;
const TEMP = /\.\d+\.\d{13,}\.tmp$/;
/** Files and directories of the root that are Orca's own bookkeeping, never counted as a person's. */
export const RELEASE_CONTROL_NAMES = new Set(["current", "previous", "activation.json", RELEASE_LOCK, RELEASE_HISTORY, "logs"]);

/**
 * Run `work` holding the release root's lock. `wait` retries for up to 5 s and then refuses `release-root-busy`; `skip`
 * returns `"busy"` at once. The lock is the panel lock's own mechanism (pid + start time, stale when the pid is gone).
 */
export function withReleaseLock<T>(releaseRoot: string, mode: "wait" | "skip", work: () => T): T | "busy" {
  const self = { pid: process.pid, startTime: processStartTime(process.pid) ?? "unknown" };
  const deadline = Date.now() + (mode === "wait" ? 5000 : 0);
  for (;;) {
    const outcome = acquirePanelLock(join(releaseRoot, RELEASE_LOCK), self, { startTimeOf: processStartTime });
    if (outcome.kind === "acquired") {
      try { return work(); } finally { outcome.release(); }
    }
    if (Date.now() >= deadline) {
      if (mode === "skip") return "busy";
      throw new ServiceRejection("release-root-busy", `another orca process (pid ${outcome.holder.pid}) holds ${join(releaseRoot, RELEASE_LOCK)}; try again`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

/** Record that `target` became current at `at` (call under the lock). Entries older than the window are trimmed. */
export function appendReleaseHistory(releaseRoot: string, target: string, at: number, now: number = at): void {
  const kept = trimmedHistory(readHistory(releaseRoot), now);
  const lines = [...kept, { target, at }].map((entry) => JSON.stringify(entry)).join("\n");
  writeFileSync(join(releaseRoot, RELEASE_HISTORY), `${lines}\n`, { mode: 0o600 });
}

function readHistory(releaseRoot: string): Array<{ target: string; at: number }> {
  const file = join(releaseRoot, RELEASE_HISTORY);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").flatMap((line) => {
    try {
      const entry = JSON.parse(line) as { target?: unknown; at?: unknown };
      return typeof entry.target === "string" && typeof entry.at === "number" ? [{ target: entry.target, at: entry.at }] : [];
    } catch { return []; }
  }).sort((a, b) => a.at - b.at);
}

/** The entries whose current interval ends inside the window (an interval ends at the next entry, or now). */
function trimmedHistory(history: ReadonlyArray<{ target: string; at: number }>, now: number): Array<{ target: string; at: number }> {
  return history.filter((_entry, i) => (history[i + 1]?.at ?? now) > now - RELEASE_RECENT_WINDOW_MS);
}

const realOrNull = (path: string | null | undefined): string | null => {
  if (path === null || path === undefined || path === "") return null;
  try { return realpathSync(path); } catch { return null; }
};
const pointer = (releaseRoot: string, name: string): string | null => {
  try { return readFileSync(join(releaseRoot, name), "utf8").trim() || null; } catch { return null; }
};

export interface ReleaseRefs {
  /** The installed service's entry (`service.json` `entry`, `<release>/dist/cli.js`), or null when none is installed. */
  serviceEntry: string | null;
  /** The running panel's `panel.json` `checkout`, or null when no panel runs. */
  panelCheckout: string | null;
  /** The artifact this command just wrote, which is always kept. */
  justWritten?: string;
}

export interface ReleasePrune {
  removed: string[];
  failed: Array<{ path: string; error: string }>;
  /** Kept although older than the newest RELEASES_KEPT, each with why. */
  protectedReleases: Array<{ name: string; why: string }>;
  skipped: null | "busy" | "current-unresolvable";
}

/** The protected set: realpath -> why. Null when `current` names something that does not resolve (prune nothing). */
export function protectedReleases(releaseRoot: string, refs: ReleaseRefs, now: number): Map<string, string> | null {
  const protectedSet = new Map<string, string>();
  const add = (path: string | null, why: string) => { const real = realOrNull(path); if (real !== null && !protectedSet.has(real)) protectedSet.set(real, why); };
  const current = pointer(releaseRoot, "current");
  if (current !== null && realOrNull(current) === null) return null;
  add(current, "current");
  add(pointer(releaseRoot, "previous"), "previous");
  try {
    const record = JSON.parse(readFileSync(join(releaseRoot, "activation.json"), "utf8")) as { phase?: unknown; target?: unknown };
    if (record.phase === "activating" && typeof record.target === "string") add(record.target, "activation in progress");
  } catch { /* no record */ }
  if (refs.serviceEntry !== null) add(dirname(dirname(refs.serviceEntry)), "the installed service runs it");
  add(refs.panelCheckout, "the running panel runs it");
  add(refs.justWritten ?? null, "just written");
  for (const entry of trimmedHistory(readHistory(releaseRoot), now)) add(entry.target, "current within the last 3 days");
  return protectedSet;
}

function packagedAt(dir: string): number {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { packagedAt?: unknown };
    if (typeof manifest.packagedAt === "string" && Number.isFinite(Date.parse(manifest.packagedAt))) return Date.parse(manifest.packagedAt);
    return statSync(join(dir, "manifest.json")).mtimeMs; // the last entry written before the rename (rev3 R3.4)
  } catch { return 0; }
}

/** A release artifact directory of the root, by the one rule prune and the build's sharing pass both use. */
function isReleaseDir(name: string, info: { isDirectory(): boolean }, path: string): boolean {
  return RELEASE_NAME.test(name) && info.isDirectory() && existsSync(join(path, "manifest.json"));
}

/**
 * Release-shared-files spec 2026-12-20 R2: the newest release of the root by the retention order (`packagedAt`), the
 * base a new build shares unchanged files with. A directory a person put in the root is never one. Null when none.
 */
export function newestRelease(releaseRoot: string): string | null {
  let best: { path: string; at: number; name: string } | null = null;
  let names: string[];
  try { names = readdirSync(releaseRoot); } catch { return null; }
  for (const name of names) {
    const path = join(releaseRoot, name);
    let info;
    try { info = lstatSync(path); } catch { continue; }
    if (!isReleaseDir(name, info, path)) continue;
    const at = packagedAt(path);
    if (best === null || at > best.at || (at === best.at && name > best.name)) best = { path, at, name };
  }
  return best?.path ?? null;
}

/** Remove a directory by first renaming it out of the release namespace; ENOENT means a concurrent prune took it. */
function removeDir(releaseRoot: string, name: string, out: ReleasePrune): void {
  const path = join(releaseRoot, name);
  const aside = join(releaseRoot, `.${name}.removing-${process.pid}`);
  try { renameSync(path, aside); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") out.failed.push({ path, error: (error as Error).message });
    return;
  }
  try { rmSync(aside, { recursive: true, force: true }); out.removed.push(path); }
  catch (error) { out.failed.push({ path: aside, error: (error as Error).message }); }
}

/** Prune the release root under its lock. Never throws for a single removal; a busy root is skipped and reported. */
export function pruneReleases(releaseRoot: string, refs: ReleaseRefs, now: number = Date.now()): ReleasePrune {
  const out: ReleasePrune = { removed: [], failed: [], protectedReleases: [], skipped: null };
  if (!existsSync(releaseRoot)) return out;
  let locked: void | "busy";
  // I5 (fail soft): a root whose lock cannot even be created (permissions, a full disk) is reported, never thrown, so the
  // build or switch this prune follows still succeeds.
  try { locked = withReleaseLock(releaseRoot, "skip", () => {
    const protectedSet = protectedReleases(releaseRoot, refs, now);
    if (protectedSet === null) { out.skipped = "current-unresolvable"; return; }
    const releases: Array<{ name: string; real: string; at: number }> = [];
    for (const name of readdirSync(releaseRoot)) {
      const path = join(releaseRoot, name);
      let info;
      try { info = lstatSync(path); } catch { continue; }
      // A removal another prune started (or a crash interrupted): finish it.
      if (REMOVING.test(name) && info.isDirectory()) {
        try { rmSync(path, { recursive: true, force: true }); out.removed.push(path); } catch (error) { out.failed.push({ path, error: (error as Error).message }); }
        continue;
      }
      const staging = STAGING.exec(name);
      if (staging !== null && info.isDirectory()) { if (now - Number(staging[1]) > RESIDUE_AGE_MS) removeDir(releaseRoot, name, out); continue; }
      if (TEMP.test(name) && info.isFile()) {
        if (now - info.mtimeMs > RESIDUE_AGE_MS) { try { rmSync(path); out.removed.push(path); } catch (error) { out.failed.push({ path, error: (error as Error).message }); } }
        continue;
      }
      if (!isReleaseDir(name, info, path)) continue;
      releases.push({ name, real: realOrNull(path) ?? path, at: packagedAt(path) });
    }
    releases.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
    for (const [index, release] of releases.entries()) {
      if (index < RELEASES_KEPT) continue;
      const why = protectedSet.get(release.real);
      if (why !== undefined) { out.protectedReleases.push({ name: release.name, why }); continue; }
      removeDir(releaseRoot, release.name, out);
    }
  }); }
  catch (error) { out.failed.push({ path: join(releaseRoot, RELEASE_LOCK), error: (error as Error).message }); return out; }
  if (locked === "busy") out.skipped = "busy";
  return out;
}

/** One line for a command's text output; empty when nothing happened. */
export function releasePruneLines(prune: ReleasePrune): string[] {
  const lines: string[] = [];
  const releases = prune.removed.filter((path) => RELEASE_NAME.test(path.split("/").pop() ?? ""));
  if (releases.length > 0) lines.push(`removed ${releases.length} older release${releases.length === 1 ? "" : "s"} (keeps the newest ${RELEASES_KEPT}, current, previous, the running and installed ones, and any current in the last 3 days)`);
  if (prune.removed.length > releases.length) lines.push(`removed ${prune.removed.length - releases.length} leftover staging or temporary entr${prune.removed.length - releases.length === 1 ? "y" : "ies"}`);
  for (const failure of prune.failed) lines.push(`could not remove ${failure.path}: ${failure.error}`);
  if (prune.skipped === "busy") lines.push("release pruning skipped: another orca process holds the release root");
  if (prune.skipped === "current-unresolvable") lines.push("release pruning skipped: `current` names a release that does not exist");
  return lines;
}

/** For tests: the history entries as stored. */
export const releaseHistoryForTest = readHistory;
