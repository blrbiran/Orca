import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { chmodSync, closeSync, cpSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { ServiceRejection } from "./rejection.js";
import { checkDist } from "./config.js";
import { syncDirectory } from "../control/paths.js";
import { estimateMigrationBlockers, estimateMigrationRefusal, type EstimateMigrationBlocker } from "../control/estimateMigration.js";
import { copyProductionClosure, copyRuntimeAssets } from "./runtimeAssets.js";
import { appendReleaseHistory, newestRelease, withReleaseLock } from "./releaseRetention.js";

/**
 * P0.2 of the 2026-12-06 refactor plan: an immutable build artifact and its rollback.
 *
 * The rule the whole subtraction phase waits on (master design §12) is "the rollback artifact is the exact build the
 * operator last deployed, not a source checkout". This module produces exactly that: a directory holding the built
 * backend (`dist/`), the built panel bundle (`web/dist/`), the `package.json` and a `manifest.json` with each file's
 * sha256. Nothing here edits the checkout; it copies out of it.
 *
 * Releases live under `<root>/<commit>-<builtAt>/`. `current` and `previous` are sibling symlinks (or, where symlinks
 * are awkward, small pointer files) so a rollback is "point the service at the other directory". A switch is refused
 * unless the target artifact passes its own manifest check, so a damaged release is never installed.
 */

export const ARTIFACT_SCHEMA = "orca-release-artifact-v1";

export interface ArtifactManifest {
  schema: typeof ARTIFACT_SCHEMA;
  commit: string | null;
  builtAt: string;
  version: string | null;
  backendTreeSha256: string | null;
  files: Record<string, string>;
  /** #644: how many production-closure files the artifact carries, and which installed data directories. */
  nodeModules: number;
  assets: string[];
  /** The control-store schema this build migrates to. An older artifact may not open a newer store. */
  storeSchemaVersion: number;
  /** Owned-storage spec rev2 R2.2: when the artifact was packaged (absent on releases packaged before it). */
  packagedAt?: string;
  /** One digest over `files` (sorted `path\0hash` lines): the artifact's identity as a set, not a row of hashes. */
  artifactTreeSha256: string;
}

/** Release-shared-files spec 2026-12-20 R5: what the build shares with the release before it (null: no base). */
export interface SharedFiles { base: string; files: number; bytes: number }
export interface BuildArtifactResult { dir: string; manifest: ArtifactManifest; shared: SharedFiles | null }

const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * The manifest's own digest: every `path\0hash` line, sorted, hashed. The order is the file's sort order already, so
 * two builds of the same sources produce the same value and any added, dropped or changed entry produces a different one.
 */
function treeSha256Of(files: Record<string, string>): string {
  const lines = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, hash]) => `${path}\0${hash}`);
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

function walk(dir: string, base = dir, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(full.slice(base.length + 1));
  }
  return out.sort();
}

/**
 * Copy the checkout's built output into `releaseRoot/<commit>-<builtAt>/`. Refuses when the backend has not been built
 * (no `dist/build-info.json`), because an artifact without an identity cannot be rolled forward or back by name.
 */
