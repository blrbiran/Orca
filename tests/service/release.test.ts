import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync } from "node:fs";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReleaseArtifact, currentRelease, listReleases, switchCurrentRelease, verifyReleaseArtifact } from "../../src/service/release.js";
import { ServiceRejection } from "../../src/service/rejection.js";

/**
 * P0.2: an artifact is a self-describing, verifiable copy of a build, and a rollback is pointing at a different one.
 * The criteria make the cheap mistakes fail: an artifact that was never built, a file edited after packaging, a switch
 * to a damaged artifact, and a rollback that forgets where it came from.
 */
const roots: string[] = [];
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
  return { checkout, releases: join(root, "releases") };
}
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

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

  it("refuses an artifact whose file changed after packaging", () => {
    const { checkout, releases } = fixture();
    const artifact = buildReleaseArtifact(checkout, releases);
    writeFileSync(join(artifact.dir, "dist", "cli.js"), "console.log('tampered');\n");
    expect(() => verifyReleaseArtifact(artifact.dir)).toThrow(expect.objectContaining({ code: "release-file-changed" }));
  });

  it("refuses a switch to an artifact that fails its manifest, leaving current untouched", () => {
    const { checkout, releases } = fixture();
    const first = buildReleaseArtifact(checkout, releases);
    switchCurrentRelease(releases, first.dir);
    expect(currentRelease(releases)).toBe(first.dir);
    const damaged = join(releases, "damaged");
    mkdirSync(join(damaged, "dist"), { recursive: true });
    writeFileSync(join(damaged, "manifest.json"), JSON.stringify({ schema: "orca-release-artifact-v1", commit: null, builtAt: "x", version: null, backendTreeSha256: null, files: { "dist/cli.js": "0".repeat(64) } }));
    writeFileSync(join(damaged, "dist", "cli.js"), "x");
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