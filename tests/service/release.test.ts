import { afterAll, describe, expect, it } from "vitest";
import { snapshotsOf } from "../helpers/storeCopies.js";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { runStoreBackup, runStoreRemove } from "../../src/commands/local/store.js";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { buildReleaseArtifact, currentRelease, entryOfCurrentRelease, listReleases, readActivation, shareUnchangedFiles, switchCurrentRelease, verifyReleaseArtifact } from "../../src/service/release.js";
import { newestRelease } from "../../src/service/releaseRetention.js";
import { openControlStore } from "../../src/control/store.js";
import { schemaVersion } from "../../src/control/migrations.js";
import { ServiceRejection } from "../../src/service/rejection.js";
import { printed } from "../helpers/printed.js";

/**
 * P0.2: an artifact is a self-describing, verifiable copy of a build, and a rollback is pointing at a different one.
 * The criteria make the cheap mistakes fail: an artifact that was never built, a file edited after packaging, a switch
 * to a damaged artifact, and a rollback that forgets where it came from.
 */
const roots: string[] = [];
const panels: Array<{ close(cb: () => void): void }> = [];
/**
 * Damage a packaged file the way a replaced file is damaged: packaged files are read-only and may be hard links shared
 * with another release (spec 2026-12-20 R0/R1), so the old inode is unlinked and a new file written in its place.
 */
function rewrite(file: string, text: string): void {
  rmSync(file, { force: true });
  writeFileSync(file, text);
}
function runtimeFixture(checkout: string): void {
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(checkout, rel)), { recursive: true });
    writeFileSync(join(checkout, rel), text);
  };
  writeFileSync(join(checkout, "package-lock.json"), JSON.stringify({
    name: "orca", version: "0.1.0", lockfileVersion: 3,
    packages: { "": { name: "orca", version: "0.1.0", dependencies: { zod: "^3.0.0" } }, "node_modules/zod": { version: "3.0.0" } },
  }));
  write("node_modules/zod/package.json", JSON.stringify({ name: "zod", version: "3.0.0", main: "index.js" }));
  write("node_modules/zod/index.js", "export const z = 1;\n");
  write("flows/builtin/x/template.yaml", "version: 1\n");
  write("skills/orca-control/SKILL.md", "# orca-control\n");
}