export function buildReleaseArtifact(checkout: string, releaseRoot: string): BuildArtifactResult {
  const buildInfoFile = join(checkout, "dist", "build-info.json");
  if (!existsSync(buildInfoFile)) throw new ServiceRejection("release-not-built", `${buildInfoFile} does not exist; run npm run build first`);
  // #644: package only a build the service itself would start. checkDist refuses a dist older than the sources; a
  // byte-self-consistent artifact built from stale output would carry the wrong code under a fresh identity.
  checkDist(checkout);
  const buildInfo = JSON.parse(readFileSync(buildInfoFile, "utf8")) as { commit?: string | null; builtAt: string; version?: string | null; treeSha256?: string | null };
  const key = `${(buildInfo.commit ?? "no-commit").slice(0, 12)}-${buildInfo.builtAt.replace(/[:.]/g, "-")}`;
  mkdirSync(releaseRoot, { recursive: true, mode: 0o700 });
  const dir = join(releaseRoot, key);
  if (existsSync(dir)) throw new ServiceRejection("release-exists", `${dir} already exists; releases are immutable`);
  const staging = `${dir}.staging-${Date.now()}`;
  mkdirSync(staging, { mode: 0o700 });
  for (const rel of ["dist", "web/dist"]) {
    const source = join(checkout, rel);
    if (!existsSync(source)) throw new ServiceRejection("release-build-missing", `${source} does not exist; run npm run build first`);
    cpSync(source, join(staging, rel), { recursive: true });
  }
  cpSync(join(checkout, "package.json"), join(staging, "package.json"));
  // #644: the artifact must boot without the checkout. Its production dependency closure and installed data travel
  // with it, under the same manifest; a missing one refuses rather than shipping a silently reduced install.
  const nodeModules = copyProductionClosure(checkout, staging);
  const assets = copyRuntimeAssets(checkout, staging);
  // The pinned ccloop build identity. Orca dispatches every run through this exact build, so an artifact that carries the
  // package but not the identity it was built at names a tool it cannot identify: refuse rather than ship the ambiguity.
  // (A checkout with no ccloop package at all -- a unit fixture -- is not this artifact's business.)
  const pin = join(checkout, "node_modules", "ccloop", "dist", "build-info.json");
  if (existsSync(join(checkout, "node_modules", "ccloop"))) {
    if (!existsSync(pin)) throw new ServiceRejection("release-pin-missing", `${pin} does not exist; the artifact would ship ccloop without the build it was pinned to`);
    cpSync(pin, join(staging, "ccloop-build-info.json"));
  }
  // Release-shared-files spec 2026-12-20 R0: packaged files are read-only before they are hashed. A release is never
  // written after packaging, and once files are shared an in-place write would change every release holding them.
  const packaged = walk(staging);
  for (const rel of packaged) {
    const file = join(staging, rel);
    chmodSync(file, statSync(file).mode & 0o7777 & ~0o222);
  }
  const files: Record<string, string> = {};
  for (const rel of packaged) files[rel] = sha256(join(staging, rel));
  // R1: unchanged files become links to the newest release's own bytes; the manifest above stays what was copied.
  const shared = shareUnchangedFiles(staging, files, newestRelease(releaseRoot));
  const manifest: ArtifactManifest = {
    schema: ARTIFACT_SCHEMA, commit: buildInfo.commit ?? null, builtAt: buildInfo.builtAt, version: buildInfo.version ?? null,
    backendTreeSha256: buildInfo.treeSha256 ?? null, files, nodeModules, assets,
    // One digest over the file set itself (paths and hashes, sorted), so an artifact's identity is a single value a
    // deployment record can carry. Per-file hashes prove nothing about which *set* was built: a manifest with one entry
    // dropped and nothing else changed still verifies file by file.
    artifactTreeSha256: treeSha256Of(files),
    // Read from the build that was packaged, not from this process: the artifact answers for itself.
    storeSchemaVersion: packagedSchemaVersion(checkout),
    // Owned-storage spec rev2 R2.2: when the artifact was packaged, which orders releases for retention (builtAt is when
    // its dist was built, which can be much older).
    packagedAt: new Date().toISOString(),
  };
  writeFileSync(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o444 });
  // Rev3 R3.3: every writer of the release root holds its lock.
  withReleaseLock(releaseRoot, "wait", () => renameSync(staging, dir));
  return { dir, manifest, shared };
}

/** The file operations the sharing pass uses; tests inject failures (spec I9, I11). */
export interface ShareOps { link: (existing: string, path: string) => void; lstat: (path: string) => Stats }
const fileOps: ShareOps = { link: linkSync, lstat: (path) => lstatSync(path) };

/**
 * Release-shared-files spec 2026-12-20 R1/R4: replace each staged file with a hard link to the same path in `base` when
 * the base file is a regular file of this uid with the same size and permission bits and the inode actually linked
 * hashes to the staged file's manifest hash. Any failure keeps the copy; EXDEV (another filesystem) ends the pass.
 */
