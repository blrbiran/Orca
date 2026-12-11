import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixtureGit, seedBaseRepo } from "./fixtures/gitTemplate.js";

const templateDirs = (root: string) => readdirSync(root).filter((name) => name.startsWith("orca-repo-template-"));

it("rebuilds a cached template missing .git/objects for two independent targets (#679)", async () => {
  const root = tmpdir();
  const targets = mkdtempSync(join(root, "git-template-targets-"));
  const files = { "repair.txt": "template to repair\n" };
  const before = templateDirs(root);
  seedBaseRepo(join(targets, "original"), files);
  const [created] = templateDirs(root).filter((name) => !before.includes(name));
  const gitDir = join(root, created!, "repo", ".git");
  rmSync(join(gitDir, "objects"), { recursive: true });
  expect(existsSync(gitDir)).toBe(true);

  const repos = [join(targets, "one"), join(targets, "two")];
  // Submit both requests together. The synchronous fixture completes each copy before the other runs.
  await Promise.all(repos.map((repo) => Promise.resolve().then(() => seedBaseRepo(repo, files))));
  expect(repos.map((repo) => fixtureGit(repo, "log", "--format=%s"))).toEqual(["base", "base"]);
  expect(fixtureGit(repos[0]!, "rev-parse", "HEAD")).toBe(fixtureGit(repos[1]!, "rev-parse", "HEAD"));
});

it("keeps the template under the file's temp root when a case replaces and removes TMPDIR (#679)", () => {
  const root = tmpdir();
  const perCase = mkdtempSync(join(root, "git-template-case-"));
  const files = { "lifetime.txt": "file-scoped template\n" };
  const before = templateDirs(root);
  vi.stubEnv("TMPDIR", perCase);
  try {
    seedBaseRepo(join(perCase, "target"), files);
    expect(templateDirs(perCase)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(perCase, { recursive: true, force: true });
  }
  expect(templateDirs(root).filter((name) => !before.includes(name))).toHaveLength(1);
});