function fixture(): { checkout: string; releases: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-release-")));
  roots.push(root);
  const checkout = join(root, "checkout");
  mkdirSync(join(checkout, "src"), { recursive: true });
  mkdirSync(join(checkout, "dist"), { recursive: true });
  mkdirSync(join(checkout, "web", "dist"), { recursive: true });
  writeFileSync(join(checkout, "dist", "cli.js"), "console.log('v1');\n");
  writeFileSync(join(checkout, "dist", "build-info.json"), JSON.stringify({ schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256: "sha256:t", files: 1, builtAt: "2026-12-06T00:00:00.000Z", node: "v22.23.4" }));
  writeFileSync(join(checkout, "web", "dist", "index.html"), "<html></html>\n");
  writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "orca", version: "0.1.0" }));
  // The packaged backend's own migration constant, as the real dist carries it.
  // The real build layout: tsconfig.build.json compiles src/ to dist/ directly (rootDir src, outDir dist), so the
  // migration constant lives at dist/control/migrations.js -- not dist/src/control.
  mkdirSync(join(checkout, "dist", "control"), { recursive: true });
  writeFileSync(join(checkout, "dist", "control", "migrations.js"), `export const schemaVersion = "${schemaVersion}";\n`);
  runtimeFixture(checkout);
  return { checkout, releases: join(root, "releases") };
}
/** A second, distinct artifact from the same checkout: the release key is commit + build time, so the clock moves. */
function buildSecondArtifact(checkout: string, releases: string): ReturnType<typeof buildReleaseArtifact> {
  const info = join(checkout, "dist", "build-info.json");
  const original = readFileSync(info, "utf8");
  try {
    writeFileSync(info, JSON.stringify({ ...JSON.parse(original), builtAt: "2026-12-06T01:00:00.000Z" }));
    return buildReleaseArtifact(checkout, releases);
  } finally { writeFileSync(info, original); }
}
afterAll(async () => {
  for (const server of panels) await new Promise<void>((done) => server.close(() => done()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("release artifacts", () => {
  it("refuses to package an unbuilt checkout", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-release-empty-")));
    roots.push(root);
    expect(() => buildReleaseArtifact(root, join(root, "releases"))).toThrow(expect.objectContaining({ code: "release-not-built" }));
  });

  it("refuses to package a build whose sources are newer than the dist", () => {
    const { checkout, releases } = fixture();
    mkdirSync(join(checkout, "src"), { recursive: true });
    writeFileSync(join(checkout, "src", "a.ts"), "export const changed = 1;\n");
    const future = new Date(Date.now() + 60_000);
    utimesSync(join(checkout, "src", "a.ts"), future, future);
    expect(() => buildReleaseArtifact(checkout, releases)).toThrow(expect.objectContaining({ code: "service-dist-stale" }));
  });

  it("copies the build with a manifest of every file's hash, and verifies clean", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(artifact.manifest.commit).toBe("a".repeat(40));
    expect(artifact.manifest.files["dist/cli.js"]).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyReleaseArtifact(artifact.dir).files).toEqual(artifact.manifest.files);
  });

  it("the artifact carries its runtime closure and installed data, all under the manifest", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(readFileSync(join(artifact.dir, "node_modules/zod/index.js"), "utf8")).toBe("export const z = 1;\n");
    expect(readFileSync(join(artifact.dir, "flows/builtin/x/template.yaml"), "utf8")).toBe("version: 1\n");
    expect(readFileSync(join(artifact.dir, "skills/orca-control/SKILL.md"), "utf8")).toBe("# orca-control\n");
    expect(artifact.manifest.assets).toEqual(["flows/builtin", "skills/orca-control"]);
    expect(artifact.manifest.nodeModules).toBeGreaterThan(0);
    for (const rel of ["node_modules/zod/index.js", "flows/builtin/x/template.yaml", "skills/orca-control/SKILL.md"]) {
      expect(artifact.manifest.files[rel]).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(verifyReleaseArtifact(artifact.dir).files).toEqual(artifact.manifest.files);
    const { createRequire } = require("node:module");
    const resolved = createRequire(join(artifact.dir, "dist", "cli.js")).resolve("zod/package.json");
    expect(resolved.startsWith(artifact.dir)).toBe(true);
  });

  it("an artifact's identity is one digest over its whole file set, and a changed set is refused", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(artifact.manifest.artifactTreeSha256).toMatch(/^[0-9a-f]{64}$/);
    // Intact copy: verification accepts it and reproduces the identity.
    const copied = join(releases, "copied");
    cpSync(artifact.dir, copied, { recursive: true });
    expect(verifyReleaseArtifact(copied).artifactTreeSha256).toBe(artifact.manifest.artifactTreeSha256);
    // Editing only the identity — every listed file still matches its hash — is caught by the set digest alone.
    const manifestFile = join(copied, "manifest.json");
    const reidentified = JSON.parse(readFileSync(manifestFile, "utf8"));
    reidentified.artifactTreeSha256 = "0".repeat(64);
    rewrite(manifestFile, JSON.stringify(reidentified));
    expect(() => verifyReleaseArtifact(copied)).toThrow(expect.objectContaining({ code: "release-tree-mismatch" }));
    // A swapped file whose manifest entry was edited to match also passes every per-file check; only the set digest
    // notices that this is no longer the build that was named.
    const swapped = join(releases, "swapped");
    cpSync(artifact.dir, swapped, { recursive: true });
    const replaced = JSON.parse(readFileSync(join(swapped, "manifest.json"), "utf8"));
    rewrite(join(swapped, "dist", "cli.js"), "console.log('tampered');\n");
    replaced.files["dist/cli.js"] = createHash("sha256").update(readFileSync(join(swapped, "dist", "cli.js"))).digest("hex");
    rewrite(join(swapped, "manifest.json"), JSON.stringify(replaced));
    expect(() => verifyReleaseArtifact(swapped)).toThrow(expect.objectContaining({ code: "release-tree-mismatch" }));
  });

  it("does not copy unlisted nested packages and preserves a locked nested production package", () => {
    const { checkout, releases } = fixture();
    const prefix = "node_modules/zod/node_modules";
    for (const name of ["nested", "unlisted"]) {
      mkdirSync(join(checkout, prefix, name), { recursive: true });
      writeFileSync(join(checkout, prefix, name, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    }
    const lockPath = join(checkout, "package-lock.json");
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    lock.packages[`${prefix}/nested`] = { version: "1.0.0" };
    writeFileSync(lockPath, JSON.stringify(lock));
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(artifact.manifest.files).toHaveProperty([`${prefix}/nested/package.json`]);
    expect(artifact.manifest.files).not.toHaveProperty([`${prefix}/unlisted/package.json`]);
  });

  it("refuses to package a checkout without its runtime closure or installed data", () => {
    const { checkout, releases } = fixture();
    rmSync(join(checkout, "flows"), { recursive: true });
    expect(() => buildReleaseArtifact(checkout, releases)).toThrow(expect.objectContaining({ code: "release-closure-missing" }));
    const second = fixture();
    rmSync(join(second.checkout, "node_modules"), { recursive: true });
    expect(() => buildReleaseArtifact(second.checkout, second.releases)).toThrow(expect.objectContaining({ code: "release-closure-missing" }));
  });

  it("verifies an artifact named with a trailing slash", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    // A person copies a path out of `ls -d` and gets a trailing slash; the coverage walk must name the same files.
    expect(() => verifyReleaseArtifact(`${artifact.dir}/`)).not.toThrow();
  });

  it("refuses an artifact with a file the manifest does not list", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    // A file added after packaging is not covered by any hash; installing it would run bytes nobody verified.
    writeFileSync(join(artifact.dir, "dist", "injected.js"), "console.log('injected');\n");
    expect(() => verifyReleaseArtifact(artifact.dir)).toThrow(expect.objectContaining({ code: "release-file-unlisted" }));
  });

  it("refuses a symlink that ships bytes the manifest did not hash", () => {
    const { checkout, releases } = fixture();
    // A package installed through a link (a worktree's node_modules) must be copied by content; a link inside the
    // artifact would resolve to whatever the target holds at run time, which the manifest never saw.
    rmSync(join(checkout, "node_modules", "zod"), { recursive: true });
    const real = join(checkout, "..", "linked-zod");
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, "package.json"), JSON.stringify({ name: "zod", version: "3.0.0" }));
    writeFileSync(join(real, "index.js"), "export const z = 1;\n");
    symlinkSync(real, join(checkout, "node_modules", "zod"), "dir");
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(lstatSync(join(artifact.dir, "node_modules", "zod")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(artifact.dir, "node_modules", "zod", "index.js"), "utf8")).toBe("export const z = 1;\n");
    // A link planted inside a built artifact is refused rather than hashed through.
    symlinkSync(join(artifact.dir, "dist", "cli.js"), join(artifact.dir, "dist", "alias.js"));
    expect(() => verifyReleaseArtifact(artifact.dir)).toThrow(expect.objectContaining({ code: "release-file-unlisted" }));
  });

  it("refuses a switch to an artifact that cannot open the current store's schema", async () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(artifact.manifest.storeSchemaVersion).toBe(Number(schemaVersion));
    // A rollback switches a binary, not a database. An older binary that cannot read the current schema must be refused
    // at the switch, by name -- not started and left to fail at boot with an opaque exit.
    const older = buildSecondArtifact(checkout, releases);
    const manifest = JSON.parse(readFileSync(join(older.dir, "manifest.json"), "utf8"));
    manifest.storeSchemaVersion = Number(schemaVersion) - 1;
    rewrite(join(older.dir, "manifest.json"), JSON.stringify(manifest));
    const stateDir = join(checkout, "..", "state");
    const store = await openControlStore({ stateDir });
    try {
      expect(() => switchCurrentRelease(releases, older.dir, { liveStoreStateDir: stateDir }))
        .toThrow(expect.objectContaining({ code: "release-store-schema-incompatible" }));
      // The compatible artifact still switches, and the refused one left the pointers untouched.
      switchCurrentRelease(releases, artifact.dir, { liveStoreStateDir: stateDir });
      expect(currentRelease(releases)).toBe(artifact.dir);
    } finally { store.close(); }
  });

  it("packages the exact pinned ccloop build identity, and refuses when it is absent", () => {
    const { checkout, releases } = fixture();
    // The pinned package's own build identity travels with the artifact, so the shipped ccloop is named, not implied by
    // a semver range in the lockfile.
    mkdirSync(join(checkout, "node_modules", "ccloop", "dist"), { recursive: true });
    const identity = { commit: "8".repeat(40), builtAt: "2026-12-05T01:40:44.581Z" };
    writeFileSync(join(checkout, "node_modules", "ccloop", "dist", "build-info.json"), JSON.stringify(identity));
    const artifact = buildReleaseArtifact(checkout, releases);
    expect(JSON.parse(readFileSync(join(artifact.dir, "ccloop-build-info.json"), "utf8"))).toEqual(identity);
    expect(artifact.manifest.files["ccloop-build-info.json"]).toMatch(/^[0-9a-f]{64}$/);
    // A checkout whose linkfile names ccloop but whose installed package lost its build identity is not shippable: the
    // artifact would name a tool it cannot identify, and a later repin could not be told apart.
    const second = fixture();
    mkdirSync(join(second.checkout, "node_modules", "ccloop"), { recursive: true });
    writeFileSync(join(second.checkout, "node_modules", "ccloop", "package.json"), JSON.stringify({ name: "ccloop", version: "0.1.0" }));
    expect(() => buildReleaseArtifact(second.checkout, second.releases)).toThrow(expect.objectContaining({ code: "release-pin-missing" }));
  });

  it("records the activation atomically and heals a switch interrupted before its pointers agreed", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    const b = buildSecondArtifact(checkout, releases);
    switchCurrentRelease(releases, a.dir);
    expect(readActivation(releases)).toMatchObject({ phase: "active", target: a.dir, previous: null });
    // Simulate a crash inside the next switch: the record was written, `previous` was written, `current` was not.
    writeFileSync(join(releases, "activation.json"), JSON.stringify({ schema: "orca-release-activation-v1", phase: "activating", target: b.dir, previous: a.dir, at: "t" }));
    expect(currentRelease(releases)).toBe(a.dir);
    // Selecting the entry (a restart) heals the pointers to the record that was being committed, never to a guess.
    expect(entryOfCurrentRelease(releases)).toBe(join(b.dir, "dist", "cli.js"));
    expect(currentRelease(releases)).toBe(b.dir);
    expect(readActivation(releases)).toMatchObject({ phase: "active", target: b.dir });
  });

  it("the record exists before the pointers are touched, so a crash mid-switch is describable", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    const b = buildSecondArtifact(checkout, releases);
    switchCurrentRelease(releases, a.dir);
    // Make the next switch die at its first pointer write: a directory where `previous` must be renamed into place.
    mkdirSync(join(releases, "previous.tmp-blocker"));
    const blocker = join(releases, "previous");
    rmSync(blocker, { force: true });
    mkdirSync(blocker, { recursive: true });
    expect(() => switchCurrentRelease(releases, b.dir)).toThrow();
    // The activation record names what was being selected and what it displaces, before any pointer moved.
    expect(readActivation(releases)).toMatchObject({ phase: "activating", target: b.dir, previous: a.dir });
    expect(currentRelease(releases)).toBe(a.dir);
    // A restart heals the pointers to the record's target once the obstruction is gone.
    rmSync(blocker, { recursive: true, force: true });
    expect(entryOfCurrentRelease(releases)).toBe(join(b.dir, "dist", "cli.js"));
  });

  it("does not heal an interrupted switch onto an artifact that no longer verifies", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    const b = buildSecondArtifact(checkout, releases);
    switchCurrentRelease(releases, a.dir);
    rewrite(join(b.dir, "dist", "cli.js"), "tampered\n");
    writeFileSync(join(releases, "activation.json"), JSON.stringify({ schema: "orca-release-activation-v1", phase: "activating", target: b.dir, previous: a.dir, at: "t" }));
    // The heal points current at the named target; the entry read then refuses the damaged artifact by name.
    expect(() => entryOfCurrentRelease(releases)).toThrow(expect.objectContaining({ code: "release-file-changed" }));
  });

  it("refuses an artifact whose file changed after packaging", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    rewrite(join(artifact.dir, "dist", "cli.js"), "console.log('tampered');\n");
    expect(() => verifyReleaseArtifact(artifact.dir)).toThrow(expect.objectContaining({ code: "release-file-changed" }));
  });

  it("refuses a switch to an artifact that fails its manifest, leaving current untouched", () => {
    const { checkout, releases } = fixture();
    const first = buildReleaseArtifact(checkout, releases);
    switchCurrentRelease(releases, first.dir);
    expect(currentRelease(releases)).toBe(first.dir);
    const damaged = join(releases, "damaged");
    mkdirSync(join(damaged, "dist"), { recursive: true });
    rewrite(join(damaged, "manifest.json"), JSON.stringify({ schema: "orca-release-artifact-v1", commit: null, builtAt: "x", version: null, backendTreeSha256: null, files: { "dist/cli.js": "0".repeat(64) } }));
    rewrite(join(damaged, "dist", "cli.js"), "x");
    expect(() => switchCurrentRelease(releases, damaged)).toThrow(ServiceRejection);
    expect(currentRelease(releases)).toBe(first.dir);
  });

  it("keeps the displaced artifact as previous so a rollback has a target", () => {
    const { checkout, releases } = fixture();
    const first = buildReleaseArtifact(checkout, releases);
    switchCurrentRelease(releases, first.dir);
    // Build a second artifact from a changed build identity.
    writeFileSync(join(checkout, "dist", "build-info.json"), JSON.stringify({ schema: "orca-build-info-v1", commit: "b".repeat(40), dirty: false, version: "0.1.1", treeSha256: "sha256:u", files: 1, builtAt: "2026-12-06T01:00:00.000Z", node: "v22.23.4" }));
    const second = buildReleaseArtifact(checkout, releases);
    const switched = switchCurrentRelease(releases, second.dir);
    expect(switched.previous).toBe(first.dir);
    expect(currentRelease(releases)).toBe(second.dir);
    expect(listReleases(releases).filter((row) => row.current).map((row) => row.dir)).toEqual([second.dir]);
    // Rollback: point current at previous.
    const back = switchCurrentRelease(releases, readFileSync(join(releases, "previous"), "utf8").trim());
    expect(back.current).toBe(first.dir);
    expect(currentRelease(releases)).toBe(first.dir);
  });
});
describe("release use resolves the live store like the restore path (#644)", () => {
  it("refuses through the CLI against a store at --control-state-dir", async () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    const stateDir = join(checkout, "..", "live-state");
    const store = await openControlStore({ stateDir });
    try {
      const manifest = JSON.parse(readFileSync(join(artifact.dir, "manifest.json"), "utf8"));
      rewrite(join(artifact.dir, "manifest.json"), JSON.stringify({ ...manifest, storeSchemaVersion: Number(schemaVersion) - 1 }));
      const { runReleaseUse } = await import("../../src/commands/local/release.js");
      const out: string[] = [];
      const io = { stdout: (text: string) => out.push(text), stderr: () => {}, env: { HOME: join(checkout, ".."), ORCA_PANEL_DIR: join(checkout, "..") }, cwd: checkout, stdinIsTTY: false };
      await expect(printed(runReleaseUse, { global: { controlStateDir: stateDir, json: true }, flags: { artifact: artifact.dir } } as never, io as never))
        .rejects.toMatchObject({ code: "release-store-schema-incompatible" });
    } finally { store.close(); }
  });

  it("does not select an actual schema-29 artifact after the projected writer opened the live store", async () => {
    const { checkout, releases } = fixture();
    rewrite(join(checkout, "dist", "control", "migrations.js"), 'export const schemaVersion = "29";\n');
    const old = buildReleaseArtifact(checkout, releases);
    switchCurrentRelease(releases, old.dir);
    rewrite(join(checkout, "dist", "control", "migrations.js"), `export const schemaVersion = "${schemaVersion}";\n`);
    const current = buildSecondArtifact(checkout, releases);
    switchCurrentRelease(releases, current.dir);
    const stateDir = join(checkout, "..", "live-state");
    (await openControlStore({ stateDir })).close();
    const before = readdirSync(stateDir).sort();
    let snapshots = 0;
    expect(() => switchCurrentRelease(releases, old.dir, { liveStoreStateDir: stateDir, snapshot: () => { snapshots++; return null; } }))
      .toThrow(expect.objectContaining({ code: "release-store-schema-incompatible", message: expect.stringContaining(`the live store is at ${schemaVersion}`) }));
    expect(currentRelease(releases)).toBe(current.dir);
    expect(snapshots).toBe(0);
    expect(readdirSync(stateDir).sort()).toEqual(before);
  });
});

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D3 (review S1): a target that would migrate the live store 28 ->
 * 29 while an estimate is still in progress is refused at the switch, by the rule the store's own open applies
 * (migrations.ts estimateMigrationBlockers): nothing is switched, snapshotted or restarted, and the refusal names the run.
 */