export function shareUnchangedFiles(staging: string, files: Record<string, string>, base: string | null, ops: ShareOps = fileOps): SharedFiles | null {
  if (base === null) return null;
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const shared: SharedFiles = { base: basename(base), files: 0, bytes: 0 };
  // A cheap filter only: a path whose recorded hash differs is not worth a link and a read. The held inode decides.
  let recorded: Record<string, string> = {};
  try { recorded = (JSON.parse(readFileSync(join(base, "manifest.json"), "utf8")) as { files?: Record<string, string> }).files ?? {}; } catch { /* filter off */ }
  const usable = (st: Stats, ours: Stats): boolean => st.isFile() && st.size === ours.size && (st.mode & 0o7777) === (ours.mode & 0o7777) && (uid === null || st.uid === uid);
  for (const [rel, hash] of Object.entries(files)) {
    if (Object.hasOwn(recorded, rel) && recorded[rel] !== hash) continue;
    const staged = join(staging, rel);
    const candidate = join(base, rel);
    let ours: Stats;
    try { ours = lstatSync(staged); if (!usable(ops.lstat(candidate), ours)) continue; } catch { continue; }
    const temp = `${staged}.share-tmp`;
    try { ops.link(candidate, temp); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EXDEV") break;
      continue;
    }
    try {
      // The held inode is checked and hashed, so a base path replaced after the first lstat can slip in neither
      // unhashed bytes nor a writable or foreign-owned file.
      if (!usable(ops.lstat(temp), ours) || sha256(temp) !== hash) { rmSync(temp, { force: true }); continue; }
      renameSync(temp, staged);
      shared.files += 1;
      shared.bytes += ours.size;
    } catch { rmSync(temp, { force: true }); }
  }
  return shared;
}

/**
 * The schema version the packaged backend migrates to. `tsconfig.build.json` compiles `src/` straight to `dist/`
 * (rootDir src, outDir dist), so the constant lives at `dist/control/migrations.js`; an artifact that answers 0 here is
 * refused on a migrated store, so the path is read from the build layout rather than guessed.
 */