describe("release use refuses a switch whose migration the store would refuse (review S1)", () => {
  it("names the blocked estimate run and leaves the selection, the snapshots and the panel alone", async () => {
    const { checkout, releases } = fixture();
    const first = buildReleaseArtifact(checkout, releases);
    switchCurrentRelease(releases, first.dir);
    const target = buildSecondArtifact(checkout, releases);
    const stateDir = join(checkout, "..", "live-state");
    (await openControlStore({ stateDir })).close();
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(stateDir, "control.sqlite"));
    try {
      db.exec("PRAGMA foreign_keys=OFF");
      db.exec("CREATE TABLE estimates(group_id TEXT NOT NULL REFERENCES groups(id), id TEXT NOT NULL, estimate_version INTEGER NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(group_id,id), UNIQUE(group_id,estimate_version)) STRICT");
      db.prepare("INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES ('run-est','g','estimate-1',1,1,?)")
        .run(JSON.stringify({ runId: "run-est", phase: "estimate", state: "blocked", drive: { blockedAt: "C", blockedReason: "estimate-usage-unknown:omp-stalled" } }));
      db.prepare("UPDATE meta SET value='28' WHERE key='schemaVersion'").run();
    } finally { db.close(); }
    const before = readdirSync(stateDir).sort();
    const { runReleaseUse } = await import("../../src/commands/local/release.js");
    const io = { stdout: () => {}, stderr: () => {}, env: { HOME: join(checkout, ".."), ORCA_PANEL_DIR: join(checkout, "..") }, cwd: checkout, stdinIsTTY: false };
    let restarts = 0;
    // mutation: drop the preflight in switchCurrentRelease -> the switch succeeds (current moves, a snapshot is taken), red
    await expect(printed(runReleaseUse, { global: { controlStateDir: stateDir, json: true }, flags: { artifact: target.dir } } as never, io as never,
      { restart: async () => { restarts++; return 0; } }))
      .rejects.toMatchObject({ code: "control-migration-refused", message: expect.stringMatching(/^nothing was switched: 28 -> 29: .*group g: estimate run run-est \(blocked: estimate-usage-unknown:omp-stalled\)/) });
    expect(currentRelease(releases)).toBe(first.dir);
    expect(readdirSync(stateDir).sort()).toEqual(before);
    expect(restarts).toBe(0);
  });
});

/**
 * Release-snapshot spec 2026-12-19 rev2 (#725): `release use` snapshots the live store itself; a one-step rollback, and
 * only that, prints the restore of the snapshot taken before the release being rolled back went live.
 */
describe("release use takes the store snapshot a rollback needs (#725)", () => {
  async function world() {
    const { runReleaseUse } = await import("../../src/commands/local/release.js");
    const { checkout, releases } = fixture();
    const root = dirname(releases);
    const a = buildReleaseArtifact(checkout, releases);
    const b = buildSecondArtifact(checkout, releases);
    const stateDir = join(root, "state");
    const store = await openControlStore({ stateDir });
    store.close();
    const env = { HOME: root, ORCA_PANEL_DIR: root };
    const restarts: Array<{ node: string; entry: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    let restartExit = 0;
    const run = async (artifact: string, extra: Record<string, unknown> = {}) => {
      const out: string[] = [];
      const err: string[] = [];
      const io = { stdout: (text: string) => out.push(text), stderr: (text: string) => err.push(text), env, cwd: checkout, stdinIsTTY: false };
      const code = await printed(runReleaseUse, { global: { controlStateDir: stateDir, json: true }, flags: { artifact, ...extra }, positionals: {} } as never, io as never,
        { restart: async (argv, childEnv) => { restarts.push({ ...argv, env: childEnv }); return restartExit; } });
      return { code, err: err.join(""), body: JSON.parse(out.join("")).body as { current: string; previous: string | null; storeSnapshot: string | null; rollbackRestore: { snapshot: string } | null; restoreHint: string | null; restart: { ran: boolean; exitCode?: number; reason?: string } } };
    };
    /** A service panel that answers its health read, recorded in the redirected panel dir as running `checkoutDir`. */
    const servePanel = async (checkoutDir: string): Promise<void> => {
      const { createServer } = await import("node:http");
      const socketPath = join(root, `p${panels.length}.sock`);
      const server = createServer((req, res) => { res.writeHead(req.url === "/api/control/health" ? 200 : 404, { "content-type": "application/json" }); res.end("{}"); });
      await new Promise<void>((done) => server.listen(socketPath, done));
      panels.push(server);
      writeFileSync(join(root, "panel.json"), JSON.stringify({ pid: process.pid, startTime: "s", url: "http://127.0.0.1:1", socketPath, version: "0.1.0", checkout: checkoutDir }));
    };
    const failRestart = (code: number) => { restartExit = code; };
    const autos = () => readdirSync(stateDir).filter((name) => /^control-.*Z\.snapshot$/.test(name)).sort();
    return { a, b, stateDir, env, root, checkout, run, autos, restarts, servePanel, failRestart };
  }

  it("upgrade: snapshot, no hint; one-step rollback: names the snapshot taken before the rolled-back release; forward again: no hint; re-use: nothing", async () => {
    const w = await world();
    const first = await w.run(w.a.dir);
    expect(first.body.storeSnapshot).not.toBeNull();
    const up = await w.run(w.b.dir);
    // mutation: print the hint on any switch whose displaced record has a snapshot -> an upgrade gets one, red
    expect(up.body.rollbackRestore).toBeNull();
    expect(up.body.restoreHint).toBeNull();
    const back = await w.run("previous");
    expect(back.body.current).toBe(w.a.dir);
    // The snapshot B's switch took: the store as it was before B went live (A wrote it; A reads it).
    expect(back.body.rollbackRestore?.snapshot).toBe(up.body.storeSnapshot);
    expect(back.body.restoreHint).toContain(`orca store restore --control-state-dir ${w.stateDir} --from ${up.body.storeSnapshot} --force --panel-stopped`);
    // Re-review S1: after the rollback, `previous` names B again; going there is forward (B is newer) -- no hint.
    const forward = await w.run("previous");
    expect(forward.body.current).toBe(w.b.dir);
    expect(forward.body.rollbackRestore).toBeNull();
    // Re-review B1: re-using the current artifact takes no snapshot and leaves the record (and its snapshot) as it was.
    const before = readActivation(join(w.root, "releases"));
    const again = await w.run("current");
    expect(again.body.storeSnapshot).toBeNull();
    expect(readActivation(join(w.root, "releases"))).toEqual(before);
    expect(before?.storeSnapshot).toBe(forward.body.storeSnapshot);
  });

  // One-build spec 2026-12-20 D2' / A2'. Mutations: restart from the checkout's entry (or the displaced release's) -> the
  // entry assertion is red; restart whatever the panel runs -> "panel-runs-it" is red; restart with no panel -> red.
  it("restarts a running panel once, with the switched-to release's own entry, and keeps --json one envelope", async () => {
    const w = await world();
    await w.run(w.a.dir);
    await w.servePanel(w.a.dir);
    const up = await w.run(w.b.dir);
    expect(up.code).toBe(0);
    expect(w.restarts).toHaveLength(1);
    expect(w.restarts[0]).toMatchObject({ node: process.execPath, entry: join(w.b.dir, "dist", "cli.js"), args: ["panel", "restart"] });
    expect(w.restarts[0]!.env).toBe(w.env);
    expect(up.body.restart).toEqual({ ran: true, exitCode: 0 });
    // The panel already runs the release: nothing to restart.
    await w.servePanel(w.b.dir);
    expect((await w.run(w.b.dir)).body.restart).toEqual({ ran: false, reason: "panel-runs-it" });
    expect(w.restarts).toHaveLength(1);
  });

  it("starts nothing without a running panel or with --no-restart, and a failed restart exits 1 after switching", async () => {
    const w = await world();
    expect((await w.run(w.a.dir)).body.restart).toEqual({ ran: false, reason: "panel-not-running" });
    await w.servePanel(w.a.dir);
    expect((await w.run(w.b.dir, { "no-restart": true })).body.restart).toEqual({ ran: false, reason: "no-restart" });
    expect(w.restarts).toHaveLength(0);
    w.failRestart(3);
    // B is current (switched with --no-restart) while the panel still runs A: using B again restarts it, and that fails.
    const back = await w.run(w.b.dir);
    expect(back.code).toBe(1);
    expect(back.body.restart).toEqual({ ran: true, exitCode: 3 });
    expect(back.err).toContain("run: orca panel restart");
  });

  // One-build spec 2026-12-20 D3 / A3. Mutation: resolve `newest` to the oldest release (or to `current`) -> red.
  it("--artifact newest selects the release packaged last", async () => {
    const w = await world();
    expect((await w.run(w.a.dir)).body.current).toBe(w.a.dir);
    expect((await w.run("newest")).body.current).toBe(w.b.dir);
  });

  // Tester #769: what `release list` prints is what `--artifact` takes, in use and verify alike.
  it("--artifact takes a listed name, a word or a path; an unknown name says where names come from", async () => {
    const w = await world();
    const { runReleaseList, runReleaseVerify } = await import("../../src/commands/local/release.js");
    const call = async (fn: typeof runReleaseVerify, json: boolean, flags: Record<string, unknown>) => {
      const out: string[] = [];
      await printed(fn, { global: { json }, flags, positionals: {} } as never, { stdout: (text: string) => out.push(text), stderr: () => {}, env: w.env, cwd: w.checkout } as never);
      return out.join("");
    };
    const names = (await call(runReleaseList, false, {})).split("\n").filter((line) => line !== "").map((line) => line.replace(/^\* /, "").trim());
    expect(names.sort()).toEqual([basename(w.a.dir), basename(w.b.dir)].sort());
    const verified = async (artifact: string) => JSON.parse(await call(runReleaseVerify, true, { artifact })).body.artifact;
    // mutation: read a bare name against the working directory -> release-manifest-missing, red
    expect(await verified(basename(w.a.dir))).toBe(w.a.dir);
    expect(await verified(w.a.dir)).toBe(w.a.dir);
    expect(await verified("newest")).toBe(w.b.dir);
    expect((await w.run(basename(w.a.dir))).body.current).toBe(w.a.dir);
    expect(await verified("current")).toBe(w.a.dir);
    await expect(verified("no-such-release")).rejects.toMatchObject({ code: "release-manifest-missing", message: expect.stringContaining("orca release list") });
    await expect(verified("previous")).rejects.toMatchObject({ code: "release-none-current" });
  });

  it("a snapshot that fails refuses the switch and leaves current as it was", async () => {
    const w = await world();
    await w.run(w.a.dir);
    chmodSync(w.stateDir, 0o500);
    try {
      await expect(w.run(w.b.dir)).rejects.toMatchObject({ code: "release-store-snapshot-failed" });
    } finally { chmodSync(w.stateDir, 0o700); }
    expect(currentRelease(join(w.root, "releases"))).toBe(w.a.dir);
    // The escape hatch switches without one.
    const skipped = await w.run(w.b.dir, { "skip-store-snapshot": true });
    expect(skipped.body.current).toBe(w.b.dir);
    expect(skipped.body.storeSnapshot).toBeNull();
  });

  // Store-copies spec 2026-12-20 R6 (criteria rewrite authorised 2026-12-20): the one rule keeps the newest three
  // automatic copies plus the last two release-switch snapshots.
  it("keeps the newest three automatic copies and the last two release switches", async () => {
    const w = await world();
    for (let i = 0; i < 8; i++) await w.run(i % 2 === 0 ? w.a.dir : w.b.dir);
    const io = { stdout: () => {}, stderr: () => {}, env: w.env, cwd: w.checkout, stdinIsTTY: false };
    for (let i = 0; i < 6; i++) {
      await new Promise((settle) => setTimeout(settle, 2));
      expect(await printed(runStoreBackup, { global: { controlStateDir: w.stateDir, json: true }, flags: {}, positionals: {} } as never, io as never)).toBe(0);
    }
    expect(snapshotsOf(w.stateDir, "manual")).toHaveLength(3);
    expect(snapshotsOf(w.stateDir, "release-switch")).toHaveLength(2);
    expect(w.autos()).toHaveLength(5);
  });

  // R6/C6: the marker still makes this copy automatic after its reason is removed, so it uses no release-switch slot.
  // Mutation: drop the protect argument in runStoreBackup -> the aged pair is removed, red.
  it("store backup keeps the current activation's automatic pair outside the release-switch slots", async () => {
    const w = await world();
    const last = await w.run(w.b.dir);
    const recorded = last.body.storeSnapshot!;
    const manifest = recorded.replace(/\.snapshot$/, ".manifest.json");
    const parsed = JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>;
    delete parsed.reason;
    chmodSync(manifest, 0o600);
    writeFileSync(manifest, JSON.stringify(parsed));
    const io = { stdout: () => {}, stderr: () => {}, env: w.env, cwd: w.checkout, stdinIsTTY: false };
    for (let i = 0; i < 4; i++) {
      await new Promise((settle) => setTimeout(settle, 2));
      expect(await printed(runStoreBackup, { global: { controlStateDir: w.stateDir, json: true }, flags: {}, positionals: {} } as never, io as never)).toBe(0);
    }
    expect(existsSync(recorded)).toBe(true);
    expect(existsSync(manifest)).toBe(true);
  });

  // C10 (rev2 review B1): after a rollback the activation records only the rollback's snapshot. The hint's snapshot S_B
  // survives a migration copy and one later backup because it is one of the last two release switches.
  // Mutation: drop the release-switch rule -> the newest three are U, R_A, M and S_B goes, red.
  it("C10: the snapshot a rollback's hint names survives a migration copy and a later store backup", async () => {
    const w = await world();
    await w.run(w.a.dir);
    const up = await w.run(w.b.dir);
    const sB = up.body.storeSnapshot!;
    await new Promise((settle) => setTimeout(settle, 2));
    const { snapshotStore } = await import("../../src/control/storeSnapshot.js");
    snapshotStore(w.stateDir, w.stateDir, { reason: "migration" });
    await new Promise((settle) => setTimeout(settle, 2));
    const back = await w.run("previous");
    expect(back.body.rollbackRestore?.snapshot).toBe(sB);
    await new Promise((settle) => setTimeout(settle, 2));
    const io = { stdout: () => {}, stderr: () => {}, env: w.env, cwd: w.checkout, stdinIsTTY: false };
    expect(await printed(runStoreBackup, { global: { controlStateDir: w.stateDir, json: true }, flags: {}, positionals: {} } as never, io as never)).toBe(0);
    expect(existsSync(sB)).toBe(true);
  });

  // C13 (rev2 review S1): a switch that throws after its snapshot leaves no snapshot behind.
  // Mutation: drop the cleanup in runReleaseUse -> one more snapshot, red.
  it("C13: a switch that fails after its snapshot removes that snapshot", async () => {
    const w = await world();
    await w.run(w.a.dir);
    const before = w.autos();
    const releasesDir = join(w.root, "releases");
    chmodSync(releasesDir, 0o555);
    try {
      await expect(w.run(w.b.dir)).rejects.toBeDefined();
    } finally { chmodSync(releasesDir, 0o755); }
    expect(w.autos()).toEqual(before);
  });

  it("store remove lists without --apply, removes exactly the named pairs with it, and then refuses them as not found", async () => {
    const w = await world();
    const io = (out: string[]) => ({ stdout: (text: string) => out.push(text), stderr: () => {}, env: w.env, cwd: w.checkout, stdinIsTTY: false });
    for (const name of ["keep-me", "drop-me"]) {
      expect(await printed(runStoreBackup, { global: { controlStateDir: w.stateDir, json: true }, flags: { name }, positionals: {} } as never, io([]) as never)).toBe(0);
    }
    const remove = (names: string[], apply: boolean) => printed(runStoreRemove, { global: { controlStateDir: w.stateDir, json: false }, flags: apply ? { apply: true } : {}, positionals: { names } } as never, io([]) as never);
    expect(await remove(["drop-me"], false)).toBe(0);
    expect(existsSync(join(w.stateDir, "drop-me.snapshot"))).toBe(true);
    expect(await remove(["drop-me.snapshot"], true)).toBe(0);
    expect(readdirSync(w.stateDir).filter((name) => name.startsWith("drop-me"))).toEqual([]);
    expect(existsSync(join(w.stateDir, "keep-me.snapshot"))).toBe(true);
    await expect(remove(["drop-me"], true)).rejects.toMatchObject({ code: "store-snapshot-not-found" });
    await expect(remove(["../keep-me"], true)).rejects.toMatchObject({ code: "store-snapshot-name-invalid" });
    // C11 (store-copies spec 2026-12-20 R8): a legacy copy goes by its file name, alone; a restore's set-aside store is
    // not a copy remove takes. Mutation: drop the legacy branch -> the legacy name is refused, red.
    writeFileSync(join(w.stateDir, "control.sqlite.pre-v20-1793253479881"), "old");
    writeFileSync(join(w.stateDir, "control.sqlite.replaced-1793253479882"), "set aside");
    expect(await remove(["control.sqlite.pre-v20-1793253479881"], true)).toBe(0);
    expect(existsSync(join(w.stateDir, "control.sqlite.pre-v20-1793253479881"))).toBe(false);
    await expect(remove(["control.sqlite.replaced-1793253479882"], true)).rejects.toMatchObject({ code: "store-snapshot-not-found" });
    expect(existsSync(join(w.stateDir, "control.sqlite.replaced-1793253479882"))).toBe(true);
  });
});

describe("a release shares the files it has in common with the release before it (spec 2026-12-20)", () => {
  const ino = (file: string): string => { const st = lstatSync(file); return `${st.dev}:${st.ino}`; };
  const filesOf = (dir: string): string[] => Object.keys(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).files as Record<string, string>);

  it("I7/I8: the first build links nothing, and every packaged file is read-only", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    expect(a.shared).toBeNull();
    for (const rel of [...filesOf(a.dir), "manifest.json"]) {
      const st = lstatSync(join(a.dir, rel));
      expect(st.nlink).toBe(1);
      // mutation: drop the chmod before hashing (R0) -> the owner write bit is set, red
      expect(st.mode & 0o222).toBe(0);
    }
  });

  it("I1/I2/I5: an unchanged file links the newest release's inode, a changed one does not; both verify, and removing the first leaves the second whole", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    writeFileSync(join(checkout, "dist", "cli.js"), "console.log('v2');\n");
    const b = buildSecondArtifact(checkout, releases);
    // mutation: skip shareUnchangedFiles -> every inode differs, red
    expect(ino(join(b.dir, "node_modules", "zod", "index.js"))).toBe(ino(join(a.dir, "node_modules", "zod", "index.js")));
    expect(ino(join(b.dir, "dist", "cli.js"))).not.toBe(ino(join(a.dir, "dist", "cli.js")));
    expect(ino(join(b.dir, "dist", "build-info.json"))).not.toBe(ino(join(a.dir, "dist", "build-info.json")));
    expect(b.shared).toMatchObject({ base: a.dir.split("/").pop() });
    const linked = filesOf(b.dir).filter((rel) => ino(join(b.dir, rel)) === ino(join(a.dir, rel)));
    expect(b.shared!.files).toBe(linked.length);
    expect(linked.length).toBe(filesOf(b.dir).length - 2);
    // mutation: count bytes of every visited file instead of the linked ones -> R5's number drifts, red
    expect(b.shared!.bytes).toBe(linked.reduce((sum, rel) => sum + lstatSync(join(b.dir, rel)).size, 0));
    expect(() => verifyReleaseArtifact(a.dir)).not.toThrow();
    expect(() => verifyReleaseArtifact(b.dir)).not.toThrow();
    rmSync(a.dir, { recursive: true, force: true });
    expect(() => verifyReleaseArtifact(b.dir)).not.toThrow();
  });

  it("I3/I4: a base file whose bytes changed after packaging, or whose mode differs, is not linked", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    const index = join(a.dir, "node_modules", "zod", "index.js");
    const same = "export const z = 2;\n"; // the size of the packaged text, so only the hash can tell them apart
    expect(same.length).toBe(readFileSync(index, "utf8").length);
    rewrite(index, same);
    chmodSync(index, 0o444);
    const pkg = join(a.dir, "node_modules", "zod", "package.json");
    chmodSync(pkg, 0o555);
    const b = buildSecondArtifact(checkout, releases);
    // mutation: trust the base's manifest hash instead of hashing the linked inode -> linked, and b fails to verify, red
    expect(ino(join(b.dir, "node_modules", "zod", "index.js"))).not.toBe(ino(index));
    // mutation: drop the permission-bits comparison -> linked, red
    expect(ino(join(b.dir, "node_modules", "zod", "package.json"))).not.toBe(ino(pkg));
    expect(() => verifyReleaseArtifact(b.dir)).not.toThrow();
  });

  it("I10: the base is a release by the retention rule, never a directory a person put in the root", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    const mine = join(releases, "zzzz-my-copy");
    cpSync(a.dir, mine, { recursive: true });
    // Packaged later than `a` by its own record, so only the naming rule can keep it from being the base.
    const copiedManifest = JSON.parse(readFileSync(join(mine, "manifest.json"), "utf8"));
    rewrite(join(mine, "manifest.json"), JSON.stringify({ ...copiedManifest, packagedAt: new Date(Date.now() + 86_400_000).toISOString() }));
    // mutation: choose the base from listReleases (any directory with a manifest) -> the person's copy, red
    expect(newestRelease(releases)).toBe(a.dir);
    const b = buildSecondArtifact(checkout, releases);
    expect(b.shared?.base).toBe(a.dir.split("/").pop());
    expect(ino(join(b.dir, "dist", "cli.js"))).toBe(ino(join(a.dir, "dist", "cli.js")));
  });

  it("I9/I11: EXDEV ends the pass, a single EPERM keeps that one copy, a base of another uid is never linked", () => {
    const { checkout, releases } = fixture();
    const a = buildReleaseArtifact(checkout, releases);
    const manifest = JSON.parse(readFileSync(join(a.dir, "manifest.json"), "utf8")) as { files: Record<string, string> };
    const staged = (): string => {
      const dir = join(releases, `.staging-test-${Math.random().toString(16).slice(2)}`);
      cpSync(a.dir, dir, { recursive: true });
      return dir;
    };
    const fail = (code: string) => { const error = new Error(code) as NodeJS.ErrnoException; error.code = code; return error; };
    let calls = 0;
    const exdev = shareUnchangedFiles(staged(), manifest.files, a.dir, { lstat: (p) => lstatSync(p), link: () => { calls += 1; throw fail("EXDEV"); } });
    // mutation: treat EXDEV like any per-file error -> one link attempt per file, red
    expect(calls).toBe(1);
    expect(exdev).toMatchObject({ files: 0 });
    const first = Object.keys(manifest.files)[0]!;
    const eperm = shareUnchangedFiles(staged(), manifest.files, a.dir, {
      lstat: (p) => lstatSync(p),
      link: (from, to) => { if (from === join(a.dir, first)) throw fail("EPERM"); linkSync(from, to); },
    });
    // mutation: stop the pass on EPERM (rev1 R4) -> 0 files, red
    expect(eperm!.files).toBe(Object.keys(manifest.files).length - 1);
    const otherUid = shareUnchangedFiles(staged(), manifest.files, a.dir, {
      lstat: (p) => { const st = lstatSync(p); return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: st.uid + 1 }); },
      link: linkSync,
    });
    // mutation: drop the uid comparison -> every file linked, red
    expect(otherUid!.files).toBe(0);
  });
});