function packagedSchemaVersion(checkout: string): number {
  for (const rel of [["dist", "control", "migrations.js"], ["dist", "src", "control", "migrations.js"]]) {
    const file = join(checkout, ...rel);
    if (!existsSync(file)) continue;
    const match = readFileSync(file, "utf8").match(/schemaVersion\s*=\s*["'](\d+)["']/);
    if (match !== null) return Number(match[1]);
  }
  return 0;
}

/**
 * Re-hash every file the manifest names, and require the artifact to hold nothing else: a file added after packaging is
 * bytes no hash covers, and a symlink would resolve to content the manifest never saw. A release with a missing,
 * changed or unlisted file (or any symlink) is refused, never installed.
 */
export function verifyReleaseArtifact(dir: string): ArtifactManifest {
  const file = join(dir, "manifest.json");
  if (!existsSync(file)) throw new ServiceRejection("release-manifest-missing", `${file} does not exist, so ${dir} is not a release artifact; orca release list names the releases, and --artifact takes one of those names, newest|current|previous, or a directory path`);
  const manifest = JSON.parse(readFileSync(file, "utf8")) as ArtifactManifest;
  if (manifest.schema !== ARTIFACT_SCHEMA) throw new ServiceRejection("release-manifest-invalid", `${file}: unknown schema`);
  for (const [rel, hash] of Object.entries(manifest.files)) {
    const target = join(dir, rel);
    if (!existsSync(target)) throw new ServiceRejection("release-file-missing", `${target} is listed in the manifest but absent`);
    if (sha256(target) !== hash) throw new ServiceRejection("release-file-changed", `${target} does not match the manifest`);
  }
  // Coverage, not only integrity: walk what is actually on disk and require every path to be a regular file the manifest
  // names. `manifest.json` is the one file that describes itself.
  for (const rel of walkIncludingLinks(dir)) {
    if (rel === "manifest.json") continue;
    if (!Object.hasOwn(manifest.files, rel)) throw new ServiceRejection("release-file-unlisted", `${join(dir, rel)} is present but no manifest hash covers it`);
  }
  // The set digest, recomputed from the bytes just verified. A manifest whose own identity disagrees with its contents
  // is not an artifact anyone can roll back to by name; an artifact copied intact reproduces the same value.
  if (manifest.artifactTreeSha256 !== undefined && manifest.artifactTreeSha256 !== treeSha256Of(manifest.files)) {
    throw new ServiceRejection("release-tree-mismatch", `${file}: the file set does not hash to the identity the manifest records`);
  }
  return manifest;
}

/** Every path under `dir`, symlinks included (walk() reports regular files only, which is what packaging copies). */
function walkIncludingLinks(dir: string, base = dir, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkIncludingLinks(full, base, out);
    // `relative` rather than a slice: an artifact named `.../` (a path copied out of `ls -d`) has one more
    // separator than the joined children, and a slice would shift every name by one character.
    else out.push(relative(base, full).split(sep).join("/"));
  }
  return out;
}

/**
 * Point `<releaseRoot>/current` at a verified artifact, keeping the displaced one as `previous`. Returns the artifact
 * now current and the one it replaced (null if there was none). Refuses an artifact that fails verification.
 */
/**
 * Release-snapshot spec 2026-12-19 rev2 (#725): what a switch reports besides the pointers. `storeSnapshot` is the one the
 * caller's `snapshot` step took (recorded in the activation); `rollbackRestore` is set only for a one-step rollback (the
 * target is the artifact `previous` names) and names the snapshot the displaced activation recorded -- the store as it
 * was just before the release being rolled back went live -- when that file still exists.
 */
export interface SwitchResult {
  current: string;
  previous: string | null;
  storeSnapshot: string | null;
  rollbackRestore: { snapshot: string; at: string } | null;
}

export function switchCurrentRelease(releaseRoot: string, targetDir: string, options: { liveStoreStateDir?: string; snapshot?: () => string | null } = {}): SwitchResult {
  // Normalize so `current` and the directory listing name the same string (a trailing slash in argv must not make
  // `list` disagree with `current`).
  targetDir = resolve(targetDir);
  const manifest = verifyReleaseArtifact(targetDir);
  if (manifest.schema !== ARTIFACT_SCHEMA) throw new ServiceRejection("release-manifest-invalid", "unreachable");
  // A rollback switches a binary, not a database. An artifact whose schema predates the live store's cannot open it;
  // refuse by name now instead of starting it into an opaque boot failure.
  if (options.liveStoreStateDir !== undefined) {
    const live = liveStoreSchema(options.liveStoreStateDir);
    if (live !== null && manifest.storeSchemaVersion < live) {
      throw new ServiceRejection("release-store-schema-incompatible", `${targetDir} migrates to schema ${manifest.storeSchemaVersion}; the live store is at ${live} and cannot be opened by it`);
    }
    // Review S1: a target that would migrate the live store is refused here when that migration would be (estimateMigration.ts
    // estimateMigrationBlockers, the rule the store's own open applies) -- before the snapshot, the pointers and the
    // restart, so the person finishes the work on the release that can, instead of a panel that refuses to boot.
    if (live !== null && manifest.storeSchemaVersion > live) {
      const blockers = liveStoreMigrationBlockers(options.liveStoreStateDir);
      if (blockers.length > 0) throw new ServiceRejection("control-migration-refused", `nothing was switched: ${estimateMigrationRefusal(blockers).detail}`);
    }
  }
  // Rev2 R1/R2: the store snapshot, after the checks and outside the lock (a large VACUUM INTO outlasts the lock's
  // wait); none when the target is already current (nothing is displaced).
  // Re-review B1: a switch to the artifact already current changes nothing -- no snapshot, no record, no history line.
  if (currentRelease(releaseRoot) === targetDir) {
    const previousLink = join(releaseRoot, "previous");
    return { current: targetDir, previous: pointerOrNull(previousLink), storeSnapshot: null, rollbackRestore: null };
  }
  const storeSnapshot = options.snapshot?.() ?? null;
  mkdirSync(releaseRoot, { recursive: true, mode: 0o700 });
  return withReleaseLock(releaseRoot, "wait", () => switchLocked(releaseRoot, targetDir, storeSnapshot)) as SwitchResult;
}

function switchLocked(releaseRoot: string, targetDir: string, storeSnapshot: string | null): SwitchResult {
  // An interrupted older switch (two pointer files) is healed before this one starts writing.
  if (existsSync(join(releaseRoot, "activation.json"))) healActivation(releaseRoot);
  const currentLink = join(releaseRoot, "current");
  const prior = existsSync(currentLink) ? readTarget(currentLink) : null;
  const previousLink = join(releaseRoot, "previous");
  const displaced = readActivation(releaseRoot);
  // Re-review S1: a one-step rollback -- back to the artifact the displaced one replaced, and an older build than it.
  const rollback = prior !== null && prior !== targetDir && pointerOrNull(previousLink) === targetDir
    && displaced !== null && displaced.target === prior && displaced.previous === targetDir && builtBefore(targetDir, prior);
  const recorded = rollback ? displaced!.storeSnapshot ?? null : null;
  const rollbackRestore = recorded !== null && existsSync(recorded) ? { snapshot: recorded, at: displaced!.at } : null;
  // One record, one atomic rename: the target, the artifact it displaces and the phase all become visible together, so
  // a restart after any interruption can name exactly which build was selected and which one it replaced.
  writeActivation(releaseRoot, { schema: ACTIVATION_SCHEMA, phase: "activating", target: targetDir, previous: prior === targetDir ? null : prior, at: new Date().toISOString(), storeSnapshot });
  // The pointer files are views of the record for people and older readers; a crash between them is healed above.
  if (prior !== null && prior !== targetDir) pointAt(releaseRoot, "previous", prior);
  else if (prior === targetDir) { /* same artifact: nothing was displaced */ }
  pointAt(releaseRoot, "current", targetDir);
  writeActivation(releaseRoot, { schema: ACTIVATION_SCHEMA, phase: "active", target: targetDir, previous: prior === targetDir ? null : prior, at: new Date().toISOString(), storeSnapshot });
  // Rev3 R3.1: the switch history lives in its own append-only file that an older binary never rewrites.
  appendReleaseHistory(releaseRoot, targetDir, Date.now());
  return { current: targetDir, previous: prior === targetDir ? null : prior, storeSnapshot, rollbackRestore };
}

/** Whether artifact `a` was built before artifact `b`, by their manifests' `builtAt` (false when either is unreadable). */
function builtBefore(a: string, b: string): boolean {
  try {
    const at = (dir: string) => Date.parse(String((JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { builtAt?: unknown }).builtAt));
    const [ta, tb] = [at(a), at(b)];
    return Number.isFinite(ta) && Number.isFinite(tb) && ta < tb;
  } catch { return false; }
}

/** The live control store's schema version, read without opening it through SQLite (a read-only WAL open writes -shm). */
function liveStoreSchema(stateDir: string): number | null {
  const db = join(stateDir, "control.sqlite");
  if (!existsSync(db)) return null;
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  try {
    const connection = new DatabaseSync(db, { readOnly: true });
    try { return Number(connection.prepare("SELECT value FROM meta WHERE key='schemaVersion'").get()?.value ?? 0) || null; }
    finally { connection.close(); }
  } catch { return null; }
}

/** What keeps the live store from migrating (the store's own rule), read-only; none when it cannot be opened. */
function liveStoreMigrationBlockers(stateDir: string): EstimateMigrationBlocker[] {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  let connection: InstanceType<typeof DatabaseSync>;
  try { connection = new DatabaseSync(join(stateDir, "control.sqlite"), { readOnly: true }); } catch { return []; }
  try { return estimateMigrationBlockers(connection); }
  finally { connection.close(); }
}

export const ACTIVATION_SCHEMA = "orca-release-activation-v1";
export interface ActivationRecord {
  schema: typeof ACTIVATION_SCHEMA;
  /** `activating`: the record was written but the pointer files may not agree with it yet. `active`: both agree. */
  phase: "activating" | "active";
  target: string;
  previous: string | null;
  at: string;
  /** Rev2 R3 (#725): the store snapshot this switch took before it (absent in records an older binary wrote). */
  storeSnapshot?: string | null;
}

const activationPath = (releaseRoot: string): string => join(releaseRoot, "activation.json");

/** The deployment record, or null when this release root has none (an install that never switched). */
export function readActivation(releaseRoot: string): ActivationRecord | null {
  const file = activationPath(releaseRoot);
  if (!existsSync(file)) return null;
  try {
    const record = JSON.parse(readFileSync(file, "utf8")) as ActivationRecord;
    return record.schema === ACTIVATION_SCHEMA && (record.phase === "activating" || record.phase === "active") ? record : null;
  } catch { return null; }
}

function writeActivation(releaseRoot: string, record: ActivationRecord): void {
  // tmp + fsync + rename: a reader sees the previous record or this one, never a torn write. The directory is synced
  // after the rename so the name survives the same crash the record is meant to describe.
  const file = activationPath(releaseRoot);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try { writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
  syncDirectory(releaseRoot);
}

/**
 * Bring the pointer files into agreement with an `activating` record (a crash after the record was written but before
 * the pointers were: `current` may still name the old artifact, or the switch died between `previous` and `current`).
 * Returns the record that is now in force. Never guesses: a record naming an artifact that no longer verifies is left
 * alone and the caller refuses (`entryOfCurrentRelease` verifies whatever `current` names).
 */
export function recoverInterruptedActivation(releaseRoot: string): ActivationRecord | null {
  // Rev3 R3.3: reached through panel install/restart, so it holds the release root's lock like every other writer.
  if (readActivation(releaseRoot)?.phase !== "activating") return readActivation(releaseRoot);
  return withReleaseLock(releaseRoot, "wait", () => healActivation(releaseRoot)) as ActivationRecord | null;
}

function healActivation(releaseRoot: string): ActivationRecord | null {
  const record = readActivation(releaseRoot);
  if (record === null || record.phase !== "activating") return record;
  if (existsSync(record.target)) {
    pointAt(releaseRoot, "current", record.target);
    if (record.previous !== null && existsSync(record.previous) && existsSync(join(releaseRoot, "previous")) === false) pointAt(releaseRoot, "previous", record.previous);
  }
  const healed: ActivationRecord = { ...record, phase: "active" };
  writeActivation(releaseRoot, healed);
  return healed;
}

/** The artifact `<releaseRoot>/current` currently points at, or null. */
export function currentRelease(releaseRoot: string): string | null {
  const currentLink = join(releaseRoot, "current");
  return existsSync(currentLink) ? readTarget(currentLink) : null;
}

const readTarget = (link: string): string => readFileSync(link, "utf8").trim();
/** A pointer's target, or null when it is absent or unreadable (the rollback test reads it; a switch never fails on it). */
const pointerOrNull = (link: string): string | null => { try { return readTarget(link); } catch { return null; } };
const pointAt = (releaseRoot: string, name: string, target: string): void => {
  const file = join(releaseRoot, name);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try { writeFileSync(fd, `${target}\n`); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
};
// A plain pointer file rather than a symlink: a release root copied between machines or backed up by a tool that does
// not preserve symlinks keeps working, and "which build is current" stays one file a person can read.


/**
 * Tester #769: the one reading of `--artifact`, for every release command. `newest` is the retention rule's own order
 * (one-build spec 2026-12-20 D3), `current` and `previous` are the pointers, a bare name is a release under the root as
 * `release list` prints it, and anything written as a path (`./name`, `/dir/name`) is that directory. Null when a word
 * names nothing yet; a name or path that is no artifact is the verification's to refuse.
 */
export function resolveReleaseRef(releaseRoot: string, ref: string): string | null {
  if (ref === "newest") return newestRelease(releaseRoot);
  if (ref === "current" || ref === "previous") { const link = join(releaseRoot, ref); return existsSync(link) ? readTarget(link) : null; }
  return ref !== "" && basename(ref) === ref && !ref.startsWith(".") ? join(releaseRoot, ref) : resolve(ref);
}

/** Every release artifact under the root, newest first by the `builtAt` in its directory name. */
export function listReleases(releaseRoot: string): Array<{ dir: string; name: string; current: boolean }> {
  if (!existsSync(releaseRoot)) return [];
  const current = currentRelease(releaseRoot);
  const names = readdirSync(releaseRoot).filter((name) => name !== "current" && name !== "previous" && !name.startsWith(".") && statSync(join(releaseRoot, name)).isDirectory() && existsSync(join(releaseRoot, name, "manifest.json")));
  // Newest packaged first (owned-storage spec R2.2): a name sorts by its commit prefix, not by time.
  const at = (name: string): number => { try { const m = JSON.parse(readFileSync(join(releaseRoot, name, "manifest.json"), "utf8")) as { packagedAt?: string }; return m.packagedAt !== undefined ? Date.parse(m.packagedAt) : statSync(join(releaseRoot, name, "manifest.json")).mtimeMs; } catch { return 0; } };
  return names.map((name) => ({ name, at: at(name) })).sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1))
    .map(({ name }) => ({ dir: join(releaseRoot, name), name: basename(join(releaseRoot, name)), current: join(releaseRoot, name) === current }));
}

/**
 * The `entry` a service should run to launch the artifact `releaseRoot/current` points at. A release directory holds
 * `dist/cli.js` and `dist/build-info.json` at the same layout the checkout does, so the entry is `<artifact>/dist/cli.js`.
 * Null when no artifact is current. Used by `orca panel install|restart` to aim the service at the deployed release
 * instead of the checkout's mutable dist -- the "exact build last deployed" the rollback restores.
 */
export function entryOfCurrentRelease(releaseRoot: string): string | null {
  // Heal an interrupted switch first (its record names the target that was being selected); then read the pointer.
  if (readActivation(releaseRoot)?.phase === "activating") recoverInterruptedActivation(releaseRoot);
  const current = currentRelease(releaseRoot);
  if (current === null) return null;
  // Selection is not verification: bytes may have changed since `release use` wrote the pointer. A broken selected
  // release is a refusal, never a request to fall back to the checkout or to the previously installed entry.
  const manifest = verifyReleaseArtifact(current);
  const entry = "dist/cli.js";
  if (!Object.hasOwn(manifest.files, entry)) throw new ServiceRejection("release-manifest-invalid", `${current}: ${entry} is not in the manifest`);
  return join(current, entry);
}
